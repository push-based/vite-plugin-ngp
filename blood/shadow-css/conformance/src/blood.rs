//! The Blood port, through its C interface (`../capi`).

extern "C" {
    fn shadow_css_shim(
        css: *const u8, css_len: usize, selector: *const u8, selector_len: usize, host: *const u8, host_len: usize,
        out: *mut u8, out_len: usize,
    ) -> u64;
    fn shadow_css_variables(css: *const u8, css_len: usize, out: *mut u8, out_len: usize) -> u64;
}

/// Calls `f` with room for its output, and again if that was too little.
fn call(room: usize, f: impl Fn(*mut u8, usize) -> u64) -> String {
    let mut out: Vec<u8> = Vec::with_capacity(room);
    loop {
        let result = f(out.as_mut_ptr(), out.capacity()) as usize;
        assert!(result > 0, "the Blood port trapped");
        let len = result - 1;
        if len <= out.capacity() {
            // SAFETY: Blood wrote `len` bytes.
            unsafe { out.set_len(len) };
            return super::text(out);
        }
        out.reserve(len);
    }
}

pub fn shim(css: &str, selector: &str, host: &str) -> String {
    call(css.len() * 2 + 256, |out, room| unsafe {
        shadow_css_shim(
            css.as_ptr(), css.len(), selector.as_ptr(), selector.len(), host.as_ptr(), host.len(), out, room,
        )
    })
}

pub fn variables(css: &str) -> String {
    call(css.len() * 2 + 256, |out, room| unsafe { shadow_css_variables(css.as_ptr(), css.len(), out, room) })
}
