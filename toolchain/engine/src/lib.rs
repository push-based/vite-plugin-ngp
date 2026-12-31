//! The native engine: `Analyzer`, which ng-analyze itself exports to JavaScript, and `ProgramFiles`,
//! which tells the plugin what to give that analyzer as its entry points. See program.rs for why.
//!
//! `ProgramFiles` itself never touches the plugin's analyzer. It resolves with one of its own over the
//! same tsconfig and edits, which is never asked for an analysis and so holds next to nothing.

mod cached_fs;
mod loads;
mod memory;
mod program;
mod record;
mod scopes;
mod shared;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use futures::stream::FuturesUnordered;
use futures::{FutureExt, StreamExt};
use napi::bindgen_prelude::Object;
use napi::{Env, Error, Result};
use napi_derive::napi;
use ng_analyze::compiler::analyzer::get_global_pool;
use ng_analyze::{Analyzer, AnalyzerOptions, FileInvalidation, FileUpdate, FileUpdateType, ModuleRef};

use crate::cached_fs::CachedFs;
use crate::program::{Change, Closed, Found, Program, Scan};

/// Something the plugin told its analyzer.
enum Edit {
    Content(FileUpdate),
    Invalid(FileInvalidation),
}

enum State {
    /// With the edits since it started.
    Reading(Vec<Edit>),
    Read(Box<Followed>),
    /// The entry points are the tsconfig's: the program couldn't be read.
    Unknown,
}

struct Shared {
    state: Mutex<State>,
    closed: Closed,
    /// Locked while the record is written.
    record: Mutex<Option<PathBuf>>,
}

/// A program that has been read, and what it takes to follow its edits.
struct Followed {
    analyzer: Analyzer,
    fs: Arc<CachedFs>,
    tsconfig: PathBuf,
    program: Program,
}

impl Followed {
    fn read(tsconfig: PathBuf, record: Option<&Path>, closed: &Closed) -> Option<(Self, Option<Found>)> {
        let fs = Arc::new(CachedFs::noting());
        let options = AnalyzerOptions {
            tsconfig_path: Some(tsconfig.to_string_lossy().into_owned()),
            optimize: Some(true),
            ..Default::default()
        };
        let analyzer = Analyzer::new_core_with_physical_fs(options, fs.clone()).ok()?;
        // What a specifier leads to can change with the resolver that Angular's version brings.
        let key = format!("{}\n{}", include_str!("../../versions.env"), tsconfig.display());
        let (program, found) = Program::read(&analyzer, &tsconfig, &fs, record, key, closed)?;
        let followed = Self { analyzer, fs, tsconfig, program };
        followed.forget();
        Some((followed, found))
    }

    /// Drops what the last resolutions looked up. An edit can make it untrue, and it's every folder
    /// of the program.
    fn forget(&self) {
        self.fs.clear();
        self.analyzer.engine().host().clear_cache();
    }

    /// Whether the entry points changed.
    fn follow(&mut self, edits: Vec<Edit>) -> bool {
        self.forget();
        let mut changes = Vec::new();
        for edit in edits {
            // Neither fails for a path, and nothing here has been analyzed that they'd make stale.
            let _ = match edit {
                Edit::Content(update) => {
                    changes.push(Change::Content(PathBuf::from(&update.file_path)));
                    self.analyzer.update_file_content_core(vec![update])
                }
                Edit::Invalid(update) => {
                    let path = PathBuf::from(&update.file_path);
                    changes.push(match update.update_type {
                        FileUpdateType::Changed => Change::Content(path),
                        _ => Change::Existence(path),
                    });
                    self.analyzer.invalidate_files_core(vec![update])
                }
            };
        }
        let changed = self.program.update(&self.analyzer, &self.tsconfig, &changes);
        self.forget();
        changed
    }

    fn entry_points(&self) -> Vec<String> {
        self.program.entry_points().map(to_string).collect()
    }
}

fn to_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

impl Shared {
    /// Reads the program, and then the edits made meanwhile. Returns what to record.
    fn read(&self, tsconfig: PathBuf) -> Option<Found> {
        let record = self.record.lock().unwrap().clone();
        let read = || {
            let (mut followed, found) = Followed::read(tsconfig, record.as_deref(), &self.closed)?;
            loop {
                let mut state = self.state.lock().unwrap();
                let edits = match &mut *state {
                    State::Reading(edits) => std::mem::take(edits),
                    _ => return None,
                };
                if edits.is_empty() {
                    *state = State::Read(Box::new(followed));
                    return Some(found);
                }
                drop(state);
                followed.follow(edits);
            }
        };
        let found = catch_unwind(AssertUnwindSafe(read)).unwrap_or_default();
        if found.is_none() {
            *self.state.lock().unwrap() = State::Unknown;
        }
        found.flatten()
    }
}

/// The files of a program that can declare an NgModule, kept up to date with the edits the plugin
/// tells its analyzer about. Paths are the analyzer's.
#[napi]
pub struct ProgramFiles {
    shared: Arc<Shared>,
    tsconfig: PathBuf,
}

#[napi]
impl ProgramFiles {
    /// `record` is where to keep what reading the program found, for the next run (record.rs).
    #[napi(constructor)]
    pub fn new(tsconfig: String, record: Option<String>) -> Self {
        let shared = Shared {
            state: Mutex::new(State::Reading(Vec::new())),
            closed: Closed::new(false),
            record: Mutex::new(record.map(PathBuf::from)),
        };
        Self { shared: Arc::new(shared), tsconfig: PathBuf::from(tsconfig) }
    }

    /// Reads the program on threads of its own. Resolves once `entryPoints` has the answer.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn read<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        let (shared, tsconfig) = (self.shared.clone(), self.tsconfig.clone());
        std::thread::spawn(move || {
            let found = shared.read(tsconfig);
            deferred.resolve(|_| Ok(()));
            // Without it, the next run reads everything again.
            if let (Some(found), Some(path)) = (found, &*shared.record.lock().unwrap()) {
                let _ = found.save(path);
            }
        });
        Ok(promise)
    }

    /// The files that can declare an NgModule, in program order. Null while the program is being read,
    /// and for good when it can't be: the analyzer's own entry points are right then.
    #[napi]
    pub fn entry_points(&self) -> Option<Vec<String>> {
        match &*self.shared.state.lock().unwrap() {
            State::Read(followed) => Some(followed.entry_points()),
            _ => None,
        }
    }

    /// As the analyzer's. Whether `entryPoints` changed.
    #[napi]
    pub fn update_file_content(&self, updates: Vec<FileUpdate>) -> bool {
        self.follow(updates.into_iter().map(Edit::Content).collect())
    }

    /// As the analyzer's. Whether `entryPoints` changed.
    #[napi]
    pub fn invalidate_files(&self, updates: Vec<FileInvalidation>) -> bool {
        self.follow(updates.into_iter().map(Edit::Invalid).collect())
    }

    /// The files whose component may use `template`. The analyzer knows for those it has analyzed.
    #[napi]
    pub fn owners_of_template(&self, template: String) -> Vec<String> {
        match &*self.shared.state.lock().unwrap() {
            State::Read(followed) => {
                followed.program.owners_of_template(Path::new(&template)).into_iter().map(to_string).collect()
            }
            _ => Vec::new(),
        }
    }

    /// Stops reading, and drops everything. The record isn't written afterwards: whoever closes this
    /// may delete the folder next.
    #[napi]
    pub fn close(&self) {
        self.shared.closed.store(true, Ordering::Relaxed);
        *self.shared.record.lock().unwrap() = None;
        *self.shared.state.lock().unwrap() = State::Unknown;
    }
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
    shared: Arc<Shared>,
    scan: Mutex<Scan>,
}

#[napi]
impl ProgramScan {
    /// `is_verbatim` is the tsconfig's `verbatimModuleSyntax`. `paths` are the names its `paths` map,
    /// or none when the bundler doesn't follow them.
    #[napi(constructor)]
    pub fn new(program: &ProgramFiles, is_verbatim: bool, paths: Vec<String>) -> Self {
        Self { shared: program.shared.clone(), scan: Mutex::new(Scan::new(is_verbatim, paths)) }
    }

    /// The imports the scan goes on with once it has come to `file`, without those it has given
    /// before. Null when the program doesn't say: the file has to be read.
    #[napi]
    pub fn imports(&self, file: String) -> Option<Vec<ScannedImport>> {
        let State::Read(followed) = &*self.shared.state.lock().unwrap() else { return None };
        let found = followed.program.scan(&file, &mut self.scan.lock().unwrap())?;
        let imports = found.into_iter();
        Some(imports.map(|(name, path)| ScannedImport { specifier: name.into(), importer: to_string(path) }).collect())
    }
}

/// Analyzes files on the engine's threads, so that `analyzer.getMetadataForFile` has an answer ready:
/// it's a call that blocks JavaScript until the file is analyzed. Resolves once they all are. An edit
/// made meanwhile is safe: the analyzer starts what it affects again.
#[napi(ts_return_type = "Promise<void>")]
pub fn analyze_files<'env>(env: &'env Env, analyzer: &Analyzer, files: Vec<String>) -> Result<Object<'env>> {
    let (deferred, promise) = env.create_deferred()?;
    let pool = get_global_pool();
    let mut requests = FuturesUnordered::new();
    for file in files {
        // The result is of no use here, and can be large.
        let request = analyzer.request_metadata_core(ModuleRef::Path(file), pool.clone());
        requests.push(request.map_err(Error::from_reason)?.map(drop));
    }
    pool.spawn_ok(async move {
        while requests.next().await.is_some() {}
        deferred.resolve(|_| Ok(()));
    });
    Ok(promise)
}

impl ProgramFiles {
    fn follow(&self, edits: Vec<Edit>) -> bool {
        let mut state = self.shared.state.lock().unwrap();
        match &mut *state {
            State::Reading(earlier) => {
                earlier.extend(edits);
                false
            }
            State::Read(followed) => followed.follow(edits),
            State::Unknown => false,
        }
    }
}

/// Gives the system back what the engine has freed, for a dev server that has gone quiet.
#[napi(ts_return_type = "Promise<void>")]
pub fn trim<'env>(env: &'env Env) -> Result<Object<'env>> {
    let (deferred, promise) = env.create_deferred()?;
    std::thread::spawn(move || {
        memory::give_back();
        deferred.resolve(|_| Ok(()));
    });
    Ok(promise)
}
