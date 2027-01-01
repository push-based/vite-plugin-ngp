//! Which of the modules a source names the browser loads.
//!
//! TypeScript drops an import that's only used as a type, and says so nowhere: the parser can't
//! tell. This decides as Vite's own transform does, with the same semantic analysis
//! (oxc_transformer's src/typescript/annotations.rs), so that a package of types isn't taken for one
//! to bundle.
//!
//! There's one difference. Angular's compiler injects a constructor's parameters by their types, so
//! those are loaded too. After Vite's transform alone they'd be gone.

use std::collections::HashMap;

use oxc_ast::ast::{
    BindingIdentifier, Class, ClassElement, Decorator, Expression, ImportDeclarationSpecifier, ImportExpression, MethodDefinitionKind,
    Program, Statement, TSType, TSTypeName,
};
use oxc_ast_visit::{walk, Visit};
use oxc_semantic::{Scoping, SemanticBuilder, SymbolFlags, SymbolId};

use crate::program::has;
use crate::record::Load;

#[derive(Default)]
pub struct Loads {
    modules: HashMap<Box<str>, Load>,
    /// It loads modules in a way that isn't followed here.
    pub is_for_vite: bool,
}

impl Loads {
    /// `may_import` says whether it could have an `import()`.
    pub fn of(program: &Program, text: &str, may_import: bool) -> Self {
        let mut loads = Self {
            // The first is Vite's own, and Rolldown follows the second.
            is_for_vite: has(text, "import.meta.glob") || may_require(text),
            ..Default::default()
        };
        let mut names = Vec::new();
        for statement in &program.body {
            match statement {
                Statement::ImportDeclaration(import) => {
                    let module = import.source.value.as_str();
                    let load = match &import.specifiers {
                        _ if import.import_kind.is_type() => Load::Never,
                        Some(specifiers) if !specifiers.is_empty() => {
                            names.extend(specifiers.iter().filter_map(|specifier| {
                                let name = match specifier {
                                    ImportDeclarationSpecifier::ImportSpecifier(named) if named.import_kind.is_type() => return None,
                                    ImportDeclarationSpecifier::ImportSpecifier(named) => &named.local,
                                    ImportDeclarationSpecifier::ImportDefaultSpecifier(default) => &default.local,
                                    ImportDeclarationSpecifier::ImportNamespaceSpecifier(namespace) => &namespace.local,
                                };
                                Some((module, name))
                            }));
                            Load::IfVerbatim
                        }
                        _ => Load::Always,
                    };
                    loads.add(module, load);
                }
                Statement::ExportFromDeclaration(export) => {
                    let is_type = export.export_kind.is_type()
                        || (!export.specifiers.is_empty() && export.specifiers.iter().all(|s| s.export_kind.is_type()));
                    loads.add(export.source.value.as_str(), if is_type { Load::Never } else { Load::Always });
                }
                Statement::ExportAllDeclaration(export) => {
                    let is_type = export.export_kind.is_type();
                    loads.add(export.source.value.as_str(), if is_type { Load::Never } else { Load::Always });
                }
                _ => {}
            }
        }
        if !names.is_empty() {
            let semantic = SemanticBuilder::new().build(program).semantic;
            let scoping = semantic.scoping();
            let mut injected = Injected { scoping, symbols: Vec::new() };
            if has(text, "constructor") || has(text, "\\") {
                injected.visit_program(program);
            }
            for (module, name) in names {
                if is_used(name, scoping) || injected.symbols.contains(&name.symbol_id()) {
                    loads.add(module, Load::Always);
                }
            }
        }
        if may_import {
            Dynamic(&mut loads).visit_program(program);
        }
        loads
    }

    pub fn of_module(&self, name: &str) -> Load {
        self.modules.get(name).copied().unwrap_or(Load::Never)
    }

    fn add(&mut self, module: &str, load: Load) {
        match self.modules.get_mut(module) {
            Some(known) if *known < load => *known = load,
            Some(_) => {}
            None => drop(self.modules.insert(module.into(), load)),
        }
    }
}

/// Whether the text could call `require`, and not a method of that name.
fn may_require(text: &str) -> bool {
    memchr::memmem::find_iter(text.as_bytes(), "require(").any(|at| {
        !text[..at].ends_with(|before: char| before == '.' || before == '_' || before == '$' || before.is_alphanumeric())
    })
}

/// Whether an import has a use that isn't a type.
fn is_used(name: &BindingIdentifier, scoping: &Scoping) -> bool {
    let symbol = name.symbol_id();
    // Something else in the file has the name and the value.
    let is_shadowed = (scoping.symbol_flags(symbol) - SymbolFlags::Import).is_value();
    !is_shadowed && scoping.get_resolved_references(symbol).any(|reference| !reference.is_type())
}

/// Modules in `import()` calls.
struct Dynamic<'l>(&'l mut Loads);

impl<'a> Visit<'a> for Dynamic<'_> {
    fn visit_import_expression(&mut self, import: &ImportExpression<'a>) {
        match &import.source {
            Expression::StringLiteral(string) => self.0.add(string.value.as_str(), Load::Always),
            Expression::TemplateLiteral(template) if template.expressions.is_empty() => {
                if let Some(text) = template.quasis.first() {
                    self.0.add(text.value.cooked.as_deref().unwrap_or(text.value.raw.as_str()), Load::Always);
                }
            }
            _ => {}
        }
        walk::walk_import_expression(self, import);
    }
}

/// The classes a decorated class has injected into its constructor.
struct Injected<'s> {
    scoping: &'s Scoping,
    symbols: Vec<SymbolId>,
}

impl Injected<'_> {
    fn add(&mut self, wanted: &TSType) {
        match wanted {
            // `Service | null`, for an optional one.
            TSType::TSUnionType(union) => union.types.iter().for_each(|each| self.add(each)),
            TSType::TSTypeReference(reference) => {
                let mut name = &reference.type_name;
                while let TSTypeName::QualifiedName(qualified) = name {
                    name = &qualified.left;
                }
                if let TSTypeName::IdentifierReference(name) = name {
                    self.symbols.extend(self.scoping.get_reference(name.reference_id()).symbol_id());
                }
            }
            _ => {}
        }
    }
}

impl<'a> Visit<'a> for Injected<'_> {
    fn visit_class(&mut self, class: &Class<'a>) {
        if !class.decorators.is_empty() {
            for member in &class.body.body {
                let ClassElement::MethodDefinition(method) = member else { continue };
                if method.kind != MethodDefinitionKind::Constructor {
                    continue;
                }
                for parameter in &method.value.params.items {
                    // `@Inject(TOKEN)` names what's injected, and the type may be only that.
                    if let (false, Some(annotation)) = (parameter.decorators.iter().any(names_token), &parameter.type_annotation) {
                        self.add(&annotation.type_annotation);
                    }
                }
            }
        }
        walk::walk_class(self, class);
    }
}

fn names_token(decorator: &Decorator) -> bool {
    let Expression::CallExpression(call) = &decorator.expression else { return false };
    call.callee.get_identifier_reference().is_some_and(|name| name.name == "Inject" || name.name == "Attribute")
}
