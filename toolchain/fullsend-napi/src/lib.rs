//! A Node (N-API) binding for full-send's per-file compile: `FullSendCompiler` opens an
//! ng-transform `Project` from a tsconfig and compiles one module at a time, as the plugin drives
//! hybrid ngp's `HybridCompiler.processFile`. Compiles run on threads of their own (pool.rs) and
//! resolve a promise. Metadata and diagnostics cross as JSON strings, code and maps as they are.
//!
//! bench/full-send only. It uses Angular's crates as they are, through their public API, plus
//! the copied type-check steps in `tcb.rs`.

mod cached_fs;
mod fingerprint;
mod metadata;
mod pool;
mod styles;
mod tcb;

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use futures::StreamExt;
use napi::bindgen_prelude::{Object, ToNapiValue};
use napi::{Env, Error, Result};
use napi_derive::napi;
use ng_analyze::compiler::analyzer::get_global_pool;
use ng_analyze::{
    AnalysisResult, AnalyzerOptions, BatchingHost, CompilationChunk, DefaultHostConfig,
    FileInvalidation, FileUpdate, FileUpdateType, HostCapabilities,
};
use ng_transform::compiler_options::CompilationMode;
use ng_transform::project::{Project, ProjectConfig};
use ng_transform::remote_scoping::ChunkContext;
use ng_transform::source_map::{generate_map, SourceMapOptions};
use ng_transform::TransformOptions;
use serde::{Deserialize, Serialize};

use crate::cached_fs::CachedFs;
use crate::metadata::FileMetadata;
use crate::styles::Styles;

#[cfg(feature = "mimalloc")]
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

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
    /// Emit partial declarations, for a library.
    #[serde(default)]
    partial: bool,
    /// Angular's version, for partial declarations to name. Angular's release build writes it over
    /// `0.0.0-PLACEHOLDER` in the source, and this builds the source as it is.
    #[serde(default)]
    angular_version: Option<String>,
    /// Take component styles from the plugin, compiled, with each `processFile`: styles.rs.
    #[serde(default)]
    transform_styles: bool,
    /// Generate each module's source map. Default true.
    #[serde(default)]
    source_maps: Option<bool>,
    /// Give each file's metadata a hash of its whole analysis, for the output cache's key.
    #[serde(default)]
    fingerprint: bool,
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

#[napi(object)]
pub struct ProcessedFile {
    /// Null when the file comes out unchanged.
    pub code: Option<String>,
    /// Null when `code` is, and without `sourceMaps`.
    pub map: Option<String>,
    /// JSON `NgDiagnostic[]`.
    pub diagnostics: String,
    pub tcb_code: Option<String>,
}

/// Runs `work` on a compile thread, and gives JavaScript a promise of its result.
fn on_thread<'env, T: ToNapiValue + Send + 'static>(
    env: &'env Env,
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<Object<'env>> {
    let (deferred, promise) = env.create_deferred()?;
    pool::spawn(move || {
        // A panic would drop the promise unsettled and take the thread with it.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work))
            .unwrap_or_else(|_| Err(Error::from_reason("full-send panicked while compiling")));
        match result {
            Ok(value) => deferred.resolve(move |_| Ok(value)),
            Err(error) => deferred.reject(error),
        }
    });
    Ok(promise)
}

/// What a compile reads, shared with the threads it runs on.
struct Compiler {
    project: Project,
    /// What the project reads files through.
    fs: Arc<CachedFs>,
    /// Where full-send asks for a component's compiled styles. None unless `transformStyles`.
    host: Option<Arc<BatchingHost>>,
    styles: Styles,
    emit_tcb: bool,
    source_maps: bool,
    fingerprint: bool,
    prepare_chunk: bool,
    /// Set with `partial`: what goes in place of `0.0.0-PLACEHOLDER`.
    stamp: Option<String>,
    /// Components compiled without `dependencies`, keyed `<file>#<Class>`, as hybrid's
    /// `remoteScopedClasses`.
    remote_scoped_classes: RwLock<HashSet<String>>,
    /// With `emitTcb`: the type-check block each compile generated on its way, by file.
    compiled_tcbs: Mutex<HashMap<String, Option<String>>>,
    /// The options other type-check blocks are generated with: the project's, with whitespace
    /// preserved unless a component says otherwise, as the plugin's `typeCheckHybrid` has them.
    tcb_options: TransformOptions,
    tcb_cache: tcb::TcbCache,
}

impl Compiler {
    /// `Project::open`, or the same project on the host that hands `transform_style` out.
    fn open(tsconfig_path: &Path, config: ProjectConfig, root_dir: &Path, req: &OpenRequest) -> Result<Self> {
        let tcb_options = TransformOptions {
            preserve_whitespaces: Some(true),
            enable_hmr: false,
            ..config.options.clone()
        };
        let fs = Arc::new(CachedFs::default());
        // As `Project::open` sets the analyzer up.
        let analyzer_options = AnalyzerOptions {
            tsconfig_path: Some(tsconfig_path.to_string_lossy().into_owned()),
            optimize: Some(true),
            virtual_files: config.virtual_files,
            node_modules_path_override: config.options.node_modules_path_override.clone(),
            allowed_sources: config.allowed_sources,
            workspace_name: config.workspace_name,
            root_dirs: config.root_dirs.clone(),
            enable_hmr: Some(config.options.enable_hmr),
            default_host: config.preserve_symlinks.map(|preserve_symlinks| DefaultHostConfig {
                preserve_symlinks: Some(preserve_symlinks),
                ..Default::default()
            }),
            ..Default::default()
        };
        let root_dirs = config.root_dirs.iter().flatten().map(|dir| root_dir.join(dir)).collect();
        let root_dir = Some(root_dir.to_path_buf());
        let (project, host) = if req.transform_styles {
            // Only styles are handed out, so the analyzer still counts the host as synchronous and
            // reads files itself.
            let caps = HostCapabilities { transform_style: true, ..Default::default() };
            Project::open_with_physical_fs_and_hybrid_host(
                tsconfig_path,
                analyzer_options,
                None,
                fs.clone(),
                config.options,
                true,
                root_dir,
                root_dirs,
                caps,
            )
            .map(|(project, host)| (project, Some(host)))
        } else {
            Project::open_with_physical_fs(
                tsconfig_path,
                analyzer_options,
                fs.clone(),
                config.options,
                true,
                root_dir,
                root_dirs,
            )
            .map(|project| (project, None))
        }
        .map_err(Error::from_reason)?;
        Ok(Compiler {
            project,
            fs,
            host,
            styles: Styles::default(),
            emit_tcb: req.emit_tcb,
            source_maps: req.source_maps.unwrap_or(true),
            fingerprint: req.fingerprint,
            prepare_chunk: req.prepare_chunk,
            stamp: req.angular_version.clone().filter(|_| req.partial),
            remote_scoped_classes: RwLock::default(),
            compiled_tcbs: Mutex::default(),
            tcb_options,
            tcb_cache: tcb::TcbCache::default(),
        })
    }

    fn metadata(&self, file_path: &str) -> Result<Option<AnalysisResult>> {
        self.project
            .analyzer()
            .get_metadata_for_file_checked(file_path.to_string())
            .map_err(Error::from_reason)
    }

    fn type_check_block(&self, file_path: &str, code: Option<String>) -> Result<Option<String>> {
        if let Some(tcb) = self.compiled_tcbs.lock().unwrap().get(file_path) {
            return Ok(tcb.clone());
        }
        let code = match code {
            Some(code) => code,
            None => match self.project.read_file(Path::new(file_path)) {
                Ok(code) => code,
                Err(_) => return Ok(None),
            },
        };
        self.tcb_cache
            .get(self.project.analyzer(), &self.tcb_options, file_path, &code)
            .map_err(Error::from_reason)
    }

    fn process_file(&self, file_path: &str, code: &str) -> Result<ProcessedFile> {
        let mut context = if self.prepare_chunk {
            let Some(metadata) = self.metadata(file_path)? else {
                return Ok(ProcessedFile { code: None, map: None, diagnostics: "[]".into(), tcb_code: None });
            };
            self.project.prepare_chunk(&CompilationChunk {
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
            .extend(self.remote_scoped_classes.read().unwrap().iter().cloned());
        let output = self
            .styles
            .drive(
                self.host.as_deref(),
                self.project.compile_file_async(Path::new(file_path), code, &context),
            )
            .map_err(Error::from_reason)?;
        // Hybrid's `processFile` returns the emit's diagnostics only; the analyzer's come with the
        // chunk, which the plugin doesn't use.
        let diagnostics = output
            .diagnostics
            .get(output.analyzer_diagnostic_count..)
            .unwrap_or_default();
        let diagnostics = if diagnostics.is_empty() { "[]".into() } else { to_json(&diagnostics)? };
        let tcb_code = output.tcb.map(|tcb| tcb.code).filter(|_| self.emit_tcb);
        if self.emit_tcb {
            self.compiled_tcbs
                .lock()
                .unwrap()
                .insert(file_path.to_string(), tcb_code.clone());
        }
        let changed = !output.edits.is_empty() && output.code != code;
        let map = (changed && self.source_maps).then(|| {
            generate_map(
                code,
                &output.edits,
                SourceMapOptions {
                    file: None,
                    source: Some(file_path),
                    include_content: true,
                },
            )
            .to_json()
        });
        // Each `version` ends its line, so the map's columns stay right.
        let code = changed.then(|| match &self.stamp {
            Some(version) => output.code.replace("0.0.0-PLACEHOLDER", version),
            None => output.code,
        });
        Ok(ProcessedFile {
            code,
            map,
            diagnostics,
            tcb_code: None,
        })
    }
}

fn to_json<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|e| Error::from_reason(format!("Cannot serialize: {e}")))
}

fn from_json<'a, T: Deserialize<'a>>(json: &'a str, what: &str) -> Result<T> {
    serde_json::from_str(json).map_err(|e| Error::from_reason(format!("Invalid {what} JSON: {e}")))
}

#[napi]
pub struct FullSendCompiler {
    compiler: Option<Arc<Compiler>>,
    /// With HMR on: a second project over the same tsconfig and edits, whose only entry point is
    /// the file an update module was last asked for. ng-transform finds the chunk of an update's
    /// file by analyzing every file the project reaches; here that's the file's own imports
    /// rather than the whole app.
    hmr: Option<Compiler>,
    /// The file `hmr` was last pointed at.
    hmr_entry: RefCell<Option<String>>,
}

impl FullSendCompiler {
    fn compiler(&self) -> Result<&Arc<Compiler>> {
        self.compiler
            .as_ref()
            .ok_or_else(|| Error::from_reason("FullSendCompiler is closed"))
    }

    fn project(&self) -> Result<&Project> {
        Ok(&self.compiler()?.project)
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
        options.compilation_mode = if req.partial { CompilationMode::Partial } else { CompilationMode::Full };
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
        let hmr = req
            .enable_hmr
            .then(|| Compiler::open(&tsconfig_path, config.clone(), root_dir, &req))
            .transpose()?;
        let compiler = Compiler::open(&tsconfig_path, config, root_dir, &req)?;
        Ok(Self {
            compiler: Some(Arc::new(compiler)),
            hmr,
            hmr_entry: RefCell::new(None),
        })
    }

    /// JSON `NgDiagnostic[]`: what's wrong with the tsconfig's `angularCompilerOptions`.
    #[napi]
    pub fn option_diagnostics(&self) -> Result<String> {
        to_json(&self.project()?.option_diagnostics())
    }

    /// JSON of the plugin's `AnalysisResult` (metadata.rs), or null when the analyzer has nothing on the file.
    #[napi]
    pub fn get_metadata_for_file<'env>(&self, env: &'env Env, file_path: String) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        on_thread(env, move || {
            let Some(file) = compiler.metadata(&file_path)? else { return Ok(None) };
            let hash = compiler.fingerprint.then(|| fingerprint::fingerprint(&file)).transpose();
            to_json(&FileMetadata::new(&file, hash.map_err(|error| Error::from_reason(error.to_string()))?)).map(Some)
        })
    }

    /// Analyzes the whole program on the analyzer's threads, ahead of the compiles that read it.
    /// A promise of the number of files; an update cancels the pass, which then ends early.
    #[napi]
    pub fn analyze_ahead<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let mut chunks = self
            .project()?
            .analyzer()
            .analyze_optimized_core(get_global_pool().clone())
            .map_err(Error::from_reason)?;
        let (deferred, promise) = env.create_deferred()?;
        // Not a compile thread: this one only waits.
        std::thread::spawn(move || {
            let files = futures::executor::block_on(async {
                let mut files = 0u32;
                while let Some(Ok(chunk)) = chunks.next().await {
                    files += chunk.files.len() as u32;
                }
                files
            });
            deferred.resolve(move |_| Ok(files));
        });
        Ok(promise)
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
        if let Some(Compiler { project: hmr, fs, .. }) = &self.hmr {
            fs.clear();
            hmr.clear_resolver_cache();
            hmr.analyzer()
                .update_file_content_core(updates.clone())
                .map_err(Error::from_reason)?;
        }
        self.compiler()?.fs.clear();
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
        if let Some(Compiler { project: hmr, fs, .. }) = &self.hmr {
            fs.clear();
            hmr.clear_resolver_cache();
            hmr.analyzer()
                .invalidate_files_core(updates.clone())
                .map_err(Error::from_reason)?;
        }
        self.compiler()?.fs.clear();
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
    pub fn set_remote_scoped_classes(&self, classes_json: String) -> Result<()> {
        let classes: Vec<String> = from_json(&classes_json, "classes")?;
        *self.compiler()?.remote_scoped_classes.write().unwrap() = classes.into_iter().collect();
        Ok(())
    }

    /// Compiles one module on a compile thread. `stylesJson` is its compiled styles (styles.rs),
    /// needed with `transformStyles`.
    #[napi(ts_return_type = "Promise<ProcessedFile>")]
    pub fn process_file<'env>(
        &self,
        env: &'env Env,
        file_path: String,
        code: String,
        styles_json: Option<String>,
    ) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        on_thread(env, move || {
            if let Some(json) = &styles_json {
                compiler.styles.set(&file_path, from_json(json, "styles")?);
            }
            compiler.process_file(&file_path, &code)
        })
    }

    /// The file's type-check block (`.ngtypecheck.ts` content), or null when it has nothing to
    /// check: hybrid's `getTcbForFile`. Generated without compiling the file, and reused until
    /// the file, or a component whose `<ng-content>` it reads, is edited. `code` is the file's
    /// text, read through the analyzer when left out. Made on a compile thread.
    #[napi(ts_return_type = "Promise<string | null>")]
    pub fn get_tcb_for_file<'env>(&self, env: &'env Env, file_path: String, code: Option<String>) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        on_thread(env, move || compiler.type_check_block(&file_path, code))
    }

    /// The update module for one component, as TypeScript, or null with HMR off or for a class
    /// that has none.
    #[napi]
    pub fn emit_hmr_update_module(
        &self,
        file_path: String,
        class_name: String,
        styles_json: Option<String>,
    ) -> Result<Option<String>> {
        self.compiler()?;
        let Some(hmr) = &self.hmr else {
            return Ok(None);
        };
        if let Some(json) = &styles_json {
            hmr.styles.set(&file_path, from_json(json, "styles")?);
        }
        let mut entry = self.hmr_entry.borrow_mut();
        if entry.as_deref() != Some(file_path.as_str()) {
            hmr.project
                .analyzer()
                .set_entry_points_core(vec![file_path.clone()])
                .map_err(Error::from_reason)?;
            *entry = Some(file_path.clone());
        }
        hmr.styles
            .drive(
                hmr.host.as_deref(),
                hmr.project.emit_hmr_update_module_async(&file_path, &class_name),
            )
            .map_err(Error::from_reason)
    }

    /// Drops the project. Every later call throws. A thread frees what it held, which takes a tenth
    /// of a second for 5,000 components, and at the end of a build nothing needs to wait for it.
    #[napi]
    pub fn close(&mut self) {
        let compiler = self.compiler.take();
        let hmr = self.hmr.take();
        for project in compiler.iter().map(|c| &c.project).chain(hmr.iter().map(|c| &c.project)) {
            project.analyzer().cancel_current_analysis();
        }
        if compiler.is_some() {
            std::thread::spawn(move || drop((compiler, hmr)));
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
        self.compiler()?
            .compiled_tcbs
            .lock()
            .unwrap()
            .retain(|path, _| !paths.contains(path) && !invalidated.contains(path));
        let stale: Vec<String> = paths.iter().chain(invalidated).cloned().collect();
        self.compiler()?.tcb_cache.invalidate(project.analyzer(), &stale);
        Ok(())
    }
}
