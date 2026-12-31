//! Memory the engine has freed, given back to the system.

/// The allocator keeps what's freed for the next allocation. After a whole program's analysis that's
/// gigabytes, spread over the heaps of threads that won't ask again, while the build goes on in
/// Rolldown's own allocator. Slow with much to give back, and other threads may wait for it: not for
/// the JavaScript thread.
pub(crate) fn give_back() {
    // THROWAWAY: the race's other half.
    if std::env::var_os("NGP_KEEP_FREED").is_some() {
        return;
    }
    let start = std::time::Instant::now();
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        extern "C" {
            fn malloc_trim(pad: usize) -> std::ffi::c_int;
        }
        // SAFETY: glibc's own function, safe to call from any thread.
        unsafe { malloc_trim(0) };
    }
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn malloc_zone_pressure_relief(zone: *mut std::ffi::c_void, goal: usize) -> usize;
        }
        // SAFETY: a null zone means all of them, and a goal of 0 as much as there is.
        unsafe { malloc_zone_pressure_relief(std::ptr::null_mut(), 0) };
    }
    eprintln!("AB gave memory back in {} ms", start.elapsed().as_millis());
}
