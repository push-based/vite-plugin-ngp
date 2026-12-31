//! `withAbsoluteImports` of the plugin's type-check-blocks.ts, for the blocks full-send writes itself.

use std::path::{Component, Path, PathBuf};

use oxc_allocator::Allocator;
use oxc_ast::ast::{
    ExportAllDeclaration, ExportFromDeclaration, Expression, ImportDeclaration, ImportExpression, StringLiteral,
    TSExternalModuleDeclaration, TSExternalModuleReference, TSImportType,
};
use oxc_ast_visit::{walk, Visit};
use oxc_parser::Parser;

/// `block`, with each relative import as an absolute one, as seen from its component `file`.
pub fn with_absolute_imports(block: &str, file: &str) -> String {
    let folder = Path::new(file).parent().unwrap_or(Path::new(""));
    let mut text = String::with_capacity(block.len() + 512);
    for line in block.split_inclusive('\n') {
        match added(line) {
            Some((start, specifier)) => {
                text.push_str(start);
                text.push_str(&absolute(folder, specifier));
                text.push_str(";\n");
            }
            None => text.push_str(line),
        }
    }
    if !may_have_relative(&text) {
        return text;
    }
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, &text, oxc_ast::ast::SourceType::ts()).parse();
    let mut found = Specifiers(Vec::new());
    found.visit_program(&parsed.program);
    let mut specifiers = found.0;
    specifiers.sort_by_key(|(start, ..)| std::cmp::Reverse(*start));
    let mut result = text.clone();
    for (start, end, value) in specifiers {
        result.replace_range(start..end, &absolute(folder, &value));
    }
    result
}

/// The parts of a line with a relative import that ngp adds: `import * as i0 from './app';`.
fn added(line: &str) -> Option<(&str, &str)> {
    let rest = line.strip_prefix("import * as ")?;
    let name = rest.find(" from '")?;
    if !rest[..name].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'$') {
        return None;
    }
    let quote = "import * as ".len() + name + " from ".len();
    let specifier = line[quote + 1..].strip_suffix("';\n")?;
    let is_plain = is_relative(specifier) && specifier.contains('/') && !specifier.contains(['\'', '\\']);
    is_plain.then_some((&line[..quote], specifier))
}

fn is_relative(specifier: &str) -> bool {
    matches!(specifier, "." | "..") || specifier.starts_with("./") || specifier.starts_with("../")
}

/// Whether a string starts like a relative path. Most are links in a template, and the parser tells.
fn may_have_relative(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.iter().enumerate().any(|(i, quote)| {
        matches!(quote, b'\'' | b'"' | b'`') && bytes.get(i + 1) == Some(&b'.') && {
            let next = if bytes.get(i + 2) == Some(&b'.') { bytes.get(i + 3) } else { bytes.get(i + 2) };
            matches!(next, Some(b'/' | b'\'' | b'"' | b'`'))
        }
    })
}

/// The specifier as a string literal. A folder ends in `/`, or a file of its name would win.
fn absolute(folder: &Path, specifier: &str) -> String {
    let mut target = PathBuf::from(folder);
    for part in Path::new(specifier).components() {
        match part {
            Component::ParentDir => {
                target.pop();
            }
            Component::Normal(name) => target.push(name),
            _ => {}
        }
    }
    let mut target = target.to_string_lossy().into_owned();
    if specifier.ends_with('/') || matches!(specifier.rsplit('/').next(), Some("." | "..")) {
        target.push('/');
    }
    serde_json::to_string(&target).unwrap_or_default()
}

/// Where each relative specifier starts and ends, with its quotes.
struct Specifiers(Vec<(usize, usize, String)>);

impl Specifiers {
    fn add(&mut self, literal: &StringLiteral) {
        if is_relative(&literal.value) {
            self.0.push((literal.span.start as usize, literal.span.end as usize, literal.value.to_string()));
        }
    }
}

impl<'a> Visit<'a> for Specifiers {
    fn visit_import_declaration(&mut self, it: &ImportDeclaration<'a>) {
        self.add(&it.source);
    }

    fn visit_export_from_declaration(&mut self, it: &ExportFromDeclaration<'a>) {
        self.add(&it.source);
    }

    fn visit_export_all_declaration(&mut self, it: &ExportAllDeclaration<'a>) {
        self.add(&it.source);
    }

    fn visit_import_expression(&mut self, it: &ImportExpression<'a>) {
        if let Expression::StringLiteral(source) = &it.source {
            self.add(source);
        }
        walk::walk_import_expression(self, it);
    }

    fn visit_ts_import_type(&mut self, it: &TSImportType<'a>) {
        self.add(&it.source);
        walk::walk_ts_import_type(self, it);
    }

    fn visit_ts_external_module_reference(&mut self, it: &TSExternalModuleReference<'a>) {
        self.add(&it.expression);
    }

    fn visit_ts_external_module_declaration(&mut self, it: &TSExternalModuleDeclaration<'a>) {
        self.add(&it.id);
        walk::walk_ts_external_module_declaration(self, it);
    }
}

#[cfg(test)]
mod tests {
    use super::with_absolute_imports;

    /// The same text as the plugin's own test (test/type-check-blocks.test.mjs).
    #[test]
    fn makes_every_kind_of_relative_import_absolute() {
        let text = r#"import * as i0 from './app';
import * as i1 from '../shared';
import * as i2 from '@angular/core';
import {a, type B} from './a';
import old = require('./old');
export * from '.';
export {c} from '..';
type E = typeof import(/* why */ '../e');
const f = () => import('./f');
declare module './g' {}
const text = `import * as i0 from './app'; import './text'`;
const é = 'ü'; export {h} from './h';"#;
        let expected = r#"import * as i0 from "/src/app/app";
import * as i1 from "/src/shared";
import * as i2 from '@angular/core';
import {a, type B} from "/src/app/a";
import old = require("/src/app/old");
export * from "/src/app/";
export {c} from "/src/";
type E = typeof import(/* why */ "/src/e");
const f = () => import("/src/app/f");
declare module "/src/app/g" {}
const text = `import * as i0 from './app'; import './text'`;
const é = 'ü'; export {h} from "/src/app/h";"#;
        assert_eq!(with_absolute_imports(text, "/src/app/app.ts"), expected);
    }
}
