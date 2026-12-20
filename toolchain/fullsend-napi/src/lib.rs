//! A Node (N-API) binding for full-send's per-file compile: `FullSendCompiler` opens an
//! ng-transform `Project` from a tsconfig and compiles one module at a time, as the plugin drives
//! hybrid ngp's `HybridCompiler.processFile`. Every complex value crosses as a JSON string.
//!
//! bench/full-send only. It uses Angular's crates as they are, through their public API, plus
//! the copied type-check steps in `tcb.rs`.

mod tcb;

use std::cell::RefCell;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use napi::{Error, Result};
use napi_derive::napi;
use ng_analyze::{AnalysisResult, CompilationChunk, FileInvalidation, FileUpdate, FileUpdateType, NgDiagnostic};
use ng_transform::compiler_options::CompilationMode;
use ng_transform::project::{Project, ProjectConfig};
use ng_transform::remote_scoping::ChunkContext;
use ng_transform::source_map::{generate_map, SourceMapOptions};
use ng_transform::TransformOptions;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenRequest {
    tsconfig_path: String,
    root_dir: String,
    enable_hmr: bool,
    external_runtime_styles: bool,
    support_jit_mode: bool,
    #[serde(default)]
    preserve_whitespaces: Option<bool>,
    #[serde(default)]
    emit_tcb: bool,
    #[serde(default)]
    enable_i18n_legacy_message_id_format: Option<bool>,
    #[serde(default, rename = "i18nNormalizeLineEndingsInICUs")]
    i18n_normalize_line_endings_in_icus: Option<bool>,
    #[serde(default)]
    i18n_use_external_ids: Option<bool>,
    /// Not part of the plugin's interface: prepare a one-file chunk for each file (remote scoping
    /// and cycle checks within that file) instead of compiling with an empty chunk context, as
    /// hybrid's `processFile` does when it's given no chunk.
    #[serde(default)]
    prepare_chunk: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContentUpdate {
    file_path: String,
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Invalidation {
    file_path: String,
    /// ngp's `FileUpdateType` as a number: 0 Created, 1 Deleted, 2 Changed.
    update_type: u8,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessedFile {
    code: Option<String>,
    map: Option<String>,
    diagnostics: Vec<NgDiagnostic>,
    tcb_code: Option<String>,
}

fn to_json<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|e| Error::from_reason(format!("Cannot serialize: {e}")))
}

fn from_json<'a, T: Deserialize<'a>>(json: &'a str, what: &str) -> Result<T> {
    serde_json::from_str(json).map_err(|e| Error::from_reason(format!("Invalid {what} JSON: {e}")))
}

#[napi]
pub struct FullSendCompiler {
    project: Option<Project>,
    /// With HMR on: a second project over the same tsconfig and edits, whose only entry point is
    /// the file an update module was last asked for. ng-transform finds the chunk of an update's
    /// file by analyzing every file the project reaches; here that's the file's own imports
    /// rather than the whole app.
    hmr_project: Option<Project>,
    /// The file `hmr_project` was last pointed at.
    hmr_entry: RefCell<Option<String>>,
    /// The options type-check blocks are generated with: the project's, with whitespace preserved
    /// unless a component says otherwise, as the plugin's `typeCheckHybrid` has them.
    tcb_options: TransformOptions,
    tcb_cache: RefCell<tcb::TcbCache>,
    emit_tcb: bool,
    prepare_chunk: bool,
    /// Components compiled without `dependencies`, keyed `<file>#<Class>`, as hybrid's
    /// `remoteScopedClasses`.
    remote_scoped_classes: HashSet<String>,
}

impl FullSendCompiler {
    fn project(&self) -> Result<&Project> {
        self.project
            .as_ref()
            .ok_or_else(|| Error::from_reason("FullSendCompiler is closed"))
    }

    fn metadata(&self, file_path: &str) -> Result<Option<AnalysisResult>> {
        self.project()?
            .analyzer()
            .get_metadata_for_file_checked(file_path.to_string())
            .map_err(Error::from_reason)
    }
}

#[napi]
impl FullSendCompiler {
    #[napi(constructor)]
    pub fn new(request_json: String) -> Result<Self> {
        let req: OpenRequest = from_json(&request_json, "request")?;
        let tsconfig_path = PathBuf::from(&req.tsconfig_path);
        // The tsconfig's settings (type-checking options, rootDirs, workspace name), with the
        // options hybrid's caller sets itself put over them.
        let mut config = ProjectConfig::read(&tsconfig_path, false).map_err(Error::from_reason)?;
        let root_dir = Path::new(&req.root_dir);
        let options = &mut config.options;
        options.compilation_mode = CompilationMode::Full;
        options.emit_declaration_only = false;
        options.enable_hmr = req.enable_hmr;
        options.external_runtime_styles = req.external_runtime_styles;
        options.support_jit_mode = Some(req.support_jit_mode);
        options.preserve_whitespaces = req.preserve_whitespaces;
        options.enable_i18n_legacy_message_id_format =
            req.enable_i18n_legacy_message_id_format.unwrap_or(true);
        options.i18n_normalize_line_endings_in_icus =
            req.i18n_normalize_line_endings_in_icus.unwrap_or(false);
        options.i18n_use_external_ids = req.i18n_use_external_ids;
        let tcb_options = TransformOptions {
            preserve_whitespaces: Some(true),
            enable_hmr: false,
            ..config.options.clone()
        };
        let hmr_project = if req.enable_hmr {
            let hmr = Project::open(&tsconfig_path, config.clone(), true, root_dir)
                .map_err(Error::from_reason)?;
            Some(hmr)
        } else {
            None
        };
        let project =
            Project::open(&tsconfig_path, config, true, root_dir).map_err(Error::from_reason)?;
        Ok(Self {
            project: Some(project),
            hmr_project,
            hmr_entry: RefCell::new(None),
            tcb_options,
            tcb_cache: RefCell::new(tcb::TcbCache::default()),
            emit_tcb: req.emit_tcb,
            prepare_chunk: req.prepare_chunk,
            remote_scoped_classes: HashSet::new(),
        })
    }

    /// JSON `NgDiagnostic[]`: what's wrong with the tsconfig's `angularCompilerOptions`.
    #[napi]
    pub fn option_diagnostics(&self) -> Result<String> {
        to_json(&self.project()?.option_diagnostics())
    }

    /// JSON `AnalysisResult`, or null when the analyzer has nothing on the file.
    #[napi]
    pub fn get_metadata_for_file(&self, file_path: String) -> Result<Option<String>> {
        self.metadata(&file_path)?.as_ref().map(to_json).transpose()
    }

    /// In: JSON `[{filePath, content}]`. Out: JSON `string[]`, the files whose analysis is stale.
    #[napi]
    pub fn update_file_content(&self, updates_json: String) -> Result<String> {
        let updates: Vec<ContentUpdate> = from_json(&updates_json, "updates")?;
        if updates.is_empty() {
            return Ok("[]".into());
        }
        let updates: Vec<FileUpdate> = updates
            .into_iter()
            .map(|u| FileUpdate {
                file_path: u.file_path,
                content: u.content,
                id_kind: None,
                format: None,
            })
            .collect();
        let paths: Vec<String> = updates.iter().map(|u| u.file_path.clone()).collect();
        if let Some(hmr) = &self.hmr_project {
            hmr.clear_resolver_cache();
            hmr.analyzer()
                .update_file_content_core(updates.clone())
                .map_err(Error::from_reason)?;
        }
        let project = self.project()?;
        project.clear_resolver_cache();
        let invalidated = project
            .analyzer()
            .update_file_content_core(updates)
            .map_err(Error::from_reason)?;
        self.forget(&paths, &invalidated)?;
        to_json(&invalidated)
    }

    /// In: JSON `[{filePath, updateType}]` (0 Created, 1 Deleted, 2 Changed). Out: JSON `string[]`.
    #[napi]
    pub fn invalidate_files(&self, updates_json: String) -> Result<String> {
        let updates: Vec<Invalidation> = from_json(&updates_json, "invalidations")?;
        if updates.is_empty() {
            return Ok("[]".into());
        }
        let updates = updates
            .into_iter()
            .map(|u| {
                let update_type = match u.update_type {
                    0 => FileUpdateType::Created,
                    1 => FileUpdateType::Deleted,
                    2 => FileUpdateType::Changed,
                    other => {
                        return Err(Error::from_reason(format!("Unknown updateType {other}")))
                    }
                };
                Ok(FileInvalidation {
                    file_path: u.file_path,
                    update_type,
                    id_kind: None,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let paths: Vec<String> = updates.iter().map(|u| u.file_path.clone()).collect();
        if let Some(hmr) = &self.hmr_project {
            hmr.clear_resolver_cache();
            hmr.analyzer()
                .invalidate_files_core(updates.clone())
                .map_err(Error::from_reason)?;
        }
        let project = self.project()?;
        project.clear_resolver_cache();
        let invalidated = project
            .analyzer()
            .invalidate_files_core(updates)
            .map_err(Error::from_reason)?;
        self.forget(&paths, &invalidated)?;
        to_json(&invalidated)
    }

    /// JSON `TemplateUsage[]` (`{tsFilePath, symbolId}`), or null when no component uses the file.
    #[napi]
    pub fn get_ts_file_for_template(&self, template_path: String) -> Result<Option<String>> {
        self.project()?
            .analyzer()
            .get_ts_file_for_template_core(template_path)
            .as_ref()
            .map(to_json)
            .transpose()
    }

    /// Hybrid's `remoteScopedClasses`, which the plugin sets with HMR on: JSON `string[]` of
    /// `<file>#<Class>`. Not part of the plugin's interface.
    #[napi]
    pub fn set_remote_scoped_classes(&mut self, classes_json: String) -> Result<()> {
        let classes: Vec<String> = from_json(&classes_json, "classes")?;
        self.remote_scoped_classes = classes.into_iter().collect();
        Ok(())
    }

    /// Compiles one module: JSON `{code, map, diagnostics, tcbCode}`. `code` is null when the
    /// file comes out unchanged.
    #[napi]
    pub fn process_file(&self, file_path: String, code: String) -> Result<String> {
        let project = self.project()?;
        let Some(metadata) = self.metadata(&file_path)? else {
            return to_json(&ProcessedFile {
                code: None,
                map: None,
                diagnostics: Vec::new(),
                tcb_code: None,
            });
        };
        let mut context = if self.prepare_chunk {
            project.prepare_chunk(&CompilationChunk {
                files: vec![metadata],
                static_edges: None,
                removed_files: None,
                declaration_files: None,
            })
        } else {
            ChunkContext::default()
        };
        context
            .remote_scoped_classes
            .extend(self.remote_scoped_classes.iter().cloned());
        let path = Path::new(&file_path);
        let output = project
            .compile_file(path, &code, &context)
            .map_err(Error::from_reason)?;
        // Hybrid's `processFile` returns the emit's diagnostics only; the analyzer's come with the
        // chunk, which the plugin doesn't use.
        let diagnostics = output
            .diagnostics
            .get(output.analyzer_diagnostic_count..)
            .unwrap_or_default()
            .to_vec();
        let tcb_code = if self.emit_tcb {
            output.tcb.map(|tcb| tcb.code)
        } else {
            None
        };
        let changed = !output.edits.is_empty() && output.code != code;
        let map = changed.then(|| {
            generate_map(
                &code,
                &output.edits,
                SourceMapOptions {
                    file: None,
                    source: Some(&file_path),
                    include_content: true,
                },
            )
            .to_json()
        });
        to_json(&ProcessedFile {
            code: changed.then_some(output.code),
            map,
            diagnostics,
            tcb_code,
        })
    }

    /// The file's type-check block (`.ngtypecheck.ts` content), or null when it has nothing to
    /// check: hybrid's `getTcbForFile`. Generated without compiling the file, and reused until
    /// the file, or a component whose `<ng-content>` it reads, is edited. `code` is the file's
    /// text, read through the analyzer when left out.
    #[napi]
    pub fn get_tcb_for_file(&self, file_path: String, code: Option<String>) -> Result<Option<String>> {
        let project = self.project()?;
        let code = match code {
            Some(code) => code,
            None => match project.read_file(Path::new(&file_path)) {
                Ok(code) => code,
                Err(_) => return Ok(None),
            },
        };
        self.tcb_cache
            .borrow_mut()
            .get(project.analyzer(), &self.tcb_options, &file_path, &code)
            .map_err(Error::from_reason)
    }

    /// The update module for one component, as TypeScript, or null with HMR off or for a class
    /// that has none.
    #[napi]
    pub fn emit_hmr_update_module(&self, file_path: String, class_name: String) -> Result<Option<String>> {
        self.project()?;
        let Some(hmr) = &self.hmr_project else {
            return Ok(None);
        };
        let mut entry = self.hmr_entry.borrow_mut();
        if entry.as_deref() != Some(file_path.as_str()) {
            hmr.analyzer()
                .set_entry_points_core(vec![file_path.clone()])
                .map_err(Error::from_reason)?;
            *entry = Some(file_path.clone());
        }
        hmr.emit_hmr_update_module(Path::new(&file_path), &class_name)
            .map_err(Error::from_reason)
    }

    /// Drops the project. Every later call throws.
    #[napi]
    pub fn close(&mut self) {
        for project in [self.project.take(), self.hmr_project.take()].into_iter().flatten() {
            project.analyzer().cancel_current_analysis();
        }
    }
}

impl FullSendCompiler {
    /// Drops what an edit of `paths` made stale (`invalidated`, as the analyzer reports it): the
    /// cached `<ng-content>` selectors, as `IncrementalSession` does, and type-check blocks.
    fn forget(&self, paths: &[String], invalidated: &[String]) -> Result<()> {
        let project = self.project()?;
        let engine = project.analyzer().engine();
        for path in invalidated {
            project.invalidate_dep_selectors_for_file(engine.intern_path(Path::new(path)));
        }
        let stale: Vec<String> = paths.iter().chain(invalidated).cloned().collect();
        self.tcb_cache.borrow_mut().invalidate(project.analyzer(), &stale);
        Ok(())
    }
}
