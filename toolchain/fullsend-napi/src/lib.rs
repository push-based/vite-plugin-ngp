//! A Node (N-API) binding for full-send's per-file compile: `FullSendCompiler` opens an
//! ng-transform `Project` from a tsconfig and compiles one module at a time, as the plugin drives
//! hybrid ngp's `HybridCompiler.processFile`. Compiles run on threads of their own (pool.rs) and
//! resolve a promise. Metadata and diagnostics cross as JSON strings, code and maps as they are.
//!
//! bench/full-send only. It uses Angular's crates as they are, through their public API, plus
//! the copied type-check steps in `tcb.rs`.

mod block_imports;
mod cached_fs;
mod fingerprint;
// The same as the released engine's.
#[path = "../../engine/src/loads.rs"]
mod loads;
mod memory;
mod metadata;
mod pool;
mod program;
mod record;
mod styles;
mod tcb;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, RwLock};

use futures::channel::mpsc::UnboundedReceiver;
use futures::{FutureExt, StreamExt};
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
use crate::program::{Change, Program, Scan};
use crate::styles::{FileStyles, Styles};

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
    /// This and the i18n options come from the tsconfig unless they're given.
    #[serde(default)]
    support_jit_mode: Option<bool>,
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
    /// The plugin asks for the files a page loads rather than the program's: program.rs.
    #[serde(default)]
    few_files: bool,
    /// With `fewFiles`: where to keep what reading the program found for the next run (record.rs).
    #[serde(default)]
    record_path: Option<PathBuf>,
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
    /// Whether the file's type-check block is now at `tcbPath`.
    pub wrote_tcb: bool,
}

/// Files `analyzeAhead` went through.
#[napi(object)]
pub struct ProgramFiles {
    /// Those a compile can change.
    pub angular: Vec<String>,
    pub others: Vec<String>,
}

/// A module compiled from the text the analyzer has.
#[napi(object)]
pub struct CompiledFile {
    pub content: String,
    /// As `getMetadataForFile`.
    pub metadata: Option<String>,
    /// Null when the plugin has inline styles to compile first: `processFile` does the rest.
    pub output: Option<ProcessedFile>,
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

/// An import, and the file it's in.
#[napi(object)]
pub struct ScannedImport {
    pub specifier: String,
    pub importer: String,
}

/// Finds which modules an app loads, for the packages among them. It follows the relative imports
/// of the program's files, and those the tsconfig's `paths` map if the bundler does. Every other
/// import is for whoever asks: what a package or an alias leads to is the bundler's to say.
#[napi]
pub struct ProgramScan {
    compiler: Arc<Compiler>,
    follows_paths: bool,
    scan: Option<Scan>,
}

#[napi]
impl ProgramScan {
    #[napi(constructor)]
    pub fn new(compiler: &FullSendCompiler, follows_paths: bool) -> Result<Self> {
        Ok(Self { compiler: compiler.compiler()?.clone(), follows_paths, scan: None })
    }

    /// The imports the scan goes on with once it has come to `file`, without those it has given
    /// before. Null when the program doesn't say: the file has to be read.
    #[napi]
    pub fn imports(&mut self, file: String) -> Option<Vec<ScannedImport>> {
        let (state, _) = self.compiler.program.as_ref()?;
        let state = state.lock().unwrap();
        let ProgramState::Read(Some(program)) = &*state else { return None };
        let scan = self.scan.get_or_insert_with(|| program.start_scan(self.follows_paths));
        let imports = program.scan(&file, scan)?.into_iter();
        Some(imports.map(|(name, path)| ScannedImport { specifier: name.into(), importer: path.to_string_lossy().into() }).collect())
    }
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
    tcb_writer: Arc<tcb::Writer>,
    /// With `fewFiles`: the program, once it's been read. No file is analyzed before.
    program: Option<(Mutex<ProgramState>, Condvar)>,
    tsconfig_path: PathBuf,
    /// Locked while the record is written, and None once the compiler is closed.
    record_path: Mutex<Option<PathBuf>>,
    /// The record is only good for a program read with the same.
    record_key: String,
}

enum ProgramState {
    /// With the edits since the reading started.
    Reading(Vec<Change>),
    /// None when it couldn't be: the analyzer then takes its entry points from the tsconfig.
    Read(Option<Program>),
}

impl Compiler {
    /// `Project::open`, or the same project on the host that hands `transform_style` out.
    fn open(tsconfig_path: &Path, config: ProjectConfig, root_dir: &Path, req: &OpenRequest, fs: Arc<CachedFs>) -> Result<Self> {
        let tcb_options = TransformOptions {
            preserve_whitespaces: Some(true),
            enable_hmr: false,
            ..config.options.clone()
        };
        // What an import leads to depends on these, and on how full-send resolves it.
        let options = (&config.preserve_symlinks, &config.options.node_modules_path_override, &config.root_dirs);
        let record_key = format!("{}\n{tsconfig_path:?}\n{root_dir:?}\n{options:?}", include_str!("../../versions.env"));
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
            tcb_writer: Arc::default(),
            program: None,
            tsconfig_path: tsconfig_path.to_path_buf(),
            record_path: Mutex::new(req.record_path.clone()),
            record_key,
        })
    }

    /// Reads the program on threads of its own, and makes the files that can declare an NgModule
    /// the analyzer's entry points.
    fn read_program(self: &Arc<Self>, updates: Option<Arc<Updates>>) {
        let compiler = self.clone();
        std::thread::spawn(move || {
            let Some((state, ready)) = &compiler.program else { return };
            let analyzer = compiler.project.analyzer();
            let tsconfig = &compiler.tsconfig_path;
            let record_path = compiler.record_path.lock().unwrap().clone();
            let read = || match &record_path {
                Some(path) => Program::read_disk(analyzer, tsconfig, &compiler.fs, path, compiler.record_key.clone()),
                None => Program::read(analyzer, tsconfig).map(|program| (program, None)),
            };
            let read = std::panic::catch_unwind(std::panic::AssertUnwindSafe(read)).unwrap_or_default();
            let (mut program, record) = read.map_or((None, None), |(program, record)| (Some(program), record));
            // They hold every folder of the program by now, and a page's files are in a few of them.
            compiler.forget_lookups();
            let mut state = state.lock().unwrap();
            if let (Some(read), ProgramState::Reading(changes)) = (&mut program, &*state) {
                read.update(analyzer, tsconfig, changes);
                if analyzer.set_entry_points_core(paths(read.entry_points())).is_err() {
                    program = None;
                }
            }
            *state = ProgramState::Read(program);
            drop(state);
            ready.notify_all();
            if let Some(updates) = updates.filter(|_| !compiler.program_is(Program::has_no_ng_modules)) {
                // Before the first edit asks for it. If it can't be opened, that edit says why.
                let _ = updates.apart(&compiler, |_| Ok(()));
            }
            // Without it, the next run reads everything again.
            if let (Some(record), Some(path)) = (record, &*compiler.record_path.lock().unwrap()) {
                let _ = record.save(path);
            }
            memory::collect();
        });
    }

    fn is_reading(&self) -> bool {
        self.program.as_ref().is_some_and(|(state, _)| matches!(&*state.lock().unwrap(), ProgramState::Reading(_)))
    }

    /// Forgets the folders it listed and where each import led, as every edit does.
    fn forget_lookups(&self) {
        self.fs.clear();
        self.project.clear_resolver_cache();
    }

    fn wait_for_program(&self) {
        if let Some((state, ready)) = &self.program {
            drop(ready.wait_while(state.lock().unwrap(), |state| matches!(state, ProgramState::Reading(_))));
        }
    }

    /// Whether the program is read, and `is_so` of it.
    fn program_is(&self, is_so: impl Fn(&Program) -> bool) -> bool {
        self.program
            .as_ref()
            .is_some_and(|(state, _)| matches!(&*state.lock().unwrap(), ProgramState::Read(Some(program)) if is_so(program)))
    }

    /// Tells the program about edits the analyzer has. The files whose analysis that makes stale:
    /// those an NgModule that came or went could declare.
    fn follow(&self, changes: Vec<Change>) -> Result<Vec<String>> {
        let Some((state, _)) = &self.program else { return Ok(Vec::new()) };
        let analyzer = self.project.analyzer();
        match &mut *state.lock().unwrap() {
            ProgramState::Reading(earlier) => earlier.extend(changes),
            ProgramState::Read(Some(program)) => {
                let changed = program.update(analyzer, &self.tsconfig_path, &changes);
                // An update module leaves its file as the entry point, and that may be gone.
                let removed = changes.iter().any(|change| matches!(change, Change::Existence(_)));
                if changed || removed {
                    let stale = analyzer
                        .set_entry_points_core(paths(program.entry_points()))
                        .map_err(Error::from_reason)?;
                    return Ok(if changed { stale } else { Vec::new() });
                }
            }
            ProgramState::Read(None) => {}
        }
        Ok(Vec::new())
    }

    /// The files whose component may use a template, when nothing has asked for the component yet.
    fn owners_of_template(&self, template: &Path) -> Vec<String> {
        let Some((state, _)) = &self.program else { return Vec::new() };
        match &*state.lock().unwrap() {
            ProgramState::Read(Some(program)) => paths(program.owners_of_template(template).into_iter()),
            _ => Vec::new(),
        }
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

    fn process_file(&self, file_path: &str, code: &str, tcb_path: Option<&Path>) -> Result<ProcessedFile> {
        let mut context = if self.prepare_chunk {
            let Some(metadata) = self.metadata(file_path)? else {
                return Ok(ProcessedFile { code: None, map: None, diagnostics: "[]".into(), wrote_tcb: false });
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
        let wrote_tcb = match (tcb_path, &tcb_code) {
            (Some(path), Some(code)) => {
                self.tcb_writer.write(path.to_path_buf(), block_imports::with_absolute_imports(code, file_path));
                true
            }
            _ => false,
        };
        if self.emit_tcb && tcb_path.is_none() {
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
            wrote_tcb,
        })
    }
}

fn paths<'a>(files: impl Iterator<Item = &'a Path>) -> Vec<String> {
    files.map(|path| path.to_string_lossy().into_owned()).collect()
}

fn to_json<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|e| Error::from_reason(format!("Cannot serialize: {e}")))
}

fn from_json<'a, T: Deserialize<'a>>(json: &'a str, what: &str) -> Result<T> {
    serde_json::from_str(json).map_err(|e| Error::from_reason(format!("Invalid {what} JSON: {e}")))
}

/// Makes a component's update module. ng-transform finds the chunk of the component's file by
/// analyzing every file the project reaches, so the file is made the project's only entry point:
/// that leaves the file's own imports rather than the whole app.
///
/// The compiler's own project does it in a program without NgModules, where an analysis comes out the
/// same whatever the entry points are: it has analyzed most of those files already. Other programs
/// need its entry points as they are, so they get a second project over the same tsconfig and edits.
struct Updates {
    request: OpenRequest,
    config: ProjectConfig,
    second: Mutex<Second>,
}

#[derive(Default)]
struct Second {
    project: Option<Compiler>,
    /// The files whose text the plugin sent before the project was open.
    sent: HashSet<String>,
}

impl Updates {
    fn emit(&self, main: &Compiler, file_path: &str, class_name: &str, styles: Option<FileStyles>) -> Result<Option<String>> {
        let emit = |compiler: &Compiler| {
            if let Some(styles) = styles {
                compiler.styles.set(file_path, styles);
            }
            // The same one again changes nothing.
            compiler
                .project
                .analyzer()
                .set_entry_points_core(vec![file_path.to_string()])
                .map_err(Error::from_reason)?;
            compiler
                .styles
                .drive(compiler.host.as_deref(), compiler.project.emit_hmr_update_module_async(file_path, class_name))
                .map_err(Error::from_reason)
        };
        main.wait_for_program();
        if main.program_is(|program| program.has_no_ng_modules() && program.has(file_path)) {
            return emit(main);
        }
        let is_scoped = main.remote_scoped_classes.read().unwrap().contains(&format!("{file_path}#{class_name}"));
        self.apart(main, |second| {
            let module = emit(second)?;
            // A component whose NgModule sets its scope was compiled without `dependencies`, and so
            // is its update: from its own file the project doesn't reach the NgModule. When it does,
            // the update would use imports the component doesn't have, so the page reloads instead.
            let declares_it = || -> Result<bool> {
                let file = second.metadata(file_path)?;
                Ok(file.iter().flat_map(|file| &file.classes).any(|class| {
                    class.class_name.as_deref() == Some(class_name)
                        && class.component.as_ref().is_some_and(|component| component.declaring_ng_module.is_some())
                }))
            };
            Ok(if is_scoped && declares_it()? { None } else { module })
        })
    }

    /// Runs `work` on the second project, opened the first time.
    fn apart<T>(&self, main: &Compiler, work: impl FnOnce(&Compiler) -> Result<T>) -> Result<T> {
        let mut second = self.second.lock().unwrap();
        if second.project.is_none() {
            let root_dir = Path::new(&self.request.root_dir);
            let project = Compiler::open(&main.tsconfig_path, self.config.clone(), root_dir, &self.request, main.fs.clone())?;
            let updates = std::mem::take(&mut second.sent)
                .into_iter()
                .filter_map(|file_path| {
                    let content = main.project.read_file(Path::new(&file_path)).ok()?;
                    Some(FileUpdate { file_path, content, id_kind: None, format: None })
                })
                .collect();
            project.project.analyzer().update_file_content_core(updates).map_err(Error::from_reason)?;
            second.project = Some(project);
        }
        work(second.project.as_ref().unwrap())
    }

    /// Passes on texts `main` was given. It must have them already: `apart` reads them from there.
    fn sent(&self, updates: Vec<FileUpdate>) -> Result<()> {
        let mut second = self.second.lock().unwrap();
        let Some(Compiler { project, .. }) = &second.project else {
            second.sent.extend(updates.into_iter().map(|update| update.file_path));
            return Ok(());
        };
        project.clear_resolver_cache();
        project.analyzer().update_file_content_core(updates).map_err(Error::from_reason)?;
        Ok(())
    }

    /// Passes on edits `main` was told of.
    fn invalidated(&self, updates: Vec<FileInvalidation>) -> Result<()> {
        if let Some(Compiler { project, .. }) = &self.second.lock().unwrap().project {
            project.clear_resolver_cache();
            project.analyzer().invalidate_files_core(updates).map_err(Error::from_reason)?;
        }
        Ok(())
    }
}

#[napi]
pub struct FullSendCompiler {
    compiler: Option<Arc<Compiler>>,
    /// With HMR on.
    updates: Option<Arc<Updates>>,
    /// The pass `analyzeAhead` started, until its last file is handed out.
    ahead: Arc<Mutex<Option<(UnboundedReceiver<std::result::Result<CompilationChunk, String>>, pool::FewAnalyzerThreads)>>>,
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

/// Scopes a component's stylesheet to it, as `encapsulateStyle` of `@angular/compiler` does.
#[napi]
pub fn encapsulate_style(css: String, component_id: String) -> String {
    let [content, host] = ["_ngcontent", "_nghost"].map(|attr| format!("{attr}-{component_id}"));
    ng_shadow_css::ShadowCss::new().shim_css_text(&css, &content, &host)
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
        options.support_jit_mode = req.support_jit_mode.or(options.support_jit_mode);
        options.preserve_whitespaces = req.preserve_whitespaces;
        options.enable_i18n_legacy_message_id_format =
            req.enable_i18n_legacy_message_id_format.unwrap_or(options.enable_i18n_legacy_message_id_format);
        options.i18n_normalize_line_endings_in_icus =
            req.i18n_normalize_line_endings_in_icus.unwrap_or(options.i18n_normalize_line_endings_in_icus);
        options.i18n_use_external_ids = req.i18n_use_external_ids.or(options.i18n_use_external_ids);
        // Both read the tsconfig, and every folder its globs include.
        let is_recorded = req.few_files && req.record_path.is_some();
        let fs = Arc::new(if is_recorded { CachedFs::noting() } else { CachedFs::default() });
        let mut compiler = Compiler::open(&tsconfig_path, config.clone(), root_dir, &req, fs)?;
        if req.few_files {
            memory::claim_little();
        }
        compiler.program = req.few_files.then(|| (Mutex::new(ProgramState::Reading(Vec::new())), Condvar::new()));
        let compiler = Arc::new(compiler);
        let updates = req
            .enable_hmr
            .then(|| Arc::new(Updates { request: req, config, second: Mutex::default() }));
        compiler.read_program(updates.clone());
        Ok(Self {
            compiler: Some(compiler),
            updates,
            ahead: Arc::default(),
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
            compiler.wait_for_program();
            let Some(file) = compiler.metadata(&file_path)? else { return Ok(None) };
            let hash = compiler.fingerprint.then(|| fingerprint::fingerprint(&file)).transpose();
            to_json(&FileMetadata::new(&file, hash.map_err(|error| Error::from_reason(error.to_string()))?)).map(Some)
        })
    }

    /// Resolves once the program is read, to whether it could be. False when it isn't asked for.
    #[napi]
    pub fn has_program<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        on_thread(env, move || {
            compiler.wait_for_program();
            Ok(compiler.program_is(|_| true))
        })
    }

    /// Starts analyzing the whole program on the analyzer's threads, ahead of the compiles that read
    /// it. `analyzed` hands out its files as they're done. An update cancels the pass, which then
    /// ends early.
    #[napi]
    pub fn analyze_ahead(&self) -> Result<()> {
        let few = pool::use_few_analyzer_threads();
        let chunks = self
            .project()?
            .analyzer()
            .analyze_optimized_core(get_global_pool().clone())
            .map_err(Error::from_reason)?;
        *self.ahead.lock().unwrap() = Some((chunks, few));
        Ok(())
    }

    /// The files `analyzeAhead` finished since the last call, at least one, or null when there are
    /// no more.
    #[napi(ts_return_type = "Promise<ProgramFiles | null>")]
    pub fn analyzed<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let ahead = self.ahead.clone();
        let (deferred, promise) = env.create_deferred()?;
        // Not a compile thread: this one only waits.
        std::thread::spawn(move || {
            let mut ahead = ahead.lock().unwrap();
            let mut files = ProgramFiles { angular: Vec::new(), others: Vec::new() };
            let mut add = |chunk: CompilationChunk| {
                for file in chunk.files {
                    // What ng-transform's compile returns early without.
                    let unchanged = file.classes.is_empty() && file.signal_debug_names.is_empty();
                    if unchanged { &mut files.others } else { &mut files.angular }.push(file.file_path);
                }
            };
            let first = ahead.as_mut().and_then(|(chunks, _)| futures::executor::block_on(chunks.next()));
            let more = matches!(first, Some(Ok(_)));
            if let Some(Ok(chunk)) = first {
                add(chunk);
                while let Some(Some(Ok(chunk))) = ahead.as_mut().map(|(chunks, _)| chunks.next().now_or_never().flatten()) {
                    add(chunk);
                }
            } else {
                *ahead = None;
            }
            deferred.resolve(move |_| Ok(more.then_some(files)));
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
        self.compiler()?.fs.clear();
        let project = self.project()?;
        project.clear_resolver_cache();
        let mut invalidated = project
            .analyzer()
            .update_file_content_core(updates.clone())
            .map_err(Error::from_reason)?;
        if let Some(second) = &self.updates {
            second.sent(updates)?;
        }
        let changes = paths.iter().map(|path| Change::Content(path.into())).collect();
        invalidated.extend(self.compiler()?.follow(changes)?);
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
        self.compiler()?.fs.clear();
        let changes = updates
            .iter()
            .map(|update| match update.update_type {
                FileUpdateType::Changed => Change::Content(PathBuf::from(&update.file_path)),
                _ => Change::Existence(PathBuf::from(&update.file_path)),
            })
            .collect();
        let project = self.project()?;
        project.clear_resolver_cache();
        let mut invalidated = project
            .analyzer()
            .invalidate_files_core(updates.clone())
            .map_err(Error::from_reason)?;
        if let Some(second) = &self.updates {
            second.invalidated(updates)?;
        }
        invalidated.extend(self.compiler()?.follow(changes)?);
        self.forget(&paths, &invalidated)?;
        to_json(&invalidated)
    }

    /// JSON `TemplateUsage[]` (`{tsFilePath, symbolId}`), or null when no component uses the file.
    #[napi(ts_return_type = "Promise<string | null>")]
    pub fn get_ts_file_for_template<'env>(&self, env: &'env Env, template_path: String) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        on_thread(env, move || {
            compiler.wait_for_program();
            let find = || compiler.project.analyzer().get_ts_file_for_template_core(template_path.clone());
            let mut usages = find();
            if usages.is_none() {
                // The analyzer knows the templates of the files it has analyzed.
                for owner in compiler.owners_of_template(Path::new(&template_path)) {
                    compiler.metadata(&owner)?;
                }
                usages = find();
            }
            usages.as_ref().map(to_json).transpose()
        })
    }

    /// Adds a component, as `<file>#<Class>`, to those whose NgModule sets their scope, or takes it
    /// out: hybrid's `remoteScopedClasses`. The next compile of its file leaves out `dependencies`.
    #[napi]
    pub fn set_remote_scoped(&self, class: String, is_scoped: bool) -> Result<()> {
        let mut classes = self.compiler()?.remote_scoped_classes.write().unwrap();
        if is_scoped {
            classes.insert(class);
        } else {
            classes.remove(&class);
        }
        Ok(())
    }

    /// Compiles one module of a build's program, for a build that compiles it ahead: the text, the
    /// metadata and the output in one call. With `tcbPath`, its type-check block goes there.
    #[napi(ts_return_type = "Promise<CompiledFile>")]
    pub fn compile_file<'env>(&self, env: &'env Env, file_path: String, tcb_path: Option<String>) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        on_thread(env, move || {
            let content = compiler.project.read_file(Path::new(&file_path)).map_err(Error::from_reason)?;
            let analysis = compiler.metadata(&file_path)?;
            let has_styles = compiler.host.is_some()
                && analysis.iter().flat_map(|file| &file.classes).any(|class| {
                    class.component.as_ref().is_some_and(|component| component.styles.as_ref().is_some_and(|styles| !styles.is_empty()))
                });
            let output = (!has_styles)
                .then(|| compiler.process_file(&file_path, &content, tcb_path.as_deref().map(Path::new)))
                .transpose()?;
            let metadata = analysis.map(|file| to_json(&FileMetadata::new(&file, None))).transpose()?;
            Ok(CompiledFile { content, metadata, output })
        })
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
        tcb_path: Option<String>,
    ) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        on_thread(env, move || {
            compiler.wait_for_program();
            if let Some(json) = &styles_json {
                compiler.styles.set(&file_path, from_json(json, "styles")?);
            }
            compiler.process_file(&file_path, &code, tcb_path.as_deref().map(Path::new))
        })
    }

    /// The file's type-check block (`.ngtypecheck.ts` content), or null when it has nothing to
    /// check: hybrid's `getTcbForFile`. Generated without compiling the file, and reused until
    /// the file, or a component whose `<ng-content>` it reads, is edited. `code` is the file's
    /// text, read through the analyzer when left out. Made on a compile thread.
    #[napi(ts_return_type = "Promise<string | null>")]
    pub fn get_tcb_for_file<'env>(&self, env: &'env Env, file_path: String, code: Option<String>) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        on_thread(env, move || {
            compiler.wait_for_program();
            compiler.type_check_block(&file_path, code)
        })
    }

    /// Writes the type-check blocks of files a build doesn't compile, from the compile threads. In:
    /// JSON `[file, where its block goes][]`. A promise of the paths: a file with nothing to check
    /// has no block.
    #[napi(ts_return_type = "Promise<Array<string>>")]
    pub fn write_tcbs<'env>(&self, env: &'env Env, files_json: String) -> Result<Object<'env>> {
        let compiler = self.compiler()?.clone();
        let files: Vec<(String, PathBuf)> = from_json(&files_json, "type-check files")?;
        let (deferred, promise) = env.create_deferred()?;
        std::thread::spawn(move || {
            let (done, finished) = std::sync::mpsc::channel();
            let files = Arc::new(Mutex::new(files.into_iter()));
            // The build's modules compile at the same time, and it waits for those.
            for _ in 0..pool::size().div_ceil(4) {
                let (compiler, files, done) = (compiler.clone(), files.clone(), done.clone());
                pool::spawn(move || {
                    let work = || -> std::result::Result<Vec<String>, String> {
                        let mut written = Vec::new();
                        loop {
                            let Some((file, path)) = files.lock().unwrap().next() else { return Ok(written) };
                            let block = compiler.type_check_block(&file, None).map_err(|error| error.reason.to_string())?;
                            if let Some(code) = block {
                                written.push(path.to_string_lossy().into_owned());
                                compiler.tcb_writer.write(path, block_imports::with_absolute_imports(&code, &file));
                            }
                        }
                    };
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work))
                        .unwrap_or_else(|_| Err("full-send panicked while type-checking".into()));
                    drop(compiler);
                    let _ = done.send(result);
                });
            }
            drop((compiler, done));
            match finished.iter().collect::<std::result::Result<Vec<_>, String>>() {
                Ok(written) => deferred.resolve(move |_| Ok(written.concat())),
                Err(error) => deferred.reject(Error::from_reason(error)),
            }
        });
        Ok(promise)
    }

    /// Resolves once every type-check block handed to `compileFile`, `processFile` and `writeTcbs` is
    /// on disk. The compiler can be closed before it is.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn tcbs_written<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let writer = self.compiler()?.tcb_writer.clone();
        let (deferred, promise) = env.create_deferred()?;
        std::thread::spawn(move || match writer.finish() {
            Ok(()) => deferred.resolve(|_| Ok(())),
            Err(error) => deferred.reject(Error::from_reason(error)),
        });
        Ok(promise)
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
        let compiler = self.compiler()?;
        let Some(updates) = &self.updates else {
            return Ok(None);
        };
        let styles = styles_json.map(|json| from_json(&json, "styles")).transpose()?;
        updates.emit(compiler, &file_path, &class_name, styles)
    }

    /// Gives back what a burst of work left unused, for when nothing more is asked for a while. The
    /// compiler may be closed by then, and `close` does as much.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn trim<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let compiler = self.compiler.clone();
        let (deferred, promise) = env.create_deferred()?;
        std::thread::spawn(move || {
            if let Some(compiler) = compiler {
                // While the program is read, its record is made from what's asked.
                if !compiler.is_reading() {
                    compiler.forget_lookups();
                }
                drop(compiler);
                memory::give_back();
            }
            deferred.resolve(|_| Ok(()));
        });
        Ok(promise)
    }

    /// Drops the project. Every later call throws. A thread frees what it held, which takes a few
    /// tenths of a second for 20,000 files: the promise resolves once the memory is back with the
    /// system (`memory`). At the end of a build nothing needs to wait for it.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn close<'env>(&mut self, env: &'env Env) -> Result<Object<'env>> {
        let compiler = self.compiler.take();
        let updates = self.updates.take();
        // Whoever closes it may delete the folder next.
        if let Some(compiler) = &compiler {
            *compiler.record_path.lock().unwrap() = None;
        }
        if let Some(compiler) = &compiler {
            compiler.project.analyzer().cancel_current_analysis();
        }
        let (deferred, promise) = env.create_deferred()?;
        std::thread::spawn(move || {
            if compiler.is_some() {
                drop((compiler, updates));
                memory::give_back();
            }
            deferred.resolve(|_| Ok(()));
        });
        Ok(promise)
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
