//! The control for the Blood port: the same hand-written algorithm as `../src/*.blood`, function for
//! function, in Rust. Angular's crate runs about 35 backtracking regexes, and this runs none, so
//! timing the port against Angular's crate alone would credit Blood with what the rewrite did.
//!
//! Every scanner names the regex of Angular's `ng-shadow-css` it stands for. White space and case
//! folding are JavaScript's, as in the TypeScript original: Rust's regexes also count U+0085 as
//! white space, don't count U+FEFF, and fold U+017F to `s`.
#![forbid(unsafe_code)]

use std::collections::HashSet;

const HOST: &[u8] = b"-shadowcsshost";
const HOST_CONTEXT: &[u8] = b"-shadowcsscontext";
const HOST_NO_COMBINATOR: &[u8] = b"-shadowcsshost-no-combinator";
const COMMENT: &[u8] = b"%COMMENT%";
const BLOCK_OPEN: &[u8] = b"{%BLOCK%";
const IN_STRING: [(u8, &[u8]); 5] = [
    (b',', b"%COMMA_IN_PLACEHOLDER%"),
    (b';', b"%SEMI_IN_PLACEHOLDER%"),
    (b':', b"%COLON_IN_PLACEHOLDER%"),
    (b'{', b"%LBRACE_IN_PLACEHOLDER%"),
    (b'}', b"%RBRACE_IN_PLACEHOLDER%"),
];
const ANIMATION_KEYWORDS: [&[u8]; 27] = [
    b"inherit", b"initial", b"revert", b"unset", b"alternate", b"alternate-reverse", b"normal",
    b"reverse", b"backwards", b"both", b"forwards", b"none", b"paused", b"running", b"ease",
    b"ease-in", b"ease-in-out", b"ease-out", b"linear", b"step-start", b"step-end", b"end",
    b"jump-both", b"jump-end", b"jump-none", b"jump-start", b"start",
];
const SCOPED_AT_RULES: [&[u8]; 7] = [
    b"@media", b"@supports", b"@document", b"@layer", b"@container", b"@scope", b"@starting-style",
];

// Text.

/// The length of the white space character at `at`, or 0: JavaScript's `\s`.
#[inline]
fn space_len(s: &[u8], at: usize) -> usize {
    match s.get(at) {
        Some(b' ' | 9..=13) => 1,
        Some(0xC2) if s.get(at + 1) == Some(&0xA0) => 2,
        Some(0xE1..=0xEF) => wide_space_len(s, at),
        _ => 0,
    }
}

#[cold]
fn wide_space_len(s: &[u8], at: usize) -> usize {
    let Some(&[a, b, c]) = s.get(at..at + 3) else { return 0 };
    let is_space = match (a, b) {
        (0xE1, 0x9A) => c == 0x80,
        (0xE2, 0x80) => c <= 0x8A || c == 0xA8 || c == 0xA9 || c == 0xAF,
        (0xE2, 0x81) => c == 0x9F,
        (0xE3, 0x80) => c == 0x80,
        (0xEF, 0xBB) => c == 0xBF,
        _ => false,
    };
    if is_space { 3 } else { 0 }
}

fn skip_spaces(s: &[u8], mut at: usize) -> usize {
    loop {
        let len = space_len(s, at);
        if len == 0 {
            return at;
        }
        at += len;
    }
}

/// Where the white space that ends at `end` starts, not before `from`.
fn spaces_start(s: &[u8], from: usize, end: usize) -> usize {
    let mut at = end;
    while at > from {
        let len = space_len_before(s, from, at);
        if len == 0 {
            break;
        }
        at -= len;
    }
    at
}

/// The length of the white space character that ends at `end`, or 0.
fn space_len_before(s: &[u8], from: usize, end: usize) -> usize {
    if space_len(s, end - 1) == 1 {
        return 1;
    }
    if s[end - 1] < 0x80 {
        return 0;
    }
    (2..=3).find(|&len| end >= from + len && space_len(s, end - len) == len).unwrap_or(0)
}

/// Whether a line ends at `at`: what JavaScript's `.` doesn't match.
fn is_line_end(s: &[u8], at: usize) -> bool {
    match s[at] {
        b'\n' | b'\r' => true,
        0xE2 => s.get(at + 1) == Some(&0x80) && matches!(s.get(at + 2), Some(0xA8 | 0xA9)),
        _ => false,
    }
}

fn has_line_end(s: &[u8], from: usize, to: usize) -> bool {
    (from..to).any(|at| is_line_end(s, at))
}

fn char_len(first: u8) -> usize {
    match first {
        0..=0xBF => 1,
        0xC0..=0xDF => 2,
        0xE0..=0xEF => 3,
        _ => 4,
    }
}

fn find_byte(s: &[u8], from: usize, byte: u8) -> Option<usize> {
    memchr::memchr(byte, &s[from..]).map(|at| from + at)
}

/// `find` for a constant, with a searcher that is built once.
macro_rules! find {
    ($s:expr, $from:expr, $needle:expr) => {{
        static FINDER: std::sync::LazyLock<memchr::memmem::Finder<'static>> =
            std::sync::LazyLock::new(|| memchr::memmem::Finder::new($needle));
        let from = $from;
        FINDER.find(&$s[from..]).map(|at| from + at)
    }};
}

fn find(s: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    memchr::memmem::find(&s[from..], needle).map(|at| from + at)
}

/// Whether the lowercase `word` is at `at`, in any case.
fn has_word(s: &[u8], at: usize, word: &[u8]) -> bool {
    s.len() >= at + word.len() && s[at..at + word.len()].eq_ignore_ascii_case(word)
}

/// `find` for a lowercase word that starts with a sign, in any case.
fn find_word(s: &[u8], from: usize, word: &[u8]) -> Option<usize> {
    let mut at = from;
    while let Some(found) = find_byte(s, at, word[0]) {
        if has_word(s, found, word) {
            return Some(found);
        }
        at = found + 1;
    }
    None
}

fn trim(s: &[u8]) -> &[u8] {
    let start = skip_spaces(s, 0);
    &s[start..spaces_start(s, start, s.len())]
}

fn push_number(out: &mut Vec<u8>, n: usize) {
    out.extend_from_slice(n.to_string().as_bytes());
}

/// Whether a `)` that closes what `from` is inside of comes next, past at most three levels of
/// balanced parentheses: the lookahead of `SELECTOR_SPLIT_RE` and `SELECTOR_COMBINATOR_SEP_RE`.
fn is_inside_parens(s: &[u8], from: usize) -> bool {
    let mut depth = 0;
    for &b in &s[from..] {
        if b == b'(' {
            depth += 1;
            if depth > 3 {
                return false;
            }
        } else if b == b')' {
            if depth == 0 {
                return true;
            }
            depth -= 1;
        }
    }
    false
}

/// `PAREN_SUFFIX`: where the `(` at `at` closes, with at most two levels inside.
fn paren_end(s: &[u8], at: usize) -> Option<usize> {
    if s.get(at) != Some(&b'(') {
        return None;
    }
    let mut depth = 0;
    for (i, &b) in s.iter().enumerate().skip(at + 1) {
        if b == b'(' {
            depth += 1;
            if depth > 2 {
                return None;
            }
        } else if b == b')' {
            if depth == 0 {
                return Some(i);
            }
            depth -= 1;
        }
    }
    None
}

// Rules.

pub struct Rule<'a> {
    pub selector: &'a [u8],
    pub content: &'a [u8],
    pub is_block: bool,
}

/// Calls `on_rule` for each rule of `input`, which writes the new selector to its first buffer and
/// the new content to its second.
pub fn process_rules(input: &[u8], on_rule: &mut dyn FnMut(Rule, &mut Vec<u8>, &mut Vec<u8>)) -> Vec<u8> {
    let quoted = escape_strings(input);
    let source = quoted.as_deref().unwrap_or(input);
    let (text, blocks) = escape_blocks(source);
    let mut out = Vec::with_capacity(input.len() + input.len() / 2);
    let mut selector = Vec::new();
    let mut content = Vec::new();
    let mut next_block = 0;
    let mut start = 0;
    while start < text.len() {
        // RULE_RE: the run up to a `;`, `{`, `}` or the end holds one rule, or none.
        let end = memchr::memchr3(b';', b'{', b'}', &text[start..]).map_or(text.len(), |at| start + at);
        let is_block = text[end..].starts_with(BLOCK_OPEN);
        let is_rule = end > start && (end == text.len() || text[end] == b';' || is_block);
        if !is_rule {
            let to = (end + 1).min(text.len());
            out.extend_from_slice(&text[start..to]);
            start = to;
            continue;
        }
        let (from, to) = selector_range(&text, start, end);
        let block: &[u8] = if is_block {
            let range = blocks.get(next_block).copied().unwrap_or((0, 0));
            next_block += 1;
            &source[range.0..range.1]
        } else {
            b""
        };
        selector.clear();
        content.clear();
        on_rule(Rule { selector: &text[from..to], content: block, is_block }, &mut selector, &mut content);
        out.extend_from_slice(&text[start..from]);
        out.extend_from_slice(&selector);
        out.extend_from_slice(&text[to..end]);
        if is_block {
            out.push(b'{');
            out.extend_from_slice(&content);
            let mut after = end + BLOCK_OPEN.len();
            if text.get(after) == Some(&b'}') {
                after += 1;
            }
            after = skip_spaces(&text, after);
            if text.get(after) == Some(&b';') {
                after += 1;
            }
            out.extend_from_slice(&text[end + BLOCK_OPEN.len()..after]);
            start = after;
        } else {
            out.extend_from_slice(&content);
            if end < text.len() {
                out.push(b';');
            }
            start = end + 1;
        }
    }
    unescape_strings(out)
}

/// Whether `process_rules` gives `css` back if no rule changes. Mostly it does, and then there's no
/// need to run it, but it loses what is in a block without a selector, as in `{{ a: b }}`.
fn is_kept_as_is(css: &[u8]) -> bool {
    let mut at = 0;
    while let Some(open) = find_byte(css, at, b'{') {
        let before = spaces_start(css, at, open);
        if before == 0 || matches!(css[before - 1], b';' | b'{' | b'}') {
            return false;
        }
        at = open + 1;
    }
    find!(css, 0, b"%BLOCK%").is_none() && find!(css, 0, b"_IN_PLACEHOLDER%").is_none()
}

/// The selector in the run `start..end` of `RULE_RE`: without the white space around it and the
/// comments before it. A run of nothing else gives its last character, or its last comment.
fn selector_range(text: &[u8], start: usize, end: usize) -> (usize, usize) {
    let mut from = skip_spaces(text, start);
    while text[from..end].starts_with(COMMENT) {
        from = skip_spaces(text, from + COMMENT.len());
    }
    if from < end {
        return (from, spaces_start(text, from, end));
    }
    let len = space_len_before(text, start, end);
    (end - if len > 0 { len } else { COMMENT.len() }, end)
}

/// Puts words for the signs inside strings that would end a rule. None if there are no strings.
fn escape_strings(input: &[u8]) -> Option<Vec<u8>> {
    if !input.iter().any(|b| matches!(b, b'"' | b'\'')) {
        return None;
    }
    let mut out = Vec::with_capacity(input.len() + 64);
    let mut quote = 0;
    let mut at = 0;
    while at < input.len() {
        let b = input[at];
        if b == b'\\' {
            let to = (at + 1 + input.get(at + 1).map_or(0, |&c| char_len(c))).min(input.len());
            out.extend_from_slice(&input[at..to]);
            at = to;
            continue;
        }
        at += 1;
        if quote != 0 {
            if b == quote {
                quote = 0;
            } else if let Some((_, word)) = IN_STRING.iter().find(|(sign, _)| *sign == b) {
                out.extend_from_slice(word);
                continue;
            }
        } else if b == b'"' || b == b'\'' {
            quote = b;
        }
        out.push(b);
    }
    Some(out)
}

fn unescape_strings(text: Vec<u8>) -> Vec<u8> {
    if find!(&text, 0, b"_IN_PLACEHOLDER%").is_none() {
        return text;
    }
    let mut text = text;
    for (sign, word) in IN_STRING {
        text = replace(&text, word, &[sign]);
    }
    text
}

fn replace(s: &[u8], word: &[u8], with: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    let mut at = 0;
    while let Some(found) = find(s, at, word) {
        out.extend_from_slice(&s[at..found]);
        out.extend_from_slice(with);
        at = found + word.len();
    }
    out.extend_from_slice(&s[at..]);
    out
}

/// Puts `%BLOCK%` for what is between each outer `{` and `}`, and gives where each of those was.
fn escape_blocks(input: &[u8]) -> (Vec<u8>, Vec<(usize, usize)>) {
    let mut out = Vec::with_capacity(input.len());
    let mut blocks = Vec::new();
    let mut depth = 0;
    let mut outside = 0;
    let mut inside = 0;
    let mut at = 0;
    while at < input.len() {
        let b = input[at];
        if b == b'\\' {
            at += 1;
        } else if b == b'}' && depth > 0 {
            depth -= 1;
            if depth == 0 {
                blocks.push((inside, at));
                out.extend_from_slice(&BLOCK_OPEN[1..]);
                outside = at;
            }
        } else if b == b'{' {
            depth += 1;
            if depth == 1 {
                inside = at + 1;
                out.extend_from_slice(&input[outside..inside]);
            }
        }
        at += 1;
    }
    if depth > 0 {
        blocks.push((inside, input.len()));
        out.extend_from_slice(&BLOCK_OPEN[1..]);
    } else {
        out.extend_from_slice(&input[outside..]);
    }
    (out, blocks)
}

// Hosts.

/// `COLON_HOST_CONTEXT_RE`, then `COLON_HOST_RE`.
fn insert_host_markers(css: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(css.len() + 64);
    let mut done = 0;
    let mut at = 0;
    while let Some(found) = find_word(css, at, b":host") {
        at = found + 5;
        let has_context = has_word(css, at, b"-context");
        let marker = if !has_context {
            HOST
        } else {
            let after = at + 8;
            if css.get(after) != Some(&b'(') {
                continue;
            }
            let first = skip_spaces(css, after + 1);
            if first >= css.len() || css[first] == b')' {
                continue;
            }
            at = after;
            HOST_CONTEXT
        };
        out.extend_from_slice(&css[done..found]);
        out.extend_from_slice(marker);
        done = at;
    }
    out.extend_from_slice(&css[done..]);
    out
}

/// `CSS_COLON_HOST_RE`.
fn convert_host(css: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(css.len() + 64);
    let mut at = 0;
    while let Some(found) = find_word(css, at, HOST) {
        out.extend_from_slice(&css[at..found]);
        let after = found + HOST.len();
        let inside = paren_end(css, after).map(|end| (after + 1, end));
        let others = inside.map_or(after, |(_, end)| end + 1);
        at = others;
        while at < css.len() && css[at] != b',' && css[at] != b'{' {
            at += 1;
        }
        let inner = inside.map_or(&b""[..], |(from, to)| &css[from..to]);
        if split_top_level(inner, true).len() > 1 {
            out.extend_from_slice(b":host(");
            out.extend_from_slice(inner);
            out.push(b')');
        } else {
            out.extend_from_slice(HOST_NO_COMBINATOR);
            let inner = trim(inner);
            match find!(inner, 0, HOST) {
                Some(host) => {
                    out.extend_from_slice(&inner[..host]);
                    out.extend_from_slice(&inner[host + HOST.len()..]);
                }
                None => out.extend_from_slice(inner),
            }
        }
        out.extend_from_slice(&css[others..at]);
    }
    out.extend_from_slice(&css[at..]);
    out
}

/// The parts between commas outside parentheses. With `stops`, only up to a `)` too many.
fn split_top_level(text: &[u8], stops: bool) -> Vec<&[u8]> {
    let mut parts = Vec::new();
    let mut depth = 0;
    let mut start = 0;
    for (at, &b) in text.iter().enumerate() {
        if b == b'(' {
            depth += 1;
        } else if b == b')' {
            depth -= 1;
            if depth < 0 && stops {
                parts.push(&text[start..at]);
                return parts;
            }
        } else if b == b',' && depth == 0 {
            parts.push(&text[start..at]);
            start = at + 1;
        }
    }
    parts.push(&text[start..]);
    parts
}

/// `CSS_COLON_HOST_CONTEXT_RE_GLOBAL`, on each part between top-level commas.
fn convert_host_context(css: Vec<u8>) -> Vec<u8> {
    if find_word(&css, 0, HOST_CONTEXT).is_none() {
        return css;
    }
    let mut out = Vec::with_capacity(css.len() + 256);
    for (i, part) in split_top_level(&css, false).into_iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        convert_host_context_part(part, &mut out);
    }
    out
}

fn convert_host_context_part(css: &[u8], out: &mut Vec<u8>) {
    let mut done = 0;
    let mut at = 0;
    while let Some(found) = find_word(css, at, HOST_CONTEXT) {
        let after = found + HOST_CONTEXT.len();
        let Some(close) = paren_end(css, after) else {
            at = found + 1;
            continue;
        };
        let start = [&b":where("[..], b":is("]
            .iter()
            .find(|p| found >= done + p.len() && has_word(css, found - p.len(), p))
            .map_or(found, |p| found - p.len());
        let end = find_byte(css, close + 1, b'{').unwrap_or(css.len());
        out.extend_from_slice(&css[done..start]);
        push_host_contexts(&css[start..end], &css[start..found], out);
        done = end;
        at = end;
    }
    out.extend_from_slice(&css[done..]);
}

fn push_host_contexts(matched: &[u8], prefix: &[u8], out: &mut Vec<u8>) {
    let mut rest = matched;
    let mut groups: Vec<Vec<&[u8]>> = vec![vec![]];
    while let Some(found) = find!(rest, 0, HOST_CONTEXT) {
        let after = &rest[found + HOST_CONTEXT.len()..];
        if after.first() != Some(&b'(') {
            rest = after;
            continue;
        }
        let mut added: Vec<&[u8]> = Vec::new();
        let mut end = 0;
        for selector in split_top_level(&after[1..], true) {
            end += selector.len() + 1;
            let selector = trim(selector);
            if !selector.is_empty() {
                added.push(selector);
            }
        }
        let count = groups.len();
        repeat_groups(&mut groups, added.len());
        for (i, selector) in added.iter().enumerate() {
            for group in &mut groups[i * count..(i + 1) * count] {
                group.push(selector);
            }
        }
        rest = after.get(end + 1..).unwrap_or(b"");
    }
    for (i, group) in groups.iter().enumerate() {
        if i > 0 {
            out.extend_from_slice(b", ");
        }
        push_combined_contexts(group, rest, prefix, out);
    }
}

/// `repeatGroups`: `groups` becomes `times` copies of itself, one after the other.
pub fn repeat_groups<T: Clone>(groups: &mut Vec<Vec<T>>, times: usize) {
    let count = groups.len();
    for _ in 1..times {
        for i in 0..count {
            groups.push(groups[i].clone());
        }
    }
}

/// `combineHostContextSelectors`.
fn push_combined_contexts(contexts: &[&[u8]], others: &[u8], prefix: &[u8], out: &mut Vec<u8>) {
    let Some((last, before)) = contexts.split_last() else {
        out.extend_from_slice(HOST_NO_COMBINATOR);
        out.extend_from_slice(others);
        return;
    };
    let mut combined: Vec<Vec<u8>> = vec![last.to_vec()];
    for context in before.iter().rev() {
        let on_same: Vec<_> = combined.iter().map(|c| [context, c.as_slice()].concat()).collect();
        let ancestors: Vec<_> = combined.iter().map(|c| [context, &b" "[..], c].concat()).collect();
        let descendants: Vec<_> = combined.iter().map(|c| [c, &b" "[..], context].concat()).collect();
        combined = on_same;
        combined.extend(ancestors);
        combined.extend(descendants);
    }
    let has_host = find_word(others, 0, HOST).is_some();
    for (i, selector) in combined.iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        out.extend_from_slice(prefix);
        out.extend_from_slice(selector);
        if !has_host {
            out.extend_from_slice(HOST_NO_COMBINATOR);
            out.extend_from_slice(others);
            out.extend_from_slice(b", ");
            out.extend_from_slice(prefix);
            out.extend_from_slice(selector);
            out.push(b' ');
            out.extend_from_slice(HOST_NO_COMBINATOR);
        }
        out.extend_from_slice(others);
    }
}

// Keyframes.

/// Puts the scope before the names of the keyframes that `css` declares, and where its animations
/// use them.
fn scope_keyframes(css: Vec<u8>, scope: &[u8]) -> Vec<u8> {
    if find!(&css, 0, b"keyframes").is_none() && is_kept_as_is(&css) {
        return css;
    }
    let mut names: HashSet<Vec<u8>> = HashSet::new();
    let css = process_rules(&css, &mut |rule, selector, content| {
        push_keyframes_selector(rule.selector, scope, &mut names, selector);
        content.extend_from_slice(rule.content);
    });
    if names.is_empty() && is_kept_as_is(&css) {
        return css;
    }
    process_rules(&css, &mut |rule, selector, content| {
        selector.extend_from_slice(rule.selector);
        let mut scoped = Vec::with_capacity(rule.content.len() + 32);
        push_animations(rule.content, b"animation", scope, &names, &mut scoped);
        push_animations(&scoped, b"animation-name", scope, &names, content);
    })
}

/// `KEYFRAMES_DECLARATION_RE`.
fn push_keyframes_selector(selector: &[u8], scope: &[u8], names: &mut HashSet<Vec<u8>>, out: &mut Vec<u8>) {
    let Some((quote, end)) = keyframes_name(selector) else {
        out.extend_from_slice(selector);
        return;
    };
    let is_quoted = matches!(selector[quote], b'"' | b'\'') && end < selector.len() && selector[end] == selector[quote];
    let start = quote + usize::from(is_quoted);
    names.insert(unescape_quotes(&selector[start..end], is_quoted));
    out.extend_from_slice(&selector[..start]);
    out.extend_from_slice(scope);
    out.push(b'_');
    out.extend_from_slice(&selector[start..]);
}

/// Where the name of a `@keyframes` rule starts, with its quote, and where it ends, without.
fn keyframes_name(s: &[u8]) -> Option<(usize, usize)> {
    let at = if s.starts_with(b"@-webkit-") { 9 } else { 1 };
    if s.first() != Some(&b'@') || !s[at..].starts_with(b"keyframes") {
        return None;
    }
    let start = skip_spaces(s, at + 9);
    if start == at + 9 || start == s.len() {
        return None;
    }
    let trimmed = spaces_start(s, start, s.len());
    if matches!(s[start], b'"' | b'\'')
        && trimmed >= start + 3
        && s[trimmed - 1] == s[start]
        && !has_line_end(s, start, trimmed)
    {
        return Some((start, trimmed - 1));
    }
    let line = (start..s.len()).find(|&i| is_line_end(s, i)).unwrap_or(s.len());
    (line > start && line >= trimmed).then_some((start, line))
}

/// `UNESCAPE_QUOTES_RE`: drops the backslash that escapes each quote.
fn unescape_quotes(name: &[u8], is_quoted: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(name.len());
    let mut slashes = 0;
    for &b in name {
        if is_quoted && matches!(b, b'"' | b'\'') && slashes % 2 == 1 {
            out.pop();
        }
        slashes = if b == b'\\' { slashes + 1 } else { 0 };
        out.push(b);
    }
    out
}

/// `ANIMATION_RULE_RE` and `ANIMATION_NAME_RULE_RE`: scopes the values of each `property`.
fn push_animations(css: &[u8], property: &[u8], scope: &[u8], names: &HashSet<Vec<u8>>, out: &mut Vec<u8>) {
    let mut done = 0;
    let mut at = 0;
    while let Some(found) = find(css, at, property) {
        at = found + 1;
        let mut start = found;
        if start >= done + 8 && css[start - 8..start] == *b"-webkit-" {
            start -= 8;
        }
        let is_start = start == 0 || (start > done && is_before_property(css, done, start));
        let colon = skip_spaces(css, found + property.len());
        if !is_start || css.get(colon) != Some(&b':') {
            continue;
        }
        let from = skip_spaces(css, colon + 1);
        let mut to = from;
        while to < css.len() && css[to] != b';' && css[to] != b'}' {
            to += 1;
        }
        if to == from {
            continue;
        }
        out.extend_from_slice(&css[done..from]);
        if property == b"animation" {
            push_animation(&css[from..to], scope, names, out);
        } else {
            for (i, name) in css[from..to].split(|&b| b == b',').enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                push_animation_name(name, scope, names, out);
            }
        }
        done = to;
        at = to;
    }
    out.extend_from_slice(&css[done..]);
}

fn is_before_property(css: &[u8], from: usize, at: usize) -> bool {
    matches!(css[at - 1], b';' | b'{') || space_len_before(css, from, at) > 0
}

/// `ANIMATION_DECLARATION_KEYFRAMES_RE`.
fn push_animation(value: &[u8], scope: &[u8], names: &HashSet<Vec<u8>>, out: &mut Vec<u8>) {
    let mut done = 0;
    let mut at = 0;
    while at < value.len() {
        let mut found = if at == 0 { animation_word_end(value, 0).map(|end| (0, end)) } else { None };
        let spaces = skip_spaces(value, at);
        if found.is_none() {
            let start = if spaces > at {
                spaces
            } else if value[at] == b',' {
                at + 1
            } else {
                at += 1;
                continue;
            };
            found = animation_word_end(value, start).map(|end| (start, end));
        }
        let Some((start, end)) = found else {
            at = if spaces > at { spaces } else { at + 1 };
            continue;
        };
        out.extend_from_slice(&value[done..start]);
        let word = &value[start..end];
        if ANIMATION_KEYWORDS.contains(&word) {
            out.extend_from_slice(word);
        } else {
            push_animation_name(word, scope, names, out);
        }
        done = end;
        at = end;
    }
    out.extend_from_slice(&value[done..]);
}

/// Where the string or word at `at` ends, if a comma, white space or the end is next.
fn animation_word_end(value: &[u8], at: usize) -> Option<usize> {
    let is_last = |end: usize| end == value.len() || value[end] == b',' || space_len(value, end) > 0;
    let first = *value.get(at)?;
    if first == b'"' || first == b'\'' {
        return string_end(value, at, is_last);
    }
    let mut end = at + usize::from(first == b'-');
    if !value.get(end)?.is_ascii_alphabetic() {
        return None;
    }
    while end < value.len() && (value[end].is_ascii_alphanumeric() || matches!(value[end], b'_' | b'-')) {
        end += 1;
    }
    is_last(end).then_some(end)
}

/// The end of the string at `at`. As the regex does when the longest reading fails, it goes back to
/// read a backslash as a character of its own, so `"a\"` can be a whole string.
fn string_end(value: &[u8], at: usize, is_last: impl Fn(usize) -> bool) -> Option<usize> {
    let quote = value[at];
    let mut pending = vec![at + 1];
    let mut seen = HashSet::new();
    while let Some(mut i) = pending.pop() {
        while i < value.len() && seen.insert(i) {
            if value[i] == quote {
                if i > at + 1 && is_last(i + 1) {
                    return Some(i + 1);
                }
                break;
            }
            if is_line_end(value, i) {
                break;
            }
            if value[i] == b'\\' && matches!(value.get(i + 1), Some(&b) if b == quote || b == b'\\') {
                pending.push(i + 1);
                i += 1;
            }
            i += 1;
        }
    }
    None
}

/// `ANIMATION_KEYFRAME_RE`.
fn push_animation_name(name: &[u8], scope: &[u8], names: &HashSet<Vec<u8>>, out: &mut Vec<u8>) {
    let mut start = skip_spaces(name, 0);
    let mut end = spaces_start(name, start, name.len());
    let is_quoted = end >= start + 3 && matches!(name[start], b'"' | b'\'') && name[end - 1] == name[start];
    if is_quoted {
        start += 1;
        end -= 1;
    }
    if start < end && !has_line_end(name, start, end) && names.contains(&unescape_quotes(&name[start..end], is_quoted)) {
        out.extend_from_slice(&name[..start]);
        out.extend_from_slice(scope);
        out.push(b'_');
        out.extend_from_slice(&name[start..]);
    } else {
        out.extend_from_slice(name);
    }
}

// Selectors.

/// `SafeSelector`: what `[..]`, escapes and `:nth-*(..)` were, by the number of their placeholder.
#[derive(Default)]
struct Placeholders(Vec<Vec<u8>>);

impl Placeholders {
    fn add(&mut self, kind: &[u8], text: &[u8], out: &mut Vec<u8>) {
        out.extend_from_slice(kind);
        push_number(out, self.0.len());
        out.extend_from_slice(b"__");
        self.0.push(text.to_vec());
    }

    fn protect(&mut self, selector: &[u8]) -> Vec<u8> {
        self.0.clear();
        let mut text = selector.to_vec();
        if text.contains(&b'[') {
            // ATTRIBUTE_SELECTOR_RE
            let mut out = Vec::with_capacity(text.len());
            let mut at = 0;
            while let Some(open) = find_byte(&text, at, b'[') {
                let Some(close) = find_byte(&text, open, b']') else { break };
                out.extend_from_slice(&text[at..open]);
                self.add(b"__ph-", &text[open..=close], &mut out);
                at = close + 1;
            }
            out.extend_from_slice(&text[at..]);
            text = out;
        }
        if text.contains(&b'\\') {
            // ESCAPE_SEQUENCE_RE
            let mut out = Vec::with_capacity(text.len() + 16);
            let mut at = 0;
            let mut from = 0;
            while let Some(slash) = find_byte(&text, from, b'\\') {
                if slash + 1 == text.len() || is_line_end(&text, slash + 1) {
                    from = slash + 1;
                    continue;
                }
                let end = slash + 1 + char_len(text[slash + 1]);
                out.extend_from_slice(&text[at..slash]);
                self.add(b"__esc-ph-", &text[slash..end], &mut out);
                at = end;
                from = end;
            }
            out.extend_from_slice(&text[at..]);
            text = out;
        }
        if find!(&text, 0, b":nth-").is_some() {
            // NTH_REGEX
            let mut out = Vec::with_capacity(text.len());
            let mut at = 0;
            let mut from = 0;
            while let Some(nth) = find!(&text, from, b":nth-") {
                let mut open = nth + 5;
                while open < text.len() && (text[open].is_ascii_alphanumeric() || matches!(text[open], b'-' | b'_')) {
                    open += 1;
                }
                let close = if open > nth + 5 { paren_end(&text, open) } else { None };
                let Some(close) = close else {
                    from = nth + 1;
                    continue;
                };
                out.extend_from_slice(&text[at..open]);
                self.add(b"__ph-", &text[open..=close], &mut out);
                at = close + 1;
                from = at;
            }
            out.extend_from_slice(&text[at..]);
            text = out;
        }
        text
    }

    /// `RESTORE_PLACEHOLDER_RE`.
    fn restore(&self, text: Vec<u8>) -> Vec<u8> {
        let mut out = Vec::new();
        let mut done = 0;
        let mut at = 0;
        while let Some(found) = find!(&text, at, b"__") {
            at = found + 1;
            let digits = match &text[found + 2..] {
                rest if rest.starts_with(b"ph-") => found + 5,
                rest if rest.starts_with(b"esc-ph-") => found + 9,
                _ => continue,
            };
            let Some(end) = number_end(&text, digits) else { continue };
            out.extend_from_slice(&text[done..found]);
            let index = std::str::from_utf8(&text[digits..end]).ok().and_then(|n| n.parse::<usize>().ok());
            out.extend_from_slice(index.and_then(|i| self.0.get(i)).map_or(b"undefined", Vec::as_slice));
            done = end + 2;
            at = done;
        }
        if done == 0 {
            return text;
        }
        out.extend_from_slice(&text[done..]);
        out
    }
}

/// Where the number at `at` ends, if `__` is next.
fn number_end(text: &[u8], at: usize) -> Option<usize> {
    let mut end = at;
    while end < text.len() && text[end].is_ascii_digit() {
        end += 1;
    }
    (end > at && text[end..].starts_with(b"__")).then_some(end)
}

/// `ESC_PLACEHOLDER_RE`.
fn has_escape_placeholder(text: &[u8]) -> bool {
    let mut at = 0;
    while let Some(found) = find!(text, at, b"__esc-ph-") {
        if number_end(text, found + 9).is_some() {
            return true;
        }
        at = found + 1;
    }
    false
}

/// `SHADOW_DEEP_SELECTORS`: where the next one starts and ends.
fn find_deep(s: &[u8], from: usize) -> Option<(usize, usize)> {
    (from..s.len()).find_map(|at| {
        let word: &[u8] = match s[at] {
            b'>' => b">>>",
            b'/' => b"/deep/",
            b':' => b"::ng-deep",
            _ => return None,
        };
        s[at..].starts_with(word).then_some((at, at + word.len()))
    })
}

struct Scope<'a> {
    /// The attribute of elements in the view.
    selector: &'a [u8],
    /// The attribute of the host.
    host: &'a [u8],
}

#[derive(Default)]
pub struct ShadowCss {
    placeholders: Placeholders,
    /// `_shouldScopeIndicator`
    should_scope: bool,
}

impl ShadowCss {
    pub fn new() -> Self {
        Self::default()
    }

    /// `shimCssText`.
    pub fn shim(&mut self, css: &[u8], selector: &[u8], host: &[u8]) -> Vec<u8> {
        let (text, comments) = take_comments(css);
        let mut text = convert_host_context(convert_host(&insert_host_markers(&text)));
        if !selector.is_empty() {
            text = scope_keyframes(text, selector);
            text = self.scope_rules(&text, &Scope { selector, host });
        }
        put_comments(trim(&text), css, &comments)
    }

    fn scope_rules(&mut self, css: &[u8], scope: &Scope) -> Vec<u8> {
        process_rules(css, &mut |rule, selector, content| {
            if rule.selector.first() == Some(&b'@') {
                selector.extend_from_slice(rule.selector);
                if SCOPED_AT_RULES.iter().any(|name| rule.selector.starts_with(name)) {
                    content.extend(self.scope_rules(rule.content, scope));
                } else if rule.selector.starts_with(b"@font-face") || rule.selector.starts_with(b"@page") {
                    content.extend(strip_scoping(rule.content));
                } else {
                    content.extend_from_slice(rule.content);
                }
            } else if rule.is_block {
                self.push_scoped(rule.selector, scope, true, selector);
                if rule.content.contains(&b'{') && find_deep(rule.selector, 0).is_none() {
                    content.extend(self.scope_rules(rule.content, scope));
                } else {
                    content.extend(strip_scoping(rule.content));
                }
            } else {
                selector.extend_from_slice(rule.selector);
                content.extend_from_slice(rule.content);
            }
        })
    }

    /// `_scopeSelector`, with `SELECTOR_SPLIT_RE`: each selector of the list on its own.
    fn push_scoped(&mut self, selector: &[u8], scope: &Scope, is_parent: bool, out: &mut Vec<u8>) {
        let mut start = 0;
        let mut from = 0;
        while let Some(comma) = find_byte(selector, from, b',') {
            from = comma + 1;
            if is_inside_parens(selector, from) {
                continue;
            }
            let end = comma - usize::from(comma > start && selector[comma - 1] == b' ');
            self.push_scoped_one(&selector[start..end], scope, is_parent, out);
            out.extend_from_slice(b", ");
            from += usize::from(selector.get(from) == Some(&b' '));
            start = from;
        }
        self.push_scoped_one(&selector[start..], scope, is_parent, out);
    }

    /// Scopes a selector up to its first `::ng-deep`.
    fn push_scoped_one(&mut self, selector: &[u8], scope: &Scope, is_parent: bool, out: &mut Vec<u8>) {
        let mut deep = find_deep(selector, 0);
        let shallow = &selector[..deep.map_or(selector.len(), |(at, _)| at)];
        if is_scoped(shallow, scope.selector) {
            out.extend_from_slice(shallow);
        } else {
            self.push_scoped_shallow(shallow, scope, is_parent, out);
        }
        while let Some((_, end)) = deep {
            deep = find_deep(selector, end);
            out.push(b' ');
            out.extend_from_slice(&selector[end..deep.map_or(selector.len(), |(at, _)| at)]);
        }
    }

    /// `_applySelectorScope`, with `SELECTOR_COMBINATOR_SEP_RE`.
    fn push_scoped_shallow(&mut self, selector: &[u8], scope: &Scope, is_parent: bool, out: &mut Vec<u8>) {
        let name = without_is(scope.selector);
        let scope = &Scope { selector: &name, host: scope.host };
        let protected;
        let selector = if is_parent {
            protected = self.placeholders.protect(selector);
            &protected[..]
        } else {
            selector
        };
        let has_host = find!(selector, 0, HOST_NO_COMBINATOR).is_some();
        if is_parent || self.should_scope {
            self.should_scope = !has_host;
        }
        let mut scoped = Vec::with_capacity(selector.len() + 48);
        let mut start = 0;
        let mut at = 0;
        while at < selector.len() {
            let sign = selector[at];
            let is_separator = matches!(sign, b' ' | b'>' | b'+') || (sign == b'~' && selector.get(at + 1) != Some(&b'='));
            if !is_separator || is_inside_parens(selector, at + 1) {
                at += 1;
                continue;
            }
            let part = &selector[start..at];
            let is_hex_next = selector.get(at + 1).is_some_and(u8::is_ascii_hexdigit);
            at = skip_spaces(selector, at + 1);
            // The space in `.\fc ber` ends the escape, and separates nothing.
            if is_hex_next && has_escape_placeholder(part) {
                continue;
            }
            self.push_scoped_part(part, scope, &mut scoped);
            scoped.extend_from_slice(&[b' ', sign, b' ']);
            start = at;
        }
        self.push_scoped_part(&selector[start..], scope, &mut scoped);
        out.extend(self.placeholders.restore(scoped));
    }

    /// `_pseudoFunctionAwareScopeSelectorPart`: scopes inside `:is(..)` and `:where(..)` if there is
    /// nothing else, and the whole part if there is.
    fn push_scoped_part(&mut self, part: &[u8], scope: &Scope, out: &mut Vec<u8>) {
        let mut functions = Vec::new();
        let mut at = 0;
        while let Some(inside) = pseudo_function_end(part, at) {
            let mut depth = 1;
            let mut end = inside;
            while end < part.len() && depth > 0 {
                match part[end] {
                    b'(' => depth += 1,
                    b')' => depth -= 1,
                    _ => {}
                }
                end += 1;
            }
            functions.push((at, inside, end));
            at = end;
        }
        if at == part.len() {
            for (start, inside, end) in functions {
                // It drops the last character, whether it's a `)` or not.
                let mut last = end - 1;
                while last > inside && part[last] & 0xC0 == 0x80 {
                    last -= 1;
                }
                let inner = &part[inside..last.max(inside)];
                if find!(inner, 0, HOST_NO_COMBINATOR).is_some() {
                    self.should_scope = true;
                }
                out.extend_from_slice(&part[start..inside]);
                self.push_scoped(inner, scope, false, out);
                out.push(b')');
            }
            return;
        }
        let has_host = find!(part, 0, HOST_NO_COMBINATOR).is_some();
        self.should_scope = self.should_scope || has_host;
        if self.should_scope {
            push_scoped_simple(part, scope, has_host, out);
        } else {
            out.extend_from_slice(part);
        }
    }
}

/// `CSS_PREFIX_WITH_PSEUDO_SELECTOR_FUNCTION` right at `at`: where its `(` ends. A part with anything
/// before or between them isn't scoped by function, so one further on doesn't matter.
fn pseudo_function_end(s: &[u8], at: usize) -> Option<usize> {
    if has_word(s, at, b":where(") {
        Some(at + 7)
    } else if has_word(s, at, b":is(") {
        Some(at + 4)
    } else {
        None
    }
}

/// `_scopeSelectorPart`.
fn push_scoped_simple(part: &[u8], scope: &Scope, has_host: bool, out: &mut Vec<u8>) {
    let trimmed = trim(part);
    if trimmed.is_empty() || trimmed == b"&" || is_only_comments(trimmed) {
        out.extend_from_slice(part);
        return;
    }
    if has_host {
        let text = put_host(part, scope.host);
        if is_host_outside_function(part) {
            out.extend(text);
        } else {
            push_with_scope(&text, scope.selector, out);
        }
        return;
    }
    // POLYFILL_HOST_RE
    let mut text = Vec::with_capacity(part.len());
    let mut at = 0;
    while let Some(found) = find_word(part, at, HOST) {
        text.extend_from_slice(&part[at..found]);
        at = found + HOST.len();
    }
    text.extend_from_slice(&part[at..]);
    if text.is_empty() {
        out.extend_from_slice(trimmed);
    } else {
        push_with_scope(&text, scope.selector, out);
    }
}

/// `BEFORE_COLON_AFTER_RE`: puts the attribute before the first colon.
fn push_with_scope(text: &[u8], name: &[u8], out: &mut Vec<u8>) {
    let colon = find_byte(text, 0, b':').unwrap_or(text.len());
    out.extend_from_slice(&text[..colon]);
    out.push(b'[');
    out.extend_from_slice(name);
    out.push(b']');
    out.extend_from_slice(&text[colon..]);
}

fn is_only_comments(text: &[u8]) -> bool {
    text.len() % COMMENT.len() == 0 && text.chunks(COMMENT.len()).all(|part| part == COMMENT)
}

/// `POLYFILL_HOST_NO_COMBINATOR_OUTSIDE_PSEUDO_FUNCTION`
fn is_host_outside_function(part: &[u8]) -> bool {
    let mut at = 0;
    while let Some(found) = find!(part, at, HOST_NO_COMBINATOR) {
        at = found + HOST_NO_COMBINATOR.len();
        let paren = part[at..].iter().find(|b| matches!(b, b'(' | b')'));
        if paren != Some(&b')') {
            return true;
        }
    }
    false
}

/// `_applySimpleSelectorScope`, for a selector that has the marker of a host: puts the attribute of
/// the host after what follows the marker, up to a colon or parenthesis.
fn put_host(selector: &[u8], host: &[u8]) -> Vec<u8> {
    let attribute = [b"[", host, b"]"].concat();
    let mut text = selector.to_vec();
    while let Some(found) = find!(&text, 0, HOST_NO_COMBINATOR) {
        let start = found + HOST_NO_COMBINATOR.len();
        let mut at = start;
        while at < text.len() && !matches!(text[at], b',' | b':' | b')') && space_len(&text, at) == 0 {
            at += 1;
        }
        text = [&text[..found], &text[start..at], &attribute, &text[at..]].concat();
    }
    let mut out = Vec::with_capacity(text.len());
    let mut at = 0;
    while let Some(found) = find_word(&text, at, HOST) {
        out.extend_from_slice(&text[at..found]);
        out.extend_from_slice(&attribute);
        at = found + HOST.len();
    }
    out.extend_from_slice(&text[at..]);
    out
}

/// `_makeScopeMatcher`: whether a line of `selector` starts with the scope already.
fn is_scoped(selector: &[u8], scope: &[u8]) -> bool {
    let mut at = 0;
    while let Some(found) = find(selector, at, scope) {
        at = found + 1;
        let is_line_start = found == 0 || selector[found - 1] == b'\n';
        let end = found + scope.len();
        let is_end = end == selector.len()
            || matches!(selector[end], b'>' | b'~' | b'+' | b'[' | b'.' | b',' | b'{' | b':')
            || space_len(selector, end) > 0;
        if is_line_start && is_end {
            return true;
        }
    }
    false
}

/// `IS_RE`: `[is=name]` is `name`.
fn without_is(scope: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(scope.len());
    let mut at = 0;
    while let Some(found) = find!(scope, at, b"[is=") {
        let Some(close) = find_byte(scope, found + 4, b']') else { break };
        out.extend_from_slice(&scope[at..found]);
        out.extend_from_slice(&scope[found + 4..close]);
        at = close + 1;
    }
    out.extend_from_slice(&scope[at..]);
    out
}

/// `_stripScopingSelectors`.
fn strip_scoping(css: &[u8]) -> Vec<u8> {
    if find_deep(css, 0).is_none() && find!(css, 0, HOST_NO_COMBINATOR).is_none() && is_kept_as_is(css) {
        return css.to_vec();
    }
    process_rules(css, &mut |rule, selector, content| {
        let mut text = Vec::with_capacity(rule.selector.len());
        let mut at = 0;
        while let Some((found, end)) = find_deep(rule.selector, at) {
            text.extend_from_slice(&rule.selector[at..found]);
            text.push(b' ');
            at = end;
        }
        text.extend_from_slice(&rule.selector[at..]);
        // POLYFILL_HOST_NO_COMBINATOR_RE
        match find!(&text, 0, HOST_NO_COMBINATOR) {
            Some(found) => {
                let mut end = found + HOST_NO_COMBINATOR.len();
                while end < text.len() && text[end] != b',' && space_len(&text, end) == 0 {
                    end += 1;
                }
                selector.extend_from_slice(&text[..found]);
                selector.push(b' ');
                selector.extend_from_slice(&text[end..]);
            }
            None => selector.extend_from_slice(&text),
        }
        content.extend_from_slice(rule.content);
    })
}

// Comments.

/// `COMMENT_RE`: puts `%COMMENT%` for each comment, and gives where each was.
fn take_comments(css: &[u8]) -> (Vec<u8>, Vec<(usize, usize)>) {
    let mut out = Vec::with_capacity(css.len());
    let mut comments = Vec::new();
    let mut at = 0;
    while let Some(open) = find!(css, at, b"/*") {
        let Some(close) = find!(css, open + 2, b"*/") else { break };
        out.extend_from_slice(&css[at..open]);
        out.extend_from_slice(COMMENT);
        comments.push((open, close + 2));
        at = close + 2;
    }
    out.extend_from_slice(&css[at..]);
    (out, comments)
}

/// Puts the comments back. Only a source map's stays: of the others, only their line breaks.
fn put_comments(text: &[u8], css: &[u8], comments: &[(usize, usize)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() + 64);
    let mut next = 0;
    let mut at = 0;
    while let Some(found) = find!(text, at, COMMENT) {
        out.extend_from_slice(&text[at..found]);
        at = found + COMMENT.len();
        match comments.get(next) {
            Some(&(from, to)) if is_source_url(&css[from..to]) => out.extend_from_slice(&css[from..to]),
            Some(&(from, to)) => {
                for i in from..to {
                    if css[i] == b'\n' {
                        out.extend_from_slice(if css[i - 1] == b'\r' { b"\r\n" } else { b"\n" });
                    }
                }
            }
            None => out.extend_from_slice(b"undefined"),
        }
        next += 1;
    }
    out.extend_from_slice(&text[at..]);
    out
}

/// `COMMENT_WITH_HASH_RE`
fn is_source_url(comment: &[u8]) -> bool {
    let mut at = 0;
    while let Some(open) = find!(comment, at, b"/*") {
        at = open + 1;
        let hash = skip_spaces(comment, open + 2);
        if comment.get(hash) != Some(&b'#') {
            continue;
        }
        let rest = &comment[skip_spaces(comment, hash + 1)..];
        if rest.starts_with(b"sourceURL=") || rest.starts_with(b"sourceMappingURL=") {
            return true;
        }
    }
    false
}

/// `namespaceCssVariables`, with `CSS_VARIABLE_RE`.
pub fn namespace_variables(css: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(css.len() + css.len() / 8);
    let mut done = 0;
    let mut at = 0;
    while let Some(name) = find!(css, at, b"--") {
        let from = at;
        let mut end = name + 2;
        while end < css.len() && (css[end].is_ascii_alphanumeric() || matches!(css[end], b'_' | b'-') || css[end] >= 0x80) {
            end += 1;
        }
        at = end;
        if end == name + 2 {
            continue;
        }
        let is_declared = css.get(skip_spaces(css, end)) == Some(&b':');
        if !is_declared && !has_variable_prefix(css, from, name) {
            continue;
        }
        out.extend_from_slice(&css[done..name]);
        let var = &css[name..end];
        if let Some(rest) = var.strip_prefix(b"--global--") {
            out.extend_from_slice(b"--");
            out.extend_from_slice(rest);
        } else {
            out.extend_from_slice(b"--%NS%");
            out.extend_from_slice(&var[2..]);
        }
        done = end;
    }
    out.extend_from_slice(&css[done..]);
    out
}

/// Whether `var(` or `@property` is right before `name`.
fn has_variable_prefix(css: &[u8], from: usize, name: usize) -> bool {
    let before = &css[from..spaces_start(css, from, name)];
    before.ends_with(b"var(") || (before.len() < name - from && before.ends_with(b"@property"))
}
