//! The native engine: `Analyzer`, which ng-analyze itself exports to JavaScript, and `ProgramFiles`,
//! which tells the plugin what to give that analyzer as its entry points. See program.rs for why.
//!
//! `ProgramFiles` itself never touches the plugin's analyzer. It resolves with one of its own over the
//! same tsconfig and edits, which is never asked for an analysis and so holds next to nothing.

mod cached_fs;
mod closures;
mod declarations;
mod loads;
mod memory;
mod outline;
mod paths;
mod pool;
mod program;
mod record;
mod scopes;
mod shared;
#[cfg(windows)]
mod windows;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures::stream::FuturesUnordered;
use futures::{FutureExt, StreamExt};
use napi::bindgen_prelude::{Buffer, Object, ToNapiValue};
use napi::{Env, Error, Result};
use napi_derive::napi;
use ng_analyze::compiler::analyzer::get_global_pool;
use ng_analyze::{Analyzer, AnalyzerOptions, FileInvalidation, FileUpdate, FileUpdateType, ModuleRef};

use crate::cached_fs::CachedFs;
use crate::paths::{all_to_engine, from_engine, to_engine};
use crate::program::{Change, Closed, Found, Program, Rest, Scan};
use crate::record::Stamp;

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
    /// Until `complete`. Nothing a page waits for takes what a library's declarations say, so a first
    /// start reads them once its closures are asked for.
    rest: Option<Rest>,
}

impl Followed {
    fn read(tsconfig: PathBuf, record: Option<&Path>, is_partial: bool, closed: &Closed) -> Option<Self> {
        let fs = Arc::new(CachedFs::noting());
        let options = AnalyzerOptions {
            tsconfig_path: Some(tsconfig.to_string_lossy().into_owned()),
            optimize: Some(true),
            ..Default::default()
        };
        let analyzer = Analyzer::new_core_with_physical_fs(options, fs.clone()).ok()?;
        // What a specifier leads to can change with the resolver that Angular's version brings.
        let key = format!("{}\n{}", include_str!("../../versions.env"), tsconfig.display());
        let (program, rest) = Program::read(&analyzer, &tsconfig, &fs, record, key, is_partial, closed)?;
        let followed = Self { analyzer, fs, tsconfig, program, rest };
        if followed.rest.is_none() {
            followed.forget();
        }
        Some(followed)
    }

    /// Reads what `read` left. Returns what to record.
    fn complete(&mut self, closed: &Closed) -> Option<Found> {
        let found = self.program.complete(&self.analyzer, &self.fs, self.rest.take()?, closed);
        self.forget();
        found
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

fn contents(updates: Vec<FileUpdate>) -> Vec<Edit> {
    updates.into_iter().map(|update| Edit::Content(FileUpdate { file_path: to_engine(update.file_path), ..update })).collect()
}

/// A path as the plugin spells it.
fn to_string(path: &Path) -> String {
    from_engine(path.to_string_lossy())
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| {
            // Something panicked halfway through changing it. To panic here too would end the process.
            let mut state = poisoned.into_inner();
            *state = State::Unknown;
            self.state.clear_poison();
            state
        })
    }

    /// Reads the program, and then the edits made meanwhile. Returns what to record.
    fn read(&self, tsconfig: PathBuf, is_partial: bool) -> Option<Found> {
        let record = self.record.lock().unwrap().clone();
        let read = || {
            let mut followed = Followed::read(tsconfig, record.as_deref(), is_partial, &self.closed)?;
            let found = if is_partial { None } else { followed.complete(&self.closed) };
            loop {
                let mut state = self.state();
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
            *self.state() = State::Unknown;
        }
        found.flatten()
    }

    /// What to record goes to `record`, or nowhere without one. Without it, the next run reads
    /// everything again.
    fn save(&self, found: Option<Found>) {
        if let (Some(found), Some(path)) = (found, &*self.record.lock().unwrap()) {
            let _ = found.save(path);
        }
    }

    /// Answers a question that takes the whole program.
    fn ask_whole<T>(self: &Arc<Self>, ask: impl FnOnce(&mut Followed) -> Option<T>) -> Option<T> {
        let mut state = self.state();
        let State::Read(followed) = &mut *state else { return None };
        let found = followed.complete(&self.closed);
        let answer = ask(followed);
        drop(state);
        if found.is_some() {
            let shared = self.clone();
            std::thread::spawn(move || shared.save(found));
        }
        answer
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

    /// Reads the program on threads of its own. Resolves once `entryPoints` has the answer. With
    /// `is_partial`, what a library's files say is left for the first call that takes it, and so is
    /// the record: for a page that waits, when nothing was recorded before.
    #[napi(ts_return_type = "Promise<void>")]
    pub fn read<'env>(&self, env: &'env Env, is_partial: Option<bool>) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        let (shared, tsconfig) = (self.shared.clone(), self.tsconfig.clone());
        std::thread::spawn(move || {
            let found = shared.read(tsconfig, is_partial.unwrap_or_default());
            deferred.resolve(|_| Ok(()));
            shared.save(found);
        });
        Ok(promise)
    }

    /// The files that can declare an NgModule, in program order. Null while the program is being read,
    /// and for good when it can't be: the analyzer's own entry points are right then.
    #[napi]
    pub fn entry_points(&self) -> Option<Vec<String>> {
        match &*self.shared.state() {
            State::Read(followed) => Some(followed.entry_points()),
            _ => None,
        }
    }

    /// As the analyzer's. Whether `entryPoints` changed.
    #[napi]
    pub fn update_file_content(&self, updates: Vec<FileUpdate>) -> bool {
        self.follow(contents(updates))
    }

    /// As the analyzer's. Whether `entryPoints` changed.
    #[napi]
    pub fn invalidate_files(&self, updates: Vec<FileInvalidation>) -> bool {
        self.follow(updates.into_iter().map(|update| Edit::Invalid(FileInvalidation { file_path: to_engine(update.file_path), ..update })).collect())
    }

    /// The files whose component may use `template`. The analyzer knows for those it has analyzed.
    #[napi]
    pub fn owners_of_template(&self, template: String) -> Vec<String> {
        match &*self.shared.state() {
            State::Read(followed) => {
                followed.program.owners_of_template(Path::new(&to_engine(template))).into_iter().map(to_string).collect()
            }
            _ => Vec::new(),
        }
    }

    /// Reads `extra` and what they lead to, then resolves to each module's closure (closures.rs).
    /// `replaced` are files with another text than the disk's. Null when the program can't be read.
    #[napi(ts_return_type = "Promise<Closures | null>")]
    pub fn closures<'env>(&self, env: &'env Env, extra: Vec<String>, replaced: Vec<FileUpdate>) -> Result<Object<'env>> {
        let shared = self.shared.clone();
        in_background(env, move || {
            shared.ask_whole(|followed| {
                followed.program.include(&followed.analyzer, &all_to_engine(extra));
                // Afterwards: only a file it knows takes a new text.
                if !replaced.is_empty() {
                    followed.follow(contents(replaced));
                }
                followed.forget();
                let closures = followed.program.closures();
                Some(Closures {
                    files: closures.iter().map(|(path, ..)| from_engine(*path)).collect(),
                    hashes: to_buffer(closures.iter().map(|(_, hash, _)| *hash).collect()),
                    reached: closures.iter().map(|(.., is_reached)| u8::from(*is_reached)).collect::<Vec<_>>().into(),
                })
            })
        })
    }

    /// The closures that are another than in the last `closures`, by the edits since. Null when that
    /// takes another look at every file.
    #[napi(ts_return_type = "Promise<ChangedClosures | null>")]
    pub fn changed_closures<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let shared = self.shared.clone();
        in_background(env, move || {
            let State::Read(followed) = &mut *shared.state() else { return None };
            let changed = followed.program.changed_closures()?;
            Some(ChangedClosures {
                files: changed.iter().map(|(path, _)| from_engine(*path)).collect(),
                hashes: to_buffer(changed.iter().map(|(_, hash)| *hash).collect()),
            })
        })
    }

    /// The files of the program that have changed since `time`, in milliseconds since 1970, and a
    /// library's declarations too. Null when the program can't be read.
    #[napi(ts_return_type = "Promise<string[] | null>")]
    pub fn changed_since<'env>(&self, env: &'env Env, time: f64) -> Result<Object<'env>> {
        let shared = self.shared.clone();
        in_background(env, move || {
            shared.ask_whole(|followed| Some(followed.program.changed_since(since_1970(time)).into_iter().map(from_engine).collect::<Vec<_>>()))
        })
    }

    /// Stops reading, and drops everything. The record isn't written afterwards: whoever closes this
    /// may delete the folder next.
    #[napi]
    pub fn close(&self) {
        self.shared.closed.store(true, Ordering::Relaxed);
        *self.shared.record.lock().unwrap() = None;
        *self.shared.state() = State::Unknown;
    }
}

/// Hashes have 16 bytes each. One of zeros is no hash.
#[napi(object)]
pub struct Closures {
    pub files: Vec<String>,
    pub hashes: Buffer,
    /// 1 for each file the tsconfig's lead to, else 0.
    pub reached: Buffer,
}

/// Hashes as in `Closures`.
#[napi(object)]
pub struct ChangedClosures {
    pub files: Vec<String>,
    pub hashes: Buffer,
}

/// The hash of each file's content: zeros for one that can't be read. Null when one has changed since
/// `unless_since`, in milliseconds since 1970.
#[napi(ts_return_type = "Promise<Buffer | null>")]
pub fn hash_files<'env>(env: &'env Env, files: Vec<String>, unless_since: Option<f64>) -> Result<Object<'env>> {
    in_background(env, move || {
        let hashes = closures::in_parallel(&files, |file| {
            let path = Path::new(file);
            let hash = std::fs::read(path).map_or(closures::UNKNOWN, |content| closures::hash(&content));
            // Looked at afterwards, so a change while it was read counts too.
            let changed = || Stamp::of(path).is_some_and(|stamp| !stamp.is_older_than(since_1970(unless_since.unwrap_or_default())));
            (!(unless_since.is_some() && changed())).then_some(hash)
        });
        hashes.into_iter().collect::<Option<Vec<_>>>().map(to_buffer)
    })
}

/// The hash of no content.
const NEW: u128 = u128::MAX;

#[napi(object)]
pub struct Read {
    /// As `hash_files` has them. One that had just changed has a hash that no content has: whoever
    /// read it before may not have seen that.
    pub hashes: Buffer,
    /// What each says to others (outline.rs): zeros for one that isn't TypeScript or can't be parsed,
    /// and for one that had just changed.
    pub shapes: Buffer,
    /// Those that say something about a module that isn't theirs, or that give theirs a global name. A
    /// file that never imports them can depend on them, and a type checker's build info doesn't tell.
    pub for_others: Vec<String>,
}

/// Reads files for the type check (type-check-edits.ts). A change after `since`, in milliseconds since
/// 1970, is one that had just happened, and none is without it.
#[napi(ts_return_type = "Promise<Read>")]
pub fn read_files<'env>(env: &'env Env, files: Vec<String>, since: Option<f64>) -> Result<Object<'env>> {
    in_background(env, move || {
        let read = closures::in_parallel(&files, |file| {
            let path = Path::new(file);
            let text = std::fs::read(path).ok();
            let is_new = since.is_some_and(|since| Stamp::of(path).is_some_and(|stamp| !stamp.is_older_than(since_1970(since))));
            let Some(text) = text else { return (if is_new { NEW } else { closures::UNKNOWN }, closures::UNKNOWN, false) };
            let source = std::str::from_utf8(&text).ok().filter(|_| !is_new && program::is_module(path));
            let shape = source.and_then(|text| outline::shape(path, text)).unwrap_or(closures::UNKNOWN);
            (if is_new { NEW } else { closures::hash(&text) }, shape, declarations::is_for_others(&text))
        });
        Read {
            hashes: to_buffer(read.iter().map(|(hash, ..)| *hash).collect()),
            shapes: to_buffer(read.iter().map(|(_, shape, ..)| *shape).collect()),
            for_others: files.into_iter().zip(read).filter(|(_, (_, _, is_one))| *is_one).map(|(file, _)| file).collect(),
        }
    })
}

/// Files and folders as they were at one time.
#[napi]
pub struct SeenFiles {
    seen: Arc<Vec<(String, u64)>>,
}

/// In place of a stamp for a file that had just changed: whoever read it may not have seen that.
const UNSEEN: u64 = 0;

/// A file as it is now, in a number that isn't `UNSEEN`.
fn seen_as(stamp: Option<Stamp>) -> u64 {
    stamp.map_or(1, |stamp| (closures::hash(&stamp.to_bytes()) as u64).max(2))
}

/// Resolves to `files` as they are on the disk. Anything that changed after `since`, in milliseconds
/// since 1970, counts as changed from then on.
#[napi(ts_return_type = "Promise<SeenFiles>")]
pub fn see_files<'env>(env: &'env Env, files: Vec<String>, since: f64) -> Result<Object<'env>> {
    in_background(env, move || {
        let stamps = closures::in_parallel(&files, |file| {
            let stamp = Stamp::of(Path::new(file));
            if stamp.is_none_or(|stamp| stamp.is_older_than(since_1970(since))) { seen_as(stamp) } else { UNSEEN }
        });
        SeenFiles { seen: Arc::new(files.into_iter().zip(stamps).collect()) }
    })
}

#[napi]
impl SeenFiles {
    /// `files` as an earlier process saw them, by its `stamps`.
    #[napi(constructor)]
    pub fn new(files: Vec<String>, stamps: Buffer) -> Result<Self> {
        if stamps.len() != files.len() * 8 {
            return Err(Error::from_reason("one stamp for each file"));
        }
        let stamps = stamps.chunks_exact(8).map(|stamp| u64::from_le_bytes(stamp.try_into().unwrap()));
        Ok(Self { seen: Arc::new(files.into_iter().zip(stamps).collect()) })
    }

    /// 8 bytes for each.
    #[napi(getter)]
    pub fn stamps(&self) -> Buffer {
        self.seen.iter().flat_map(|(_, stamp)| stamp.to_le_bytes()).collect::<Vec<_>>().into()
    }

    /// Resolves to those that are no longer as they were, or that are there now, or gone.
    #[napi(ts_return_type = "Promise<string[]>")]
    pub fn changed<'env>(&self, env: &'env Env) -> Result<Object<'env>> {
        let seen = self.seen.clone();
        in_background(env, move || {
            let is_same = closures::in_parallel(&seen, |(file, stamp)| *stamp == seen_as(Stamp::of(Path::new(file))));
            seen.iter().zip(is_same).filter(|(_, is_same)| !is_same).map(|((file, _), _)| file.clone()).collect::<Vec<_>>()
        })
    }
}

fn to_buffer(hashes: Vec<u128>) -> Buffer {
    hashes.into_iter().flat_map(u128::to_le_bytes).collect::<Vec<_>>().into()
}

/// A microsecond early. A number of milliseconds is rounded, and a file with that very stamp mustn't
/// count as older.
fn since_1970(milliseconds: f64) -> SystemTime {
    UNIX_EPOCH + Duration::from_secs_f64(milliseconds.max(0.0) / 1000.0).saturating_sub(Duration::from_micros(1))
}

/// A promise for what `work` returns on a thread of its own. Rejects when that panics.
fn in_background<'env, T: ToNapiValue + Send + 'static>(
    env: &'env Env,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<Object<'env>> {
    let (deferred, promise) = env.create_deferred()?;
    std::thread::spawn(move || match catch_unwind(AssertUnwindSafe(work)) {
        Ok(result) => deferred.resolve(move |_| Ok(result)),
        Err(_) => deferred.reject(Error::from_reason("reading the program panicked")),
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
        let State::Read(followed) = &*self.shared.state() else { return None };
        let found = followed.program.scan(&to_engine(file), &mut self.scan.lock().unwrap())?;
        let imports = found.into_iter();
        Some(imports.map(|(name, path)| ScannedImport { specifier: name.into(), importer: to_string(path) }).collect())
    }
}

/// Analyzes files on the engine's threads, so that `analyzer.getMetadataForFile` has an answer ready:
/// it's a call that blocks JavaScript until the file is analyzed. Resolves once they all are. An edit
/// made meanwhile is safe: the analyzer starts what it affects again.
#[napi(ts_return_type = "Promise<void>")]
pub fn analyze_files<'env>(env: &'env Env, analyzer: &Analyzer, files: Vec<String>) -> Result<Object<'env>> {
    analyze(env, analyzer, files)
}

fn analyze<'env>(env: &'env Env, analyzer: &Analyzer, files: Vec<String>) -> Result<Object<'env>> {
    let (deferred, promise) = env.create_deferred()?;
    let pool = get_global_pool();
    let mut requests = FuturesUnordered::new();
    for file in files {
        // The result is of no use here, and can be large.
        let request = analyzer.request_metadata_core(ModuleRef::Path(to_engine(file)), pool.clone());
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
        let mut state = self.shared.state();
        match &mut *state {
            State::Reading(earlier) => {
                earlier.extend(edits);
                false
            }
            // Called from JavaScript, where a panic would end the process. The analyzer keeps the entry
            // points it has.
            State::Read(followed) => catch_unwind(AssertUnwindSafe(|| followed.follow(edits))).unwrap_or_else(|_| {
                *state = State::Unknown;
                false
            }),
            State::Unknown => false,
        }
    }
}
