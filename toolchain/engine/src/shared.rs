//! One analyzer for several JavaScript threads. A build generates its code on a few of them, each with
//! an ngp `HybridCompiler` of its own (compile-pool.ts), and they all ask the same analysis.
//!
//! ng-analyze's own `Analyzer` belongs to the thread that made it, as every object JavaScript holds
//! does. Its methods don't: they take `&self`, and the engine's own threads call them all the time.
//! So this class has the same ones over an `Arc`, and `attach` gives another thread one to the same
//! analyzer.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use futures::channel::mpsc::UnboundedReceiver;
use futures::{FutureExt, StreamExt};
use napi::bindgen_prelude::Object;
use napi::{Env, Error, Result};
use napi_derive::napi;
use ng_analyze::compiler::analyzer::get_global_pool;
use ng_analyze::{AnalysisResult, Analyzer, AnalyzerOptions, CompilationChunk, FileInvalidation, FileUpdate, ResolvedResource, TemplateUsage};

use crate::writer::Writer;

type Chunks = UnboundedReceiver<std::result::Result<CompilationChunk, String>>;

struct Shared {
    analyzer: Analyzer,
    /// The pass `analyzeProgram` started.
    ahead: Mutex<Option<Chunks>>,
    /// See `without_slots`, by file.
    without_slots: Mutex<HashMap<String, Arc<HashSet<u32>>>>,
    writer: Arc<Writer>,
}

impl Shared {
    fn metadata(&self, file_path: String) -> Result<Option<AnalysisResult>> {
        self.analyzer.get_metadata_for_file_checked(file_path).map_err(Error::from_reason)
    }

    /// Where the name starts of each component in a file whose template has no `<ng-content>`.
    fn without_slots(&self, file_path: &str) -> Result<Arc<HashSet<u32>>> {
        if let Some(found) = self.without_slots.lock().unwrap().get(file_path) {
            return Ok(found.clone());
        }
        let classes = self.metadata(file_path.into())?.map_or_else(Vec::new, |metadata| metadata.classes);
        let components = classes.into_iter().filter(|class| {
            let template = class.component.as_ref().and_then(|component| component.template.as_ref());
            // The word alone rules out every way to write the tag.
            template.is_some_and(|template| !template.to_ascii_lowercase().contains("ng-content"))
        });
        let found = Arc::new(components.filter_map(|class| Some(class.name_span?.start)).collect::<HashSet<u32>>());
        self.without_slots.lock().unwrap().insert(file_path.into(), found.clone());
        Ok(found)
    }
}

/// The open ones, by the id another thread attaches with.
fn open() -> MutexGuard<'static, (u32, HashMap<u32, Arc<Shared>>)> {
    static OPEN: OnceLock<Mutex<(u32, HashMap<u32, Arc<Shared>>)>> = OnceLock::new();
    OPEN.get_or_init(Default::default).lock().unwrap()
}

fn is_declaration_file(file: &str) -> bool {
    [".d.ts", ".d.mts", ".d.cts"].iter().any(|ending| file.ends_with(ending))
}

/// Files `analyzeProgram` went through.
#[napi(object)]
pub struct AnalyzedFiles {
    /// Those a compile can change.
    pub angular: Vec<String>,
    pub others: Vec<String>,
}

/// ngp's `Analyzer`, for every thread that attaches to it.
#[napi]
pub struct SharedAnalyzer {
    id: u32,
    shared: Option<Arc<Shared>>,
}

#[napi]
impl SharedAnalyzer {
    #[napi(constructor)]
    pub fn new(options: AnalyzerOptions) -> Result<Self> {
        let analyzer = Analyzer::new_core(options).map_err(Error::from_reason)?;
        let shared = Arc::new(Shared { analyzer, ahead: Mutex::new(None), without_slots: Mutex::default(), writer: Arc::default() });
        let mut open = open();
        open.0 += 1;
        let id = open.0;
        open.1.insert(id, shared.clone());
        Ok(Self { id, shared: Some(shared) })
    }

    /// The analyzer another thread made, by its `id`, until that thread closes it.
    #[napi(factory)]
    pub fn attach(id: u32) -> Result<Self> {
        let shared = open().1.get(&id).cloned();
        let shared = shared.ok_or_else(|| Error::from_reason("the analyzer is closed"))?;
        Ok(Self { id, shared: Some(shared) })
    }

    #[napi(getter)]
    pub fn id(&self) -> u32 {
        self.id
    }

    pub(crate) fn metadata(&self, file_path: String) -> Result<Option<AnalysisResult>> {
        self.shared()?.metadata(file_path)
    }

    /// The same, where a component that a template can use says so if it has no slots, as one from a
    /// library does. ngp asks for the metadata of each one that doesn't and parses its template, on
    /// every thread, and most have none.
    pub(crate) fn metadata_with_slots(&self, file_path: String) -> Result<Option<AnalysisResult>> {
        let shared = self.shared()?;
        let mut metadata = shared.metadata(file_path.clone())?;
        let components = metadata.iter_mut().flat_map(|metadata| &mut metadata.classes).filter_map(|class| class.component.as_mut());
        for declaration in components.filter_map(|component| component.resolved_declarations.as_mut()).flatten() {
            let Some(file) = &declaration.file_path else { continue };
            let is_unknown = declaration.declaration_type == "component" && declaration.ng_content_selectors.is_none();
            // Those of the file itself are parsed for their own compile.
            if is_unknown && *file != file_path && !is_declaration_file(file) && shared.without_slots(file)?.contains(&declaration.name_span.start) {
                declaration.ng_content_selectors = Some(Vec::new());
            }
        }
        Ok(metadata)
    }

    fn shared(&self) -> Result<&Arc<Shared>> {
        self.shared.as_ref().ok_or_else(|| Error::from_reason("the analyzer is closed"))
    }

    /// Starts analyzing the whole program on the engine's threads. `analyzed` hands out its files.
    #[napi]
    pub fn analyze_program(&self) -> Result<()> {
        let shared = self.shared()?;
        let chunks = shared.analyzer.analyze_optimized_core(get_global_pool().clone()).map_err(Error::from_reason)?;
        *shared.ahead.lock().unwrap() = Some(chunks);
        Ok(())
    }

    /// The files `analyzeProgram` finished since the last call, at least one, or null when there are
    /// no more.
    #[napi(ts_return_type = "Promise<AnalyzedFiles | null>")]
    pub fn analyzed<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let shared = self.shared()?.clone();
        let (deferred, promise) = env.create_deferred()?;
        // Not one of the engine's threads: this one only waits.
        std::thread::spawn(move || {
            let mut ahead = shared.ahead.lock().unwrap();
            let mut files = AnalyzedFiles { angular: Vec::new(), others: Vec::new() };
            let mut add = |chunk: CompilationChunk| {
                for file in chunk.files {
                    // ngp has nothing to write into a file with neither.
                    let unchanged = file.classes.is_empty() && file.signal_debug_names.is_empty();
                    if unchanged { &mut files.others } else { &mut files.angular }.push(file.file_path);
                }
            };
            let first = ahead.as_mut().and_then(|chunks| futures::executor::block_on(chunks.next()));
            let more = matches!(first, Some(Ok(_)));
            if let Some(Ok(chunk)) = first {
                add(chunk);
                while let Some(Some(Ok(chunk))) = ahead.as_mut().map(|chunks| chunks.next().now_or_never().flatten()) {
                    add(chunk);
                }
            } else {
                *ahead = None;
            }
            drop(ahead);
            deferred.resolve(move |_| Ok(more.then_some(files)));
        });
        Ok(promise)
    }

    #[napi]
    pub fn get_metadata_for_file(&self, file_path: String) -> Result<Option<AnalysisResult>> {
        self.metadata(file_path)
    }

    /// The same without `resolvedDeclarations`, everything a component's template can use. For a
    /// component an NgModule declares that's the module's whole scope: a megabyte as JavaScript
    /// objects in a large app, and most who ask about another file's component don't read it.
    #[napi]
    pub fn get_metadata_without_scopes(&self, file_path: String) -> Result<Option<AnalysisResult>> {
        let mut metadata = self.metadata(file_path)?;
        for class in metadata.iter_mut().flat_map(|metadata| &mut metadata.classes) {
            if let Some(component) = &mut class.component {
                component.resolved_declarations = None;
            }
        }
        Ok(metadata)
    }

    /// The template of each class in a file that has an `<ng-content>` in it, and an empty one for
    /// any other class. Every module that uses a component asks for its slots, and its metadata as
    /// JavaScript objects costs many times what reading the template does.
    #[napi]
    pub fn get_templates_with_slots(&self, file_path: String) -> Result<Vec<String>> {
        let classes = self.metadata(file_path)?.map_or_else(Vec::new, |metadata| metadata.classes);
        let templates = classes.into_iter().map(|class| {
            let component = class.component?;
            let template = component.template.or_else(|| {
                // A missing one is reported by the component's own compile.
                let text = std::fs::read(component.template_url?.resolved_path).ok()?;
                Some(String::from_utf8_lossy(&text).into_owned())
            });
            template.filter(|template| template.contains("<ng-content"))
        });
        Ok(templates.map(Option::unwrap_or_default).collect())
    }

    #[napi]
    pub fn get_file_content(&self, file_path: String) -> Result<String> {
        self.shared()?.analyzer.get_file_content_core(file_path).map_err(Error::from_reason)
    }

    #[napi]
    pub fn read_resource(&self, containing_file: String, url: String) -> Result<Option<ResolvedResource>> {
        self.shared()?.analyzer.read_resource_checked(containing_file, url).map_err(Error::from_reason)
    }

    #[napi]
    pub fn canonical_paths(&self, paths: Vec<String>) -> Result<Vec<String>> {
        Ok(self.shared()?.analyzer.canonical_paths_core(paths))
    }

    #[napi]
    pub fn get_ts_file_for_template(&self, template_path: String) -> Result<Option<Vec<TemplateUsage>>> {
        Ok(self.shared()?.analyzer.get_ts_file_for_template_core(template_path))
    }

    #[napi]
    pub fn update_file_content(&self, updates: Vec<FileUpdate>) -> Result<Vec<String>> {
        self.shared()?.without_slots.lock().unwrap().clear();
        self.shared()?.analyzer.update_file_content_core(updates).map_err(Error::from_reason)
    }

    #[napi]
    pub fn invalidate_files(&self, updates: Vec<FileInvalidation>) -> Result<Vec<String>> {
        self.shared()?.without_slots.lock().unwrap().clear();
        self.shared()?.analyzer.invalidate_files_core(updates).map_err(Error::from_reason)
    }

    /// Writes a file on a thread of its own, and its folder if that's not there yet. Without
    /// `isRequired`, one that can't be written is left out.
    #[napi]
    pub fn write_later(&self, path: String, text: String, is_required: bool) -> Result<()> {
        self.shared()?.writer.write(path.into(), text, is_required);
        Ok(())
    }

    /// Resolves once every `writeLater` so far is on disk. Rejects when a required one isn't.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn written<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let writer = self.shared()?.writer.clone();
        let (deferred, promise) = env.create_deferred()?;
        std::thread::spawn(move || match writer.finish() {
            Ok(()) => deferred.resolve(|_| Ok(())),
            Err(error) => deferred.reject(Error::from_reason(error)),
        });
        Ok(promise)
    }

    /// Lets go of the analyzer. Its thread's own `close` keeps others from attaching, and resolves
    /// once nothing holds the analysis: call it after the others are done.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn close<'env>(&mut self, env: &'env Env) -> Result<Object<'env>> {
        let shared = self.shared.take();
        open().1.remove(&self.id);
        let (deferred, promise) = env.create_deferred()?;
        std::thread::spawn(move || {
            drop(shared);
            crate::memory::give_back();
            deferred.resolve(|_| Ok(()));
        });
        Ok(promise)
    }
}
