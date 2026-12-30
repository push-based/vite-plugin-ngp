//! The API of Angular's `ng-shadow-css`, on top of the Rust twin (`--features twin`) or the Blood
//! port (`--features blood`).

pub use angular::{CssRule, CONTENT_ATTR, HOST_ATTR};

#[cfg(feature = "mimalloc")]
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn text(bytes: Vec<u8>) -> String {
    String::from_utf8(bytes).expect("the output is UTF-8")
}

/// What Angular's crate gives, to compare with.
pub fn shim_angular(css: &str, selector: &str, host: &str) -> String {
    angular::ShadowCss::new().shim_css_text(css, selector, host)
}

pub fn shim_twin(css: &str, selector: &str, host: &str) -> String {
    text(twin::ShadowCss::new().shim(css.as_bytes(), selector.as_bytes(), host.as_bytes()))
}

pub fn variables_angular(css: &str) -> String {
    angular::namespace_css_variables(css)
}

pub fn variables_twin(css: &str) -> String {
    text(twin::namespace_variables(css.as_bytes()))
}

#[cfg(feature = "blood")]
mod blood;
#[cfg(feature = "blood")]
pub use blood::{shim as shim_blood, variables as variables_blood};
#[cfg(feature = "blood")]
use {shim_blood as shim_chosen, variables_blood as variables_chosen};
#[cfg(not(feature = "blood"))]
use {shim_twin as shim_chosen, variables_twin as variables_chosen};

#[derive(Default)]
pub struct ShadowCss;

impl ShadowCss {
    pub fn new() -> Self {
        Self
    }

    pub fn shim_css_text(&mut self, css: &str, selector: &str, host: &str) -> String {
        shim_chosen(css, selector, host)
    }
}

pub fn compile_styles(styles: &[String], selector: &str, host: &str) -> Vec<String> {
    styles.iter().map(|css| shim_chosen(css, selector, host)).collect()
}

pub fn namespace_css_variables(css: &str) -> String {
    variables_chosen(css)
}

/// Always the twin's: a Rust closure can't be called from Blood. The port has these tests in Blood.
pub fn process_rules(input: &str, mut on_rule: impl FnMut(CssRule) -> CssRule) -> String {
    let str = |bytes: &[u8]| text(bytes.to_vec());
    text(twin::process_rules(input.as_bytes(), &mut |rule, selector, content| {
        let new = on_rule(CssRule::new(str(rule.selector), str(rule.content), rule.is_block));
        selector.extend_from_slice(new.selector.as_bytes());
        content.extend_from_slice(new.content.as_bytes());
    }))
}

pub fn repeat_groups(groups: &mut Vec<Vec<String>>, times: usize) {
    twin::repeat_groups(groups, times);
}
