//! Gives a closed compiler's memory back to the system. mimalloc keeps a heap for each thread, and
//! what another thread frees stays with the heap it came from until its own thread next allocates.
//! The compile and analyzer threads go idle when a build has compiled its last module, so without
//! this they'd hold the whole program's analysis, 3 GB for 27,000 files, while Rolldown bundles.

/// Has every thread that worked for a compiler release what it no longer uses. The last `collect` has
/// to come after theirs: mimalloc lets one thread at a time return pages to the system, and the
/// others leave theirs for a later one.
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

#[cfg(not(feature = "mimalloc"))]
pub fn collect() {}

/// Releases what this thread no longer uses, and what threads that have ended left.
#[cfg(feature = "mimalloc")]
pub fn collect() {
    // SAFETY: it only touches the calling thread's heap and the pages no thread owns.
    unsafe { libmimalloc_sys::mi_collect(true) }
}

/// Runs `collect` on each of a pool's `size` threads. A pool gives a job to any free thread, so each
/// thread waits, briefly, until all of them have one. A thread busy with another compiler's work
/// is left out: it collects what it holds as it allocates. Returns once the others have collected.
#[cfg(feature = "mimalloc")]
fn on_every_thread(size: usize, spawn: impl Fn(Box<dyn FnOnce() + Send>)) {
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::Duration;

    let gate = Arc::new((Mutex::new(0usize), Condvar::new()));
    let wait = move |gate: &(Mutex<usize>, Condvar), collected: usize| {
        let (arrived, all) = gate;
        let mut arrived = arrived.lock().unwrap();
        *arrived += collected;
        all.notify_all();
        let _ = all.wait_timeout_while(arrived, Duration::from_millis(100), |arrived| *arrived < size);
    };
    for _ in 0..size {
        let gate = gate.clone();
        spawn(Box::new(move || {
            collect();
            wait(&gate, 1);
        }));
    }
    wait(&gate, 0);
}

/// Options the bindings don't name, by their place in mimalloc's `mi_option_e`.
#[cfg(feature = "mimalloc")]
mod options {
    use libmimalloc_sys::{mi_option_set, mi_option_t};

    const DESTROY_ON_EXIT: mi_option_t = 22;
    const PAGE_COMMIT_ON_DEMAND: mi_option_t = 40;

    /// Leaves the allocator working while the process exits. It otherwise takes itself down from an
    /// exit handler, and a compile or the program walk that's still running then fails to allocate
    /// and writes that to the terminal. Above 1, nothing is done on exit.
    #[napi_derive::module_init]
    fn keep_until_the_end() {
        // SAFETY: it sets a number.
        unsafe { mi_option_set(DESTROY_ON_EXIT, 2) }
    }

    /// Claims a page as it fills up. Memory that was given back still counts as the process's on
    /// macOS once a page there is claimed again, all 64 or 512 KB of it, however little is used. What
    /// the program walk frees is soon claimed again: 100 MB on the 26,000-module demo.
    pub fn claim_little() {
        if cfg!(target_os = "macos") {
            // SAFETY: it sets a number that's read for each new page.
            unsafe { mi_option_set(PAGE_COMMIT_ON_DEMAND, 1) }
        }
    }
}

#[cfg(feature = "mimalloc")]
pub use options::claim_little;

/// The system's allocator does this itself.
#[cfg(not(feature = "mimalloc"))]
pub fn claim_little() {}
