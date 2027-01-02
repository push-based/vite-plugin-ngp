//! Which `<ng-content>` slots a template has, as far as its text tells: the same as the plugin's
//! content-slots.ts, which says why. It goes by the rules of Angular's own lexer, and gives up on
//! anything that isn't plain.

const BLOCKS: [&str; 13] =
    ["if", "else", "for", "switch", "case", "default", "empty", "defer", "placeholder", "loading", "boundary", "error", "content"];

/// What changes whenever the slots of a template do: its `<ng-content>` tags, or the whole template where
/// one of them may be no slot. Empty for a template without any.
pub fn slots(template: &str) -> Vec<&str> {
    let text = template.to_ascii_lowercase();
    if !text.contains("ng-content") {
        return Vec::new();
    }
    let found = if hides_tags(&text) { None } else { Lexer { text: template, at: 0 }.slots() };
    found.unwrap_or_else(|| vec![template])
}

/// Whether a tag may be no element: with comments, text that isn't bound, an ICU message, or a space that
/// this doesn't know.
fn hides_tags(text: &str) -> bool {
    let has_message = |kind: &str| text.match_indices(kind).any(|(at, _)| text[at + kind.len()..].trim_start().starts_with(','));
    ["<!", "<?", "\u{a0}", "ngnonbindable"].iter().any(|part| text.contains(part)) || ["plural", "select", "selectordinal"].into_iter().any(has_message)
}

struct Lexer<'a> {
    text: &'a str,
    at: usize,
}

/// Every step ends before or after an ASCII character, so `at` is never inside another.
impl<'a> Lexer<'a> {
    /// None when it can't tell.
    fn slots(mut self) -> Option<Vec<&'a str>> {
        let mut slots = Vec::new();
        while let Some(char) = self.peek(0) {
            let start = self.at;
            if char == b'<' && self.peek(1).is_some_and(opens_tag) {
                let name = self.tag()?.to_ascii_lowercase();
                let local = name.rsplit(':').next().unwrap_or_default();
                if ["script", "style", "textarea", "title"].contains(&local) {
                    return None;
                }
                if local == "ng-content" {
                    slots.push(&self.text[start..self.at]);
                }
            } else if self.skip("{{") {
                self.skip_expression("}}")?;
            } else if char == b'@' {
                self.at += 1;
                self.block()?;
            } else {
                self.at += 1;
                while self.peek(0).is_some_and(|char| !matches!(char, b'<' | b'@' | b'{')) {
                    self.at += 1;
                }
            }
        }
        Some(slots)
    }

    /// What follows an `@`.
    fn block(&mut self) -> Option<()> {
        let start = self.at;
        if self.skip("let") && self.skip_while(is_space) > 0 {
            self.skip_while(|char| is_word(char) || char == b'$');
            self.skip_while(is_space);
            if self.skip("=") {
                return self.skip_expression(";");
            }
        }
        self.at = start;
        if BLOCKS.iter().any(|name| self.text[start..].starts_with(name)) {
            self.skip_while(|char| is_word(char) || is_space(char));
            if self.skip("(") {
                self.skip_expression(")")?;
            }
            self.skip_while(is_space);
            self.skip("{");
            return Some(());
        }
        // Another one, perhaps, of an Angular that's newer than this.
        if self.peek(0).is_some_and(|char| char.is_ascii_alphabetic()) {
            self.skip_while(is_word);
            self.skip_while(is_space);
            if matches!(self.peek(0), Some(b'(' | b'{')) {
                return None;
            }
        }
        self.at = start;
        Some(())
    }

    /// The name of the element it opens, empty for a closing tag. None for one that isn't whole, or has a
    /// comment in it.
    fn tag(&mut self) -> Option<&'a str> {
        if self.skip("</") {
            self.skip_while(is_space);
            self.skip_name();
            self.skip_while(is_space);
            return self.skip(">").then_some("");
        }
        self.skip("<");
        let name = self.skip_name();
        loop {
            self.skip_while(is_space);
            if self.skip(">") || self.skip("/>") {
                return Some(name);
            }
            if self.skip_name().is_empty() {
                return None;
            }
            self.skip_while(is_space);
            if !self.skip("=") {
                continue;
            }
            self.skip_while(is_space);
            let Some(quote @ (b'"' | b'\'')) = self.peek(0) else {
                if self.skip_name().is_empty() {
                    return None;
                }
                continue;
            };
            let value = &self.text[self.at + 1..];
            let value = &value[..value.find(quote as char)?];
            // In an interpolation, a quote after a backslash ends nothing.
            if value.contains("{{") && value.contains('\\') {
                return None;
            }
            self.at += value.len() + 2;
        }
    }

    /// Goes on after the `end` that's in no quotes, and in no parentheses of the expression's own.
    fn skip_expression(&mut self, end: &str) -> Option<()> {
        let mut quote = None;
        let mut depth = 0;
        let mut is_comment = false;
        while let Some(char) = self.peek(0) {
            if end == "}}" && char == b'<' && self.peek(1).is_some_and(opens_tag) {
                // A tag ends an interpolation, even in quotes.
                return None;
            }
            if char == b'\\' {
                quote?;
                // What it escapes may be longer than a byte. The rest of that is no character of ours.
                self.at += 1;
            } else if quote.is_some() {
                quote = quote.filter(|open| *open != char);
            } else if depth == 0 && self.skip(end) {
                return Some(());
            } else if end == "}}" && char == b'/' && self.peek(1) == Some(b'/') {
                is_comment = true;
            } else if !is_comment && matches!(char, b'"' | b'\'' | b'`') {
                quote = Some(char);
            } else if end == ")" {
                match char {
                    b';' => depth = 0,
                    b'(' => depth += 1,
                    b')' => depth -= 1,
                    _ => {}
                }
            }
            self.at += 1;
        }
        None
    }

    /// In the brackets of a binding, everything up to the end of the line is part of its name.
    fn skip_name(&mut self) -> &'a str {
        let start = self.at;
        let has_brackets = self.peek(0) == Some(b'[');
        let mut depth = 0;
        while let Some(char) = self.peek(0) {
            if has_brackets {
                depth += i32::from(char == b'[') - i32::from(char == b']');
            }
            let is_end = if depth > 0 { matches!(char, b'\n' | b'\r') } else { is_space(char) || matches!(char, b'>' | b'<' | b'/' | b'\'' | b'"' | b'=') };
            if is_end {
                break;
            }
            self.at += 1;
        }
        &self.text[start..self.at]
    }

    fn peek(&self, ahead: usize) -> Option<u8> {
        self.text.as_bytes().get(self.at + ahead).copied()
    }

    fn skip(&mut self, part: &str) -> bool {
        let is_there = self.text.as_bytes()[self.at.min(self.text.len())..].starts_with(part.as_bytes());
        self.at += if is_there { part.len() } else { 0 };
        is_there
    }

    fn skip_while(&mut self, is_part: impl Fn(u8) -> bool) -> usize {
        let start = self.at;
        while self.peek(0).is_some_and(&is_part) {
            self.at += 1;
        }
        self.at - start
    }
}

fn opens_tag(next: u8) -> bool {
    next.is_ascii_alphabetic() || next == b'/'
}

fn is_word(char: u8) -> bool {
    char.is_ascii_alphanumeric() || char == b'_'
}

fn is_space(char: u8) -> bool {
    matches!(char, b'\t'..=b'\r' | b' ')
}
