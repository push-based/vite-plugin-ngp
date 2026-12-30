//! Threads for compiles. full-send's own CLI (`ngrsc`) compiles its chunks on as many threads as
//! there are cores over one shared `Project`; this does the same for files, as Vite asks for them.
//! They're not the analyzer's pool: a compile blocks its thread while it waits for an analysis
//! that pool runs.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use ng_analyze::compiler::analyzer::get_global_pool;

type Job = Box<dyn FnOnce() + Send>;

static JOBS: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();

/// How many threads there are: `NGP_FULLSEND_THREADS`, else one per core.
pub fn size() -> usize {
    std::env::var("NGP_FULLSEND_THREADS")
        .ok()
        .and_then(|n| n.parse().ok())
        .filter(|n| *n > 0)
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get()))
}

/// Whether a compile has started the threads.
pub fn started() -> bool {
    JOBS.get().is_some()
}

pub fn spawn(job: impl FnOnce() + Send + 'static) {
    let jobs = JOBS.get_or_init(|| {
        let (sender, receiver) = channel::<Job>();
        let receiver = Arc::new(Mutex::new(receiver));
        for index in 0..size() {
            let receiver = receiver.clone();
            std::thread::Builder::new()
                .name(format!("ng-fullsend-{index}"))
                // A template nests as deep as its author likes, and the main thread had 8 MB.
                .stack_size(8 << 20)
                .spawn(move || loop {
                    let job = receiver.lock().unwrap().recv();
                    match job {
                        Ok(job) => job(),
                        Err(_) => return,
                    }
                })
                .expect("cannot start a compile thread");
        }
        Mutex::new(sender)
    });
    jobs.lock().unwrap().send(Box::new(job)).expect("the compile threads are gone");
}

/// How many threads analyze a whole program. The analyzer's pool has one per core, and all of them
/// go through one table of file names, under one lock. On 16 cores and 23,000 files, six threads
/// take 1.9 s and 11 s of processor time, and sixteen take 2.5 s and 32 s.
const ANALYZER_THREADS: usize = 6;

/// Keeps the analyzer's other threads waiting until it's dropped. Its pool can't be made smaller.
pub struct FewAnalyzerThreads(Option<Arc<Gate>>);

#[derive(Default)]
struct Gate {
    open: Mutex<bool>,
    opened: Condvar,
}

/// One set at a time: two could be all the threads there are, and neither analysis would end.
static WAITING: AtomicBool = AtomicBool::new(false);

pub fn use_few_analyzer_threads() -> FewAnalyzerThreads {
    if WAITING.swap(true, Ordering::AcqRel) {
        return FewAnalyzerThreads(None);
    }
    let gate = Arc::new(Gate::default());
    let size = std::thread::available_parallelism().map_or(1, |n| n.get());
    for _ in ANALYZER_THREADS..size {
        let gate = gate.clone();
        get_global_pool().spawn_ok(async move {
            drop(gate.opened.wait_while(gate.open.lock().unwrap(), |open| !*open));
        });
    }
    FewAnalyzerThreads(Some(gate))
}

impl Drop for FewAnalyzerThreads {
    fn drop(&mut self) {
        if let Some(gate) = &self.0 {
            *gate.open.lock().unwrap() = true;
            gate.opened.notify_all();
            WAITING.store(false, Ordering::Release);
        }
    }
}
