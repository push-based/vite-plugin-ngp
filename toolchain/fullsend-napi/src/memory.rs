//! Gives a closed compiler's memory back to the system. mimalloc keeps a heap for each thread, and
//! what another thread frees stays with the heap it came from until its own thread next allocates.
//! The compile and analyzer threads go idle when a build has compiled its last module, so without
//! this they'd hold the whole program's analysis, 3 GB for 27,000 files, while Rolldown bundles.

/// Has every thread that worked for a compiler release what it no longer uses.
#[cfg(feature = "mimalloc")]
pub fn give_back() {
    use crate::pool;
    use ng_analyze::compiler::analyzer::get_global_pool;

    let analyzer = std::thread::available_parallelism().map_or(1, |n| n.get());
    on_every_thread(analyzer, |job| get_global_pool().spawn_ok(async move { job() }));
    if pool::started() {
        on_every_thread(pool::size(), pool::spawn);
    }
    collect();
}

/// The system's allocator does this itself.
#[cfg(not(feature = "mimalloc"))]
pub fn give_back() {}

#[cfg(feature = "mimalloc")]
fn collect() {
    // SAFETY: it only touches the calling thread's heap and the pages no thread owns.
    unsafe { libmimalloc_sys::mi_collect(true) }
}

/// Runs `collect` on each of a pool's `size` threads. A pool gives a job to any free thread, so each
/// thread waits, briefly, until all of them have one. A thread busy with another compiler's work
/// is left out: it collects what it holds as it allocates.
#[cfg(feature = "mimalloc")]
fn on_every_thread(size: usize, spawn: impl Fn(Box<dyn FnOnce() + Send>)) {
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::Duration;

    let gate = Arc::new((Mutex::new(0usize), Condvar::new()));
    for _ in 0..size {
        let gate = gate.clone();
        spawn(Box::new(move || {
            collect();
            let (arrived, all) = &*gate;
            let mut arrived = arrived.lock().unwrap();
            *arrived += 1;
            all.notify_all();
            let _ = all.wait_timeout_while(arrived, Duration::from_millis(100), |arrived| *arrived < size);
        }));
    }
}
