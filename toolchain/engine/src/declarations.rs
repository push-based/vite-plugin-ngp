//! Tells a file whose declarations count for files that don't import it, without parsing it.

use memchr::memmem::{find, find_iter};

/// Whether the text has `declare module '...'` or `export as namespace`. One in a comment counts too:
/// the file is then checked along for nothing.
pub fn is_for_others(text: &[u8]) -> bool {
    follows(text, "declare", &["module"], |rest| matches!(rest.first(), Some(b'\'' | b'"')))
        || follows(text, "export", &["as", "namespace"], |_| true)
}

/// Whether `first` is somewhere followed by each of `words`, and then by `next`.
fn follows(text: &[u8], first: &str, words: &[&str], next: impl Fn(&[u8]) -> bool) -> bool {
    find_iter(text, first).any(|at| {
        let mut rest = after_space(&text[at + first.len()..]);
        for word in words {
            let Some(after) = rest.strip_prefix(word.as_bytes()).filter(|after| after.first().is_some_and(|byte| !byte.is_ascii_alphanumeric())) else {
                return false;
            };
            rest = after_space(after);
        }
        next(rest)
    })
}

/// What's left after the spaces and comments that `text` starts with.
fn after_space(text: &[u8]) -> &[u8] {
    let rest = text.trim_ascii_start();
    let end = match rest.get(..2) {
        Some(b"/*") => find(&rest[2..], b"*/").map(|at| at + 4),
        Some(b"//") => find(rest, b"\n"),
        _ => return rest,
    };
    end.map_or(&[], |end| after_space(&rest[end..]))
}
