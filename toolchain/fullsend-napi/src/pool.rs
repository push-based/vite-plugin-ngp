//! Threads for compiles. full-send's own CLI (`ngrsc`) compiles its chunks on as many threads as
//! there are cores over one shared `Project`; this does the same for files, as Vite asks for them.
//! They're not the analyzer's pool: a compile blocks its thread while it waits for an analysis
//! that pool runs.

use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};

type Job = Box<dyn FnOnce() + Send>;

static JOBS: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();

/// `NGP_FULLSEND_THREADS`, else one per core.
fn size() -> usize {
    std::env::var("NGP_FULLSEND_THREADS")
        .ok()
        .and_then(|n| n.parse().ok())
        .filter(|n| *n > 0)
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get()))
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
