//! How many threads analyze.

use ng_analyze::compiler::analyzer::get_global_pool;

/// ng-analyze starts one for each core and has no option for it. Every step of an analysis looks up
/// files in one table behind one lock, and from about this many threads on they mostly wait for it,
/// with the processor busy.
const MOST: usize = 4;

/// Gives the threads beyond `MOST` something to wait for that never comes. Before anything else asks
/// the pool, whose threads take what's spawned in turn.
#[napi_derive::module_init]
fn hold_back() {
    let all = std::thread::available_parallelism().map_or(0, |n| n.get());
    for _ in MOST..all {
        get_global_pool().spawn_ok(async {
            loop {
                std::thread::park();
            }
        });
    }
}
