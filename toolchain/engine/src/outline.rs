//! A hash of what other files can see of a module: its text without comments, layout, the bodies of
//! functions, and the templates and styles of its components. Most edits leave it the same, and then
//! only the edited module has to be compiled again (closures.rs).
//!
//! It keeps everything the analyzer reads from a file for the sake of another one:
//! - a body that's one `return`: it evaluates calls to such a function;
//! - a constructor, where it looks for signals that a subclass inherits;
//! - the `<ng-content>` tags of an inline template.

use oxc_ast::ast::{
    Argument, ArrowFunctionExpression, Decorator, Expression, Function, FunctionBody, MethodDefinition, MethodDefinitionKind,
    ObjectPropertyKind, Program, RegExpLiteral, Statement, StringLiteral, TemplateElement,
};
use oxc_ast_visit::{walk, Visit};
use oxc_span::{GetSpan, Span};
use oxc_syntax::scope::ScopeFlags;

use crate::closures::hash;
use crate::slots::slots;

/// What to do with a part of the text.
enum Part {
    /// To the letter: a string can have two spaces.
    Verbatim,
    /// Something else instead.
    Instead(String),
}

struct Outline<'t> {
    text: &'t str,
    /// None of them overlap.
    parts: Vec<(Span, Part)>,
}

pub fn outline(program: &Program, text: &str) -> u128 {
    let mut outline = Outline { text, parts: Vec::new() };
    outline.visit_program(program);
    let mut parts = outline.parts;
    parts.sort_unstable_by_key(|(span, _)| span.start);
    // A comment in a body went with it.
    let gone = |span: Span| {
        let after = parts.partition_point(|(part, _)| part.start <= span.start);
        after > 0 && parts[after - 1].0.end > span.start
    };
    let comments: Vec<_> = program.comments.iter().map(|comment| comment.span).filter(|&span| !gone(span)).collect();
    parts.extend(comments.into_iter().map(|span| (span, Part::Instead(String::new()))));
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
    hash(written.text.as_bytes())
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
    fn body(&mut self, body: &FunctionBody) -> bool {
        let is_seen = matches!(body.statements.as_slice(), [Statement::ReturnStatement(_)]);
        if !is_seen {
            self.parts.push((body.span, Part::Instead("{...}".into())));
        }
        is_seen
    }
}

impl<'a> Visit<'a> for Outline<'_> {
    fn visit_method_definition(&mut self, method: &MethodDefinition<'a>) {
        if method.kind == MethodDefinitionKind::Constructor {
            // To the letter, for the strings in it.
            self.parts.push((method.value.span, Part::Verbatim));
            self.visit_decorators(&method.decorators);
            return self.visit_property_key(&method.key);
        }
        walk::walk_method_definition(self, method);
    }

    fn visit_function(&mut self, function: &Function<'a>, flags: ScopeFlags) {
        let Some(body) = &function.body else { return walk::walk_function(self, function, flags) };
        if self.body(body) {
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
            Some(body) => self.body(body),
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
                        // As Angular reads it, so with a tag that's written with an escape. From a
                        // template with expressions in it, more than its tags could be one.
                        let template = match &option.value {
                            Expression::StringLiteral(text) => Some(text.value.as_str()),
                            Expression::TemplateLiteral(text) if text.expressions.is_empty() => {
                                text.quasis.first().and_then(|only| only.value.cooked.as_ref()).map(|cooked| cooked.as_str())
                            }
                            _ => None,
                        };
                        let part = template.map_or(Part::Verbatim, |template| Part::Instead(slots(template).join("\0")));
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
