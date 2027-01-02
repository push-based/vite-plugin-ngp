//! A hash of what other files can see of a module: its text without comments, layout, the bodies of
//! functions, and the templates and styles of its components. Most edits leave it the same, and then
//! only the edited module has to be compiled again (closures.rs).
//!
//! It keeps everything the analyzer reads from a file for the sake of another one:
//! - a body that's one `return`: it evaluates calls to such a function;
//! - a constructor, where it looks for signals that a subclass inherits;
//! - the `<ng-content>` tags of an inline template.
//!
//! `shape` is the same for TypeScript: with the same one, every type that another file can get from the
//! module is the same too. It leaves out the decorators, the imports that only what's left out needs,
//! and the bodies that no type follows from:
//! - of a function with a return type;
//! - of a declared function or method that returns no value. Its type is `void`. One of an expression
//!   can be `never`;
//! - of a constructor, unless it gives a field its type.

use std::collections::HashSet;
use std::path::Path;

use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Argument, ArrowFunctionExpression, Class, ClassElement, Decorator, Expression, Function, FunctionBody, FunctionType, ImportDeclaration,
    ImportDeclarationSpecifier, MethodDefinition, MethodDefinitionKind, ObjectPropertyKind, Program, RegExpLiteral, ReturnStatement, Statement,
    StringLiteral, TemplateElement,
};
use oxc_ast_visit::{walk, Visit};
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType, Span};
use oxc_syntax::scope::ScopeFlags;

use crate::closures::{hash, slots};

/// What to do with a part of the text.
enum Part {
    /// To the letter: a string can have two spaces.
    Verbatim,
    /// Something else instead.
    Instead(String),
}

#[derive(Clone, Copy, PartialEq)]
enum For {
    /// Angular's analyzer.
    Analysis,
    /// TypeScript.
    Types,
}

struct Outline<'t> {
    text: &'t str,
    reader: For,
    /// The function that's next is a method's.
    is_method: bool,
    /// A field of the class around it has the type that the constructor gives it.
    has_untyped_field: bool,
    /// Each name that an import brings, with the text that says which.
    imports: Vec<(String, String)>,
    /// None of them overlap.
    parts: Vec<(Span, Part)>,
}

pub fn outline(program: &Program, text: &str) -> u128 {
    hash_of(program, text, For::Analysis)
}

/// Null for a file that can't be parsed.
pub fn shape(path: &Path, text: &str) -> Option<u128> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, text, SourceType::from_path(path).ok()?).parse();
    (!parsed.panicked && parsed.diagnostics.is_empty()).then(|| hash_of(&parsed.program, text, For::Types))
}

fn hash_of(program: &Program, text: &str, reader: For) -> u128 {
    let mut outline = Outline { text, reader, is_method: false, has_untyped_field: false, imports: Vec::new(), parts: Vec::new() };
    outline.visit_program(program);
    let imports = outline.imports;
    let mut parts = outline.parts;
    parts.sort_unstable_by_key(|(span, _)| span.start);
    // A comment in a body went with it.
    let gone = |span: Span| {
        let after = parts.partition_point(|(part, _)| part.start <= span.start);
        after > 0 && parts[after - 1].0.end > span.start
    };
    let comments: Vec<_> = program.comments.iter().map(|comment| comment.span).filter(|&span| !gone(span)).collect();
    parts.extend(comments.into_iter().map(|span| {
        // `/// <reference>` brings in other files.
        let is_kept = reader == For::Types && text[span.start as usize..].starts_with("///");
        (span, if is_kept { Part::Verbatim } else { Part::Instead(String::new()) })
    }));
    parts.sort_unstable_by_key(|(span, _)| span.start);

    let mut written = Written::default();
    let mut at = 0;
    for (span, part) in &parts {
        let (start, end) = (span.start as usize, span.end as usize);
        // Parts that overlap, or a string this doesn't know about: the whole text then.
        if start < at || !written.code(&text[at..start]) {
            return hash(text.as_bytes());
        }
        match part {
            Part::Verbatim => written.verbatim(&text[start..end]),
            Part::Instead(instead) => written.verbatim(instead),
        }
        at = end;
    }
    if !written.code(&text[at..]) {
        return hash(text.as_bytes());
    }
    let mut text = written.text;
    if reader == For::Types {
        text.truncate(text.trim_end().len());
        text.drain(..text.len() - text.trim_start().len());
        let names: HashSet<_> = text.split(|char: char| !(char.is_alphanumeric() || matches!(char, '_' | '$'))).collect();
        let used: Vec<_> = imports.into_iter().filter(|(name, _)| names.contains(name.as_str())).map(|(_, import)| import).collect();
        used.iter().for_each(|import| text.push_str(import));
    }
    hash(text.as_bytes())
}

/// Whether a function returns a value, other than from one in it.
#[derive(Default)]
struct Returns(bool);

impl<'a> Visit<'a> for Returns {
    fn visit_return_statement(&mut self, statement: &ReturnStatement<'a>) {
        self.0 |= statement.argument.is_some();
    }
    fn visit_function(&mut self, _: &Function<'a>, _: ScopeFlags) {}
    fn visit_arrow_function_expression(&mut self, _: &ArrowFunctionExpression<'a>) {}
}

#[derive(Default)]
struct Written {
    text: String,
    /// White space that comes before whatever is next, and whether there's a line break in it.
    space: Option<bool>,
}

impl Written {
    fn verbatim(&mut self, text: &str) {
        if !text.is_empty() {
            self.flush();
            self.text.push_str(text);
        }
    }

    /// One space or line break for any number of them. A line break can end a statement. False when
    /// there's a quote in it.
    fn code(&mut self, code: &str) -> bool {
        // What's between two spaces is added as a whole.
        let mut start = 0;
        for (at, char) in code.char_indices() {
            if char.is_whitespace() {
                self.verbatim(&code[start..at]);
                start = at + char.len_utf8();
                self.space = Some(self.space.unwrap_or(false) || matches!(char, '\n' | '\r' | '\u{2028}' | '\u{2029}'));
                continue;
            }
            if matches!(char, '"' | '\'' | '`') {
                self.verbatim(&code[start..at]);
                return false;
            }
        }
        self.verbatim(&code[start..]);
        true
    }

    fn flush(&mut self) {
        if let Some(has_break) = self.space.take() {
            self.text.push(if has_break { '\n' } else { ' ' });
        }
    }
}

impl Outline<'_> {
    /// Whether it's left in, for what's in it to be looked at. `decides` when a type follows from it.
    fn body(&mut self, body: &FunctionBody, decides: impl FnOnce() -> bool) -> bool {
        let is_seen = match self.reader {
            For::Analysis => matches!(body.statements.as_slice(), [Statement::ReturnStatement(_)]),
            For::Types => decides(),
        };
        if !is_seen {
            self.parts.push((body.span, Part::Instead("{...}".into())));
        }
        is_seen
    }
}

impl<'a> Visit<'a> for Outline<'_> {
    fn visit_import_declaration(&mut self, import: &ImportDeclaration<'a>) {
        let Some(specifiers) = import.specifiers.as_ref().filter(|_| self.reader == For::Types) else {
            return walk::walk_import_declaration(self, import);
        };
        self.parts.push((import.span, Part::Instead(String::new())));
        let text = |span: Span| &self.text[span.start as usize..span.end as usize];
        let with = import.with_clause.as_ref().map_or("", |with| text(with.span));
        for specifier in specifiers {
            let (kind, span) = match specifier {
                ImportDeclarationSpecifier::ImportSpecifier(one) => ("", one.span),
                ImportDeclarationSpecifier::ImportDefaultSpecifier(one) => ("default ", one.span),
                ImportDeclarationSpecifier::ImportNamespaceSpecifier(one) => ("", one.span),
            };
            let from = format!("\nimport {:?} {kind}{} from {:?} {with}", import.import_kind, text(span), import.source.value);
            self.imports.push((specifier.local().name.to_string(), from));
        }
    }

    fn visit_class(&mut self, class: &Class<'a>) {
        let is_untyped = |element: &ClassElement| matches!(element, ClassElement::PropertyDefinition(field) if field.type_annotation.is_none() && field.value.is_none());
        let outer = std::mem::replace(&mut self.has_untyped_field, class.body.body.iter().any(is_untyped));
        walk::walk_class(self, class);
        self.has_untyped_field = outer;
    }

    fn visit_method_definition(&mut self, method: &MethodDefinition<'a>) {
        if self.reader == For::Types {
            self.visit_decorators(&method.decorators);
            self.visit_property_key(&method.key);
            self.is_method = true;
            if method.kind == MethodDefinitionKind::Constructor && self.has_untyped_field {
                return self.parts.push((method.value.span, Part::Verbatim));
            }
            return self.visit_function(&method.value, ScopeFlags::Function);
        }
        if method.kind == MethodDefinitionKind::Constructor {
            // To the letter, for the strings in it.
            self.parts.push((method.value.span, Part::Verbatim));
            self.visit_decorators(&method.decorators);
            return self.visit_property_key(&method.key);
        }
        walk::walk_method_definition(self, method);
    }

    fn visit_function(&mut self, function: &Function<'a>, flags: ScopeFlags) {
        let is_declared = std::mem::take(&mut self.is_method) || function.r#type == FunctionType::FunctionDeclaration;
        let Some(body) = &function.body else { return walk::walk_function(self, function, flags) };
        let decides = || {
            let mut returns = Returns::default();
            returns.visit_function_body(body);
            function.return_type.is_none() && (!is_declared || function.generator || returns.0)
        };
        if self.body(body, decides) {
            return walk::walk_function(self, function, flags);
        }
        if let Some(parameters) = &function.type_parameters {
            self.visit_ts_type_parameter_declaration(parameters);
        }
        if let Some(this) = &function.this_param {
            self.visit_ts_this_parameter(this);
        }
        self.visit_formal_parameters(&function.params);
        if let Some(returned) = &function.return_type {
            self.visit_ts_type_annotation(returned);
        }
    }

    fn visit_arrow_function_expression(&mut self, arrow: &ArrowFunctionExpression<'a>) {
        let is_seen = match arrow.get_function_body() {
            Some(body) => self.body(body, || arrow.return_type.is_none()),
            None => true,
        };
        if is_seen {
            return walk::walk_arrow_function_expression(self, arrow);
        }
        if let Some(parameters) = &arrow.type_parameters {
            self.visit_ts_type_parameter_declaration(parameters);
        }
        self.visit_formal_parameters(&arrow.params);
        if let Some(returned) = &arrow.return_type {
            self.visit_ts_type_annotation(returned);
        }
    }

    fn visit_decorator(&mut self, decorator: &Decorator<'a>) {
        if self.reader == For::Types {
            return self.parts.push((decorator.span, Part::Instead(String::new())));
        }
        let Expression::CallExpression(call) = &decorator.expression else { return walk::walk_decorator(self, decorator) };
        let is_component = matches!(&call.callee, Expression::Identifier(name) if name.name == "Component");
        let Some(Argument::ObjectExpression(options)) = call.arguments.first().filter(|_| is_component && call.arguments.len() == 1) else {
            return walk::walk_decorator(self, decorator);
        };
        for property in &options.properties {
            if let ObjectPropertyKind::ObjectProperty(option) = property {
                let value = option.value.span();
                match option.key.static_name().as_deref() {
                    Some("template") if matches!(option.value, Expression::StringLiteral(_) | Expression::TemplateLiteral(_)) => {
                        // From a template with expressions in it, more than its tags could be one.
                        let is_plain = !matches!(&option.value, Expression::TemplateLiteral(text) if !text.expressions.is_empty());
                        let tags = || slots(&self.text[value.start as usize..value.end as usize]).join("\0");
                        let part = if is_plain { Part::Instead(tags()) } else { Part::Verbatim };
                        self.parts.push((value, part));
                        self.visit_property_key(&option.key);
                        continue;
                    }
                    Some("styles") => {
                        self.parts.push((value, Part::Instead(String::new())));
                        self.visit_property_key(&option.key);
                        continue;
                    }
                    _ => {}
                }
            }
            self.visit_object_property_kind(property);
        }
    }

    fn visit_string_literal(&mut self, string: &StringLiteral<'a>) {
        self.parts.push((string.span, Part::Verbatim));
    }

    fn visit_reg_exp_literal(&mut self, expression: &RegExpLiteral<'a>) {
        self.parts.push((expression.span, Part::Verbatim));
    }

    fn visit_template_element(&mut self, element: &TemplateElement<'a>) {
        // With the backtick or the brackets around it, whatever the parser puts in the span.
        let bytes = self.text.as_bytes();
        let (mut start, mut end) = (element.span.start, element.span.end);
        if start > 0 && bytes[start as usize - 1] == b'`' {
            start -= 1;
        }
        if bytes.get(end as usize) == Some(&b'`') {
            end += 1;
        }
        self.parts.push((Span::new(start, end), Part::Verbatim));
    }
}
