//! A file's type-check block on its own, without compiling the file: what hybrid's
//! `getTcbForFile` (`ensureTcb`) does, where ng-transform only generates one inside a full
//! `compile_file`.
//!
//! ng-transform keeps the steps before `typecheck::tcb` crate-private, so they're copied here
//! from `transform.rs` and `dependency_templates.rs` at f24bff6, as `generate_file_tcb_async`,
//! `build_tcb_targets`, `parse_component_template_for_type_checking` and
//! `resolve_ng_content_selectors_async` run them for an optimized compile. Only the type-check
//! code is kept: hybrid's `getTcbForFile` returns no diagnostics either. What each copy came from
//! is named on it.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use ng_analyze::analyzer::class_data::{ComponentData, DecoratorData};
use ng_analyze::query::QueryContext;
use ng_analyze::utils::Utf8ToUtf16;
use ng_analyze::{Analyzer, ClassMetadata, ComponentMetadata, DeclarationMetadata, FileId};
use ng_template_parser::r3_ast::Node;
use ng_transform::typecheck::tcb::{
    build_pipe_registry, build_type_checking_config, combine_tcb_content, generate_tcb_code,
    metadata_to_declaration, parse_schemas, prepare_tcb_targets, DeclarationSourceMetadata,
    NgpTypeCheckingConfig, TcbTargetInput,
};
use ng_transform::TransformOptions;

/// A component's parsed template, as the type check block reads it (`TcbTemplate`).
struct TcbTemplate {
    nodes: Vec<Node>,
    ng_content_selectors: Vec<String>,
    preserve_whitespaces: bool,
    source: Option<String>,
}

/// `(file, class name, UTF-16 start of the class name)`, as `DependencyComponentKey`.
type DependencyKey = (FileId, String, u32);

/// One file's type-check code, and the files whose templates it read `<ng-content>` selectors from.
struct CachedTcb {
    content: String,
    code: Option<String>,
    dependencies: HashSet<FileId>,
}

/// Writes a build's blocks behind the compiles. A big app has thousands, and creating that many files
/// makes the compile threads wait for the file system, with the whole analysis in memory.
#[derive(Default)]
pub struct Writer {
    state: Mutex<Writes>,
    idle: Condvar,
}

#[derive(Default)]
struct Writes {
    queue: Vec<(PathBuf, String)>,
    /// Threads at work. Each ends when the queue is empty.
    threads: usize,
    /// The folders that exist by now.
    folders: HashSet<PathBuf>,
    error: Option<String>,
}

/// The file system takes turns, so more don't help.
const WRITERS: usize = 4;

impl Writer {
    pub fn write(self: &Arc<Self>, path: PathBuf, code: String) {
        let mut state = self.state.lock().unwrap();
        state.queue.push((path, code));
        if state.threads < WRITERS {
            state.threads += 1;
            let writer = self.clone();
            std::thread::spawn(move || writer.work());
        }
    }

    fn work(&self) {
        let mut state = self.state.lock().unwrap();
        while let Some((path, code)) = state.queue.pop() {
            let folder = path.parent().filter(|folder| !state.folders.contains(*folder)).map(Path::to_path_buf);
            drop(state);
            let result = folder.as_ref().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::write(&path, code));
            state = self.state.lock().unwrap();
            state.folders.extend(folder);
            if let Err(error) = result {
                state.error.get_or_insert_with(|| format!("Cannot write {}: {error}", path.display()));
            }
        }
        state.threads -= 1;
        self.idle.notify_all();
    }

    /// Waits for the last block, and reports the first that couldn't be written.
    pub fn finish(&self) -> Result<(), String> {
        let state = self.idle.wait_while(self.state.lock().unwrap(), |state| state.threads > 0).unwrap();
        state.error.clone().map_or(Ok(()), Err)
    }
}

/// `<ng-content>` selectors of source-file components, as `DependencySelectorsCache`.
#[derive(Default)]
struct Selectors {
    known: HashMap<DependencyKey, Vec<String>>,
    /// Counts the edits. What a block read before an edit isn't kept after it.
    edits: u64,
}

/// Type-check blocks per file, reused until the file or a file it read from is invalidated.
/// Shared by the compile threads: neither lock is held while a block is generated.
#[derive(Default)]
pub struct TcbCache {
    files: Mutex<HashMap<String, CachedTcb>>,
    selectors: Mutex<Selectors>,
}

impl TcbCache {
    /// Forgets what `invalidated` changes: their own blocks, the blocks of files that read their
    /// selectors, and their selectors.
    pub fn invalidate(&self, analyzer: &Analyzer, invalidated: &[String]) {
        let engine = analyzer.engine();
        let ids: HashSet<FileId> = invalidated
            .iter()
            .map(|path| engine.intern_path(Path::new(path)))
            .collect();
        // Selectors first: `get` holds that lock while it adds a block, so a block from before the
        // edit is either already in `files` below, or not added.
        let mut selectors = self.selectors.lock().unwrap();
        selectors.edits += 1;
        selectors.known.retain(|(file_id, _, _), _| !ids.contains(file_id));
        self.files.lock().unwrap().retain(|path, cached| {
            !invalidated.contains(path) && cached.dependencies.is_disjoint(&ids)
        });
    }

    /// The type-check code of `file_path`, whose text is `content`: from the cache when neither
    /// changed since, else generated.
    pub fn get(
        &self,
        analyzer: &Analyzer,
        options: &TransformOptions,
        file_path: &str,
        content: &str,
    ) -> Result<Option<String>, String> {
        if let Some(cached) = self.files.lock().unwrap().get(file_path) {
            if cached.content == content {
                return Ok(cached.code.clone());
            }
        }
        let edits = self.selectors.lock().unwrap().edits;
        let mut dependencies = HashSet::new();
        let code = futures::executor::block_on(generate(
            analyzer,
            options,
            Path::new(file_path),
            content,
            &self.selectors,
            edits,
            &mut dependencies,
        ))?;
        let selectors = self.selectors.lock().unwrap();
        if selectors.edits == edits {
            self.files.lock().unwrap().insert(
                file_path.to_string(),
                CachedTcb {
                    content: content.to_string(),
                    code: code.clone(),
                    dependencies,
                },
            );
        }
        Ok(code)
    }
}

/// `compile_internal_with_lazy_chunk_async` up to `generate_file_tcb_async`, for an optimized
/// (full) compile, keeping only what builds `tcb_templates`.
async fn generate(
    analyzer: &Analyzer,
    options: &TransformOptions,
    path: &Path,
    source_text: &str,
    selectors: &Mutex<Selectors>,
    edits: u64,
    dependencies: &mut HashSet<FileId>,
) -> Result<Option<String>, String> {
    let file_path = path.to_string_lossy().into_owned();
    if file_path.ends_with(".d.ts") {
        return Ok(None);
    }
    // `analyze_and_project_async`, semantic (optimized) mode.
    let engine = analyzer.engine();
    let file_id = engine
        .get_virtual_if_interned(&file_path)
        .unwrap_or_else(|| engine.intern_path(path));
    engine.ensure_singletons_fresh(true).await;
    let analysis = QueryContext::new(engine.clone())
        .analyze_file_semantic(file_id)
        .await;
    let declaring_exports = QueryContext::new(engine.clone())
        .declaring_export_names(&analysis)
        .await;
    let byte_offsets = Utf8ToUtf16::new("");
    let path_lookup = |id| engine.lookup_path(id);
    let kind_lookup = |id| engine.lookup_kind(id);
    let r3_symbols_path = engine.r3_symbols_file();
    let wire = analysis
        .to_wire(&ng_analyze::WireContext {
            mode: ng_analyze::WireMode::Semantic,
            source_text,
            converter: &byte_offsets,
            reference_strategy: engine.reference_strategy(),
            path_lookup: Some(&path_lookup),
            kind_lookup: Some(&kind_lookup),
            declaring_exports: &declaring_exports,
            r3_symbols_path: r3_symbols_path.as_deref(),
            emit_declaration_only: false,
            experimental_local_compilation: false,
        })
        .map_err(|e| e.to_string())?;
    if wire.classes.is_empty() {
        return Ok(None);
    }

    // The class loop's `tcb_templates`: every compiled component's template, whether or not it
    // parsed cleanly.
    let mut tcb_templates: HashMap<u32, TcbTemplate> = HashMap::new();
    for (class_data, wire_class) in analysis
        .emitted_classes(ng_analyze::WireMode::Semantic, false, false)
        .zip(&wire.classes)
    {
        let is_jit = wire_class.component.as_ref().is_some_and(|c| c.is_jit)
            || wire_class.directive.as_ref().is_some_and(|d| d.is_jit)
            || wire_class.ng_module.as_ref().is_some_and(|m| m.is_jit);
        if wire_class.class_name.is_none() || is_jit {
            continue;
        }
        let DecoratorData::Component(comp_data) = &class_data.decorator else {
            continue;
        };
        let preserve_whitespaces = comp_data
            .preserve_whitespaces
            .as_ref()
            .and_then(ng_analyze::evaluator::Resolved::get_optional)
            .or(options.preserve_whitespaces)
            .unwrap_or(false);
        // The primary parse only gives the type check its `<ng-content>` selectors, which
        // whitespace handling doesn't change, so they're read off the type-checking parse.
        let (parsed, template_parse_source) = parse_component_template_for_type_checking(
            comp_data,
            wire_class,
            source_text,
            &file_path,
            options,
        );
        tcb_templates.insert(
            wire_class.span.start,
            TcbTemplate {
                ng_content_selectors: parsed.ng_content_selectors,
                nodes: parsed.nodes,
                preserve_whitespaces,
                source: (!is_direct_inline_template(comp_data)).then_some(template_parse_source),
            },
        );
    }

    // `generate_file_tcb_async`, without its diagnostics.
    let mut tcb_config = build_type_checking_config(
        &options.type_checking,
        options.enable_template_type_checker,
    );
    tcb_config.disabled_extended_diagnostics =
        !ng_transform::transform::option_diagnostics(options).is_empty();
    seed_selectors(selectors, edits, file_id, source_text, &wire.classes, &tcb_templates);
    let resolved_declarations = resolve_ng_content_selectors(
        analyzer,
        &file_path,
        file_id,
        source_text,
        &wire.classes,
        &tcb_templates,
        options,
        tcb_config.use_poisoned_data,
        selectors,
        edits,
        dependencies,
    )
    .await;
    let tcb_targets = build_tcb_targets(
        &wire.classes,
        &tcb_templates,
        &resolved_declarations,
        options,
        &tcb_config,
    );
    let Some(prepared) =
        prepare_tcb_targets(&file_path, &tcb_targets, source_text, &tcb_config, &wire.classes)
    else {
        return Ok(None);
    };
    let Some(result) = generate_tcb_code(
        &file_path,
        &prepared,
        &tcb_config,
        source_text,
        Some(&wire.namespace_alias_conflicts),
    ) else {
        return Ok(None);
    };
    Ok(Some(combine_tcb_content(&result, &file_path, source_text, &wire.classes)))
}

/// `is_direct_inline_template`.
fn is_direct_inline_template(comp_data: &ComponentData) -> bool {
    comp_data.template_url.is_none()
        && comp_data.template.is_some()
        && comp_data.template_content_span.is_some()
}

/// `template_parse_options`.
fn template_parse_options(options: &TransformOptions) -> ng_template_parser::ParseTemplateOptions {
    ng_template_parser::ParseTemplateOptions {
        enable_i18n_legacy_message_id_format: options.enable_i18n_legacy_message_id_format,
        i18n_normalize_line_endings_in_icus: options.i18n_normalize_line_endings_in_icus,
        enable_selectorless: options.enable_selectorless,
        preserve_significant_whitespace: Some(
            options.i18n_preserve_significant_whitespace.unwrap_or(true),
        ),
        ..Default::default()
    }
}

/// `parse_component_template_for_indexing` (`diagNodes`): the template parsed with whitespace,
/// line endings and leading trivia preserved, and the text it was parsed from.
fn parse_component_template_for_type_checking(
    comp_data: &ComponentData,
    wire_class: &ClassMetadata,
    source_text: &str,
    file_path: &str,
    options: &TransformOptions,
) -> (ng_template_parser::ParsedTemplate, String) {
    let parse_options = ng_template_parser::ParseTemplateOptions {
        preserve_whitespaces: true,
        preserve_line_endings: true,
        preserve_significant_whitespace: Some(true),
        leading_trivia_chars: Some(Vec::new()),
        ..template_parse_options(options)
    };
    // `parse_component_template_with`.
    if let (true, Some(content_span)) = (
        is_direct_inline_template(comp_data),
        comp_data.template_content_span,
    ) {
        // `parse_direct_inline_template`.
        let (line, character) = offset_to_position(source_text, content_span.start as usize);
        let parsed = ng_template_parser::parse_template(
            source_text,
            file_path,
            &ng_template_parser::ParseTemplateOptions {
                escaped_string: true,
                i18n_normalize_line_endings_in_icus: true,
                range: Some(ng_template_parser::ml_parser::lexer::LexerRange {
                    start_pos: content_span.start as usize,
                    end_pos: content_span.end as usize,
                    start_line: line,
                    start_col: character,
                }),
                ..parse_options
            },
        );
        return (parsed, String::new());
    }
    let template = wire_class
        .component
        .as_ref()
        .and_then(|c| c.template.clone())
        .unwrap_or_default();
    let template_url = wire_class
        .component
        .as_ref()
        .and_then(|c| c.template_url.as_ref())
        .map(|u| u.resolved_path.as_str())
        .unwrap_or("");
    let parsed = ng_template_parser::parse_template(&template, template_url, &parse_options);
    (parsed, template)
}

/// `offset_to_position`.
fn offset_to_position(content: &str, offset: usize) -> (usize, usize) {
    let prefix = &content[..offset.min(content.len())];
    let line_start = prefix.rfind('\n').map_or(0, |i| i + 1);
    let line = prefix.bytes().filter(|&b| b == b'\n').count();
    (line, prefix[line_start..].encode_utf16().count())
}

/// `build_tcb_targets`.
fn build_tcb_targets<'t>(
    classes: &'t [ClassMetadata],
    tcb_templates: &'t HashMap<u32, TcbTemplate>,
    resolved_declarations: &'t HashMap<u32, Vec<DeclarationMetadata>>,
    options: &TransformOptions,
    tcb_config: &NgpTypeCheckingConfig,
) -> Vec<TcbTargetInput<'t>> {
    let mut tcb_targets = Vec::new();
    for cls in classes {
        let Some(class_name) = &cls.class_name else {
            continue;
        };
        if let Some(component) = &cls.component {
            if component.is_jit || (component.is_poisoned && !tcb_config.use_poisoned_data) {
                continue;
            }
            let Some(parsed) = tcb_templates.get(&cls.span.start) else {
                continue;
            };
            let selectorless_enabled = options.enable_selectorless
                && ng_transform::typecheck::selectorless::analyze_template_for_selectorless(
                    &parsed.nodes,
                )
                .is_selectorless;
            let declarations = resolved_declarations
                .get(&cls.span.start)
                .map(Vec::as_slice)
                .or(component.resolved_declarations.as_deref())
                .unwrap_or_default();
            let host = tcb_config.type_check_host_bindings;
            tcb_targets.push(TcbTargetInput {
                class_meta: cls,
                class_name: class_name.clone(),
                template_nodes: &parsed.nodes,
                template_source: parsed.source.as_deref(),
                declarations,
                enable_selectorless: options.enable_selectorless,
                selectorless_enabled,
                foreign_imports: component.foreign_imports.as_deref(),
                own_declaration: metadata_to_declaration(
                    DeclarationSourceMetadata::Component(component),
                    cls,
                    "component",
                    Some(&parsed.ng_content_selectors),
                ),
                host_properties: if host { &component.host_properties } else { &[] },
                host_bindings: if host { &cls.host_bindings } else { &[] },
                host_listeners: if host { &cls.host_listeners } else { &[] },
                is_standalone: component.standalone,
                preserve_whitespaces: Some(parsed.preserve_whitespaces),
                schemas: parse_schemas(component),
                type_parameters: cls.type_parameters.as_deref(),
                pipe_registry: Some(build_pipe_registry(declarations)),
            });
        } else if let Some(directive) = &cls.directive {
            if directive.is_jit || !tcb_config.type_check_host_bindings {
                continue;
            }
            let has_host_bindings = !directive.host_properties.is_empty()
                || !cls.host_bindings.is_empty()
                || !cls.host_listeners.is_empty();
            if has_host_bindings {
                tcb_targets.push(TcbTargetInput {
                    class_meta: cls,
                    class_name: class_name.clone(),
                    template_nodes: &[],
                    template_source: None,
                    declarations: &[],
                    own_declaration: metadata_to_declaration(
                        DeclarationSourceMetadata::Directive(directive),
                        cls,
                        "directive",
                        None,
                    ),
                    host_properties: &directive.host_properties,
                    host_bindings: &cls.host_bindings,
                    host_listeners: &cls.host_listeners,
                    is_standalone: directive.standalone,
                    preserve_whitespaces: None,
                    schemas: Vec::new(),
                    type_parameters: cls.type_parameters.as_deref(),
                    pipe_registry: None,
                    enable_selectorless: false,
                    selectorless_enabled: false,
                    foreign_imports: None,
                });
            }
        }
    }
    tcb_targets
}

/// `needs_ng_content_selectors`.
fn needs_ng_content_selectors(decl: &DeclarationMetadata) -> bool {
    ng_transform::dependency_templates::needs_ng_content_selectors(decl)
}

fn to_utf16_offset(offsets: &Utf8ToUtf16, mut byte_offset: u32) -> u32 {
    if let Some(mut converter) = offsets.converter() {
        converter.convert_offset(&mut byte_offset);
    }
    byte_offset
}

/// `seed_cache_from_file`.
fn seed_selectors(
    selectors: &Mutex<Selectors>,
    edits: u64,
    file_id: FileId,
    source_text: &str,
    classes: &[ClassMetadata],
    tcb_templates: &HashMap<u32, TcbTemplate>,
) {
    if tcb_templates.is_empty() {
        return;
    }
    let offsets = Utf8ToUtf16::new(source_text);
    for cls in classes {
        let (Some(class_name), Some(name_span), Some(parsed)) = (
            cls.class_name.as_ref(),
            cls.name_span.as_ref(),
            tcb_templates.get(&cls.span.start),
        ) else {
            continue;
        };
        let name_start = to_utf16_offset(&offsets, name_span.start);
        let mut selectors = selectors.lock().unwrap();
        if selectors.edits == edits {
            selectors.known.insert(
                (file_id, class_name.clone(), name_start),
                parsed.ng_content_selectors.clone(),
            );
        }
    }
}

fn is_same_file_decl(decl: &DeclarationMetadata, file_path: &str, file_id: FileId) -> bool {
    match decl.file_path.as_deref() {
        None => true,
        Some(dep_path) => dep_path == file_path || decl.file_id == file_id,
    }
}

/// `resolve_ng_content_selectors_async`, recording in `dependencies` every other file whose
/// selectors it used.
#[allow(clippy::too_many_arguments)]
async fn resolve_ng_content_selectors(
    analyzer: &Analyzer,
    file_path: &str,
    file_id: FileId,
    source_text: &str,
    classes: &[ClassMetadata],
    tcb_templates: &HashMap<u32, TcbTemplate>,
    options: &TransformOptions,
    use_poisoned_data: bool,
    cache: &Mutex<Selectors>,
    edits: u64,
    dependencies: &mut HashSet<FileId>,
) -> HashMap<u32, Vec<DeclarationMetadata>> {
    let eligible_components: Vec<&ClassMetadata> = classes
        .iter()
        .filter(|cls| {
            cls.class_name.is_some()
                && cls
                    .component
                    .as_ref()
                    .is_some_and(|comp| !comp.is_jit && (!comp.is_poisoned || use_poisoned_data))
                && tcb_templates.contains_key(&cls.span.start)
        })
        .collect();
    if eligible_components.is_empty() {
        return HashMap::new();
    }
    let engine = analyzer.engine();

    // The selectors this block reads, from the shared cache or parsed below.
    let mut read: HashMap<DependencyKey, Vec<String>> = HashMap::new();

    // 1. Missing cross-file source component dependencies, grouped by declaring file.
    let mut missing: HashMap<FileId, HashSet<(String, u32)>> = HashMap::new();
    for cls in &eligible_components {
        let Some(component) = &cls.component else {
            continue;
        };
        for decl in component.resolved_declarations.as_deref().unwrap_or_default() {
            if !needs_ng_content_selectors(decl) || is_same_file_decl(decl, file_path, file_id) {
                continue;
            }
            if engine.is_dts_file(decl.file_id) {
                continue;
            }
            dependencies.insert(decl.file_id);
            let key = (decl.file_id, decl.name.clone(), decl.name_span.start);
            if read.contains_key(&key) {
                continue;
            }
            if let Some(known) = cache.lock().unwrap().known.get(&key) {
                read.insert(key, known.clone());
                continue;
            }
            missing
                .entry(decl.file_id)
                .or_default()
                .insert((decl.name.clone(), decl.name_span.start));
        }
    }

    // 2. Fetch their metadata and parse their templates.
    let missing_entries: Vec<(FileId, HashSet<(String, u32)>)> = missing.into_iter().collect();
    let fetched_metadata = futures::future::join_all(
        missing_entries
            .iter()
            .map(|(dep_file_id, _)| engine.get_metadata_for_file_id(*dep_file_id)),
    )
    .await;
    let mut pending = Vec::new();
    for ((dep_file_id, class_ids), metadata) in missing_entries.into_iter().zip(fetched_metadata) {
        let Some(metadata) = metadata else {
            continue;
        };
        for (name, name_start) in class_ids {
            let Some(class_meta) = metadata.classes.iter().find(|c| {
                c.name_span.is_some_and(|s| s.start == name_start)
                    && c.class_name.as_deref() == Some(name.as_str())
                    && c.component.is_some()
            }) else {
                continue;
            };
            let Some(dep_component) = class_meta.component.clone() else {
                continue;
            };
            pending.push((dep_file_id, name, name_start, dep_component, metadata.file_path.clone()));
        }
    }
    let parsed = futures::future::join_all(pending.iter().map(|(_, _, _, component, path)| {
        parse_component_ng_content_selectors(component, path, analyzer, options)
    }))
    .await;
    for ((dep_file_id, name, name_start, _, _), selectors) in pending.into_iter().zip(parsed) {
        let key = (dep_file_id, name, name_start);
        let mut cache = cache.lock().unwrap();
        if cache.edits == edits {
            cache.known.insert(key.clone(), selectors.clone());
        }
        read.insert(key, selectors);
    }

    // 3. Each eligible component's declarations, with the selectors filled in.
    let mut content_offsets: Option<Utf8ToUtf16> = None;
    let mut same_file_fallback: HashMap<(String, u32), Vec<String>> = HashMap::new();
    let mut resolved_by_class: HashMap<u32, Vec<DeclarationMetadata>> = HashMap::new();
    for cls in &eligible_components {
        let Some(component) = &cls.component else {
            continue;
        };
        let declarations = component.resolved_declarations.as_deref().unwrap_or_default();
        let mut enriched: Option<Vec<DeclarationMetadata>> = None;
        for (i, decl) in declarations.iter().enumerate() {
            if !needs_ng_content_selectors(decl) {
                continue;
            }
            let selectors = if is_same_file_decl(decl, file_path, file_id) {
                let offsets = content_offsets.get_or_insert_with(|| Utf8ToUtf16::new(source_text));
                let same_cls = classes.iter().find(|c| {
                    c.class_name.as_deref() == Some(decl.name.as_str())
                        && c.component.is_some()
                        && c.name_span
                            .is_some_and(|s| to_utf16_offset(offsets, s.start) == decl.name_span.start)
                });
                match same_cls {
                    Some(same_cls) => {
                        if let Some(parsed) = tcb_templates.get(&same_cls.span.start) {
                            Some(parsed.ng_content_selectors.clone())
                        } else if let Some(same_comp) = same_cls.component.as_ref() {
                            let fallback_key = (decl.name.clone(), decl.name_span.start);
                            if let Some(cached) = same_file_fallback.get(&fallback_key) {
                                Some(cached.clone())
                            } else {
                                let parsed = parse_component_ng_content_selectors(
                                    same_comp, file_path, analyzer, options,
                                )
                                .await;
                                same_file_fallback.insert(fallback_key, parsed.clone());
                                Some(parsed)
                            }
                        } else {
                            None
                        }
                    }
                    None => None,
                }
            } else {
                read
                    .get(&(decl.file_id, decl.name.clone(), decl.name_span.start))
                    .cloned()
            };
            let Some(selectors) = selectors else {
                continue;
            };
            let list = enriched.get_or_insert_with(|| declarations.to_vec());
            list[i].ng_content_selectors = Some(selectors);
        }
        if let Some(enriched) = enriched {
            resolved_by_class.insert(cls.span.start, enriched);
        }
    }
    resolved_by_class
}

/// `parse_component_ng_content_selectors_async`.
async fn parse_component_ng_content_selectors(
    component: &ComponentMetadata,
    file_path: &str,
    analyzer: &Analyzer,
    options: &TransformOptions,
) -> Vec<String> {
    let loaded_external = if component.template.is_none() {
        if let Some(url) = component.template_url.as_ref().filter(|url| !url.url.is_empty()) {
            analyzer
                .engine()
                .read_resource(file_path, &url.url, ng_analyze::ResourceKind::Template)
                .await
                .and_then(|res| res.content)
        } else {
            None
        }
    } else {
        None
    };
    let Some(template) = component
        .template
        .as_deref()
        .or(loaded_external.as_deref())
        .filter(|t| !t.is_empty())
    else {
        return Vec::new();
    };
    let template_url = component
        .template_url
        .as_ref()
        .filter(|url| !url.resolved_path.is_empty())
        .map_or(file_path, |url| url.resolved_path.as_str());
    let parse_options = ng_template_parser::ParseTemplateOptions {
        preserve_whitespaces: component
            .preserve_whitespaces
            .or(options.preserve_whitespaces)
            .unwrap_or(false),
        ..template_parse_options(options)
    };
    ng_template_parser::parse_template(template, template_url, &parse_options).ng_content_selectors
}
