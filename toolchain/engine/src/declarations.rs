//! Tells a file whose declarations count for files that don't import it, without parsing it.

use memchr::memmem::find_iter;

/// Whether the text has `declare module '...'` or `export as namespace`. One in a comment counts too:
/// the file is then checked along for nothing.
pub fn is_for_others(text: &[u8]) -> bool {
    follows(text, "declare", &["module"], |rest| matches!(rest.first(), Some(b'\'' | b'"')))
        || follows(text, "export", &["as", "namespace"], |_| true)
}

/// Whether `first` is somewhere followed by each of `words`, and then by `next`.
fn follows(text: &[u8], first: &str, words: &[&str], next: impl Fn(&[u8]) -> bool) -> bool {
    find_iter(text, first).any(|at| {
        let mut rest = text[at + first.len()..].trim_ascii_start();
        for word in words {
            let Some(after) = rest.strip_prefix(word.as_bytes()).filter(|after| after.first().is_some_and(|byte| !byte.is_ascii_alphanumeric())) else {
                return false;
            };
            rest = after.trim_ascii_start();
        }
        next(rest)
    })
}
