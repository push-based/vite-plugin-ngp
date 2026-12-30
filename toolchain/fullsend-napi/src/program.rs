//! Which files of the program can declare an NgModule, for a compiler that's asked for a few files
//! of a large program: a dev server's, or Vitest's.
//!
//! To compile a directive or a pipe, the analyzer has to know which NgModule declares it, and any
//! file of the program could hold that NgModule. So for the first one it analyzes every file the
//! tsconfig's files reach, and keeps the result: 1.7 GB for 26,000 files, of which a page asks for
//! 600. Nothing else a per-file compile asks reads the whole program.
//!
//! `Program` walks the same imports, but only parses each file and keeps its specifiers. The files
//! that import `NgModule` then become the analyzer's entry points (`set_entry_points_core`), in the
//! order the analyzer would have reached them. It finds the same NgModules, and analyzes only what
//! those files reach: nothing, in an app without NgModules. `update` follows each edit.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::SystemTime;

use futures::FutureExt;
use ng_analyze::host::{AnalysisHost, ImportKind, LoadKind, ModuleFormat, ModuleId, ResolveRequest};
use ng_analyze::tsconfig_resolution::load_and_resolve_tsconfig;
use ng_analyze::Analyzer;
use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Expression, ImportDeclaration, ImportDeclarationSpecifier, ImportExpression, ObjectProperty, Statement,
    TSImportType,
};
use oxc_ast_visit::{walk, Visit};
use oxc_parser::Parser;
use oxc_resolver::FileSystem;

use crate::cached_fs::{CachedFs, Folders};
use crate::record::{self, Record, Source, Stamp};

/// The analyzer's file table is behind one lock, and so is the walk's: more threads than this only
/// wait for each other.
const THREADS: usize = 8;

#[derive(Default)]
struct File {
    source: Arc<Source>,
    /// The TypeScript source each specifier leads to, if it does.
    imports: Vec<Option<u32>>,
    read: bool,
}

/// Where a file's text comes from.
#[derive(Clone, Copy)]
enum From<'a> {
    /// The disk, unless the file is as it was when it was recorded.
    Disk { recorded: &'a Record },
    /// The analyzer: the last content it was sent, else the disk.
    Analyzer,
}

#[derive(Default)]
pub struct Program {
    ids: HashMap<Arc<Path>, u32>,
    paths: Vec<Arc<Path>>,
    files: Vec<File>,
    roots: Vec<u32>,
    entry_points: Vec<PathBuf>,
}

/// What the walk read, for the record.
pub struct Found {
    folders: Folders,
    sources: Vec<(Arc<Path>, Stamp, Arc<Source>)>,
}

impl Found {
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let folders = self.folders.iter().filter_map(|(path, folder)| {
            let (stamp, entries) = folder.as_ref()?.recorded()?;
            Some((path.as_path(), stamp, entries))
        });
        let sources = self.sources.iter().map(|(path, stamp, source)| (&**path, *stamp, &**source));
        record::save(path, folders.collect(), sources.collect())
    }
}

pub enum Change {
    Content(PathBuf),
    /// Created or deleted: other files' imports may now lead elsewhere.
    Existence(PathBuf),
}

impl Program {
    /// Reads the whole program. None when the tsconfig can't be read.
    pub fn read(analyzer: &Analyzer, tsconfig: &Path) -> Option<Self> {
        let mut program = Self::default();
        program.read_roots(analyzer, tsconfig)?;
        program.walk(analyzer.engine().host().as_ref(), program.roots.clone(), From::Analyzer);
        program.gather();
        program.entry_points = program.find_entry_points();
        Some(program)
    }

    /// The same from the disk, with the help of the record an earlier run left, and what to replace
    /// that with if it no longer says it all. `fs` is what the analyzer reads through, and forgets
    /// it all. The caller tells `update` of the files the analyzer has other text for.
    pub fn read_disk(analyzer: &Analyzer, tsconfig: &Path, fs: &CachedFs, record: &Path) -> Option<(Self, Option<Found>)> {
        let recorded = Arc::new(Record::load(record));
        fs.trust(recorded.clone());
        let mut program = Self::default();
        let read = program.read_roots(analyzer, tsconfig).map(|()| {
            program.walk(analyzer.engine().host().as_ref(), program.roots.clone(), From::Disk { recorded: &recorded })
        });
        let (folders, listed) = fs.take();
        let stamps = read?;
        program.gather();
        program.entry_points = program.find_entry_points();
        let changed = listed || stamps.len() != recorded.source_count() || stamps.iter().any(|(_, _, is_new)| *is_new);
        let found = changed.then(|| Found {
            folders,
            sources: stamps
                .into_iter()
                .map(|(id, stamp, _)| (program.paths[id as usize].clone(), stamp, program.files[id as usize].source.clone()))
                .collect(),
        });
        Some((program, found))
    }

    /// The files that import `NgModule`, in the order the analyzer reaches them.
    pub fn entry_points(&self) -> &[PathBuf] {
        &self.entry_points
    }

    /// A file with a component whose `templateUrl` is `template`.
    pub fn owner_of_template(&self, template: &Path) -> Option<&Path> {
        let owner = self.files.iter().position(|file| file.source.templates.iter().any(|path| path == template))?;
        Some(&self.paths[owner])
    }

    /// Follows edits the analyzer has been told about. Whether the entry points changed.
    pub fn update(&mut self, analyzer: &Analyzer, tsconfig: &Path, changes: &[Change]) -> bool {
        let host = analyzer.engine().host().clone();
        let canonical = |path: &Path| analyzer.fs().canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let mut again = Vec::new();
        let mut appeared = Vec::new();
        for change in changes {
            let (path, moved) = match change {
                Change::Content(path) => (path, false),
                Change::Existence(path) => (path, true),
            };
            if path.extension().is_some_and(|extension| extension == "json") {
                // A tsconfig's `paths` or a package.json can lead any import elsewhere.
                let Some(program) = Self::read(analyzer, tsconfig) else { return false };
                let before = std::mem::replace(self, program);
                return before.entry_points != self.entry_points;
            }
            if !is_source(path) {
                continue;
            }
            let path = canonical(path);
            let known = self.ids.get(&*path).copied();
            again.extend(known);
            if moved || known.is_none() {
                appeared.push(path);
            }
        }
        if !appeared.is_empty() {
            self.read_roots(analyzer, tsconfig);
            self.resolve_again(host.as_ref(), &appeared);
        }
        for &id in &again {
            self.files[id as usize].read = false;
        }
        // A new root, or a file that a resolved import now leads to.
        let unread = (0..self.files.len() as u32).filter(|&id| !self.files[id as usize].read).collect();
        self.walk(host.as_ref(), unread, From::Analyzer);
        let entry_points = self.find_entry_points();
        let changed = entry_points != self.entry_points;
        self.entry_points = entry_points;
        changed
    }

    /// The tsconfig's sources, as the analyzer takes them.
    fn read_roots(&mut self, analyzer: &Analyzer, tsconfig: &Path) -> Option<()> {
        let config = load_and_resolve_tsconfig(tsconfig, analyzer.fs()).ok()?;
        let roots: Vec<PathBuf> = config
            .files
            .into_iter()
            .filter(|path| is_source(path))
            .map(|path| analyzer.fs().canonicalize(&path).unwrap_or(path))
            .collect();
        self.roots = roots.into_iter().map(|path| self.id(path)).collect();
        Some(())
    }

    fn id(&mut self, path: PathBuf) -> u32 {
        if let Some(&id) = self.ids.get(&*path) {
            return id;
        }
        let path: Arc<Path> = path.into();
        let id = self.files.len() as u32;
        self.ids.insert(path.clone(), id);
        self.paths.push(path);
        self.files.push(File::default());
        id
    }

    /// Finds again what an import leads to where a file that came or went can change the answer: it
    /// led to that file, or to none, or it could mean that file by its name.
    fn resolve_again(&mut self, host: &dyn AnalysisHost, appeared: &[PathBuf]) {
        let moved: HashSet<u32> = appeared.iter().filter_map(|path| self.ids.get(&**path).copied()).collect();
        let names: HashSet<String> = appeared.iter().flat_map(|path| names_for(path)).collect();
        let has_index = appeared.iter().any(|path| stem(path) == "index");
        let mut found = Vec::new();
        for (id, file) in self.files.iter().enumerate() {
            for (at, (specifier, import)) in file.source.specifiers.iter().zip(&file.imports).enumerate() {
                let last = specifier.rsplit('/').next().unwrap_or_default();
                let affected = import.is_none_or(|import| moved.contains(&import))
                    || names.contains(last)
                    // A path alias names a folder's index under any name.
                    || (has_index && !specifier.starts_with('.'));
                if affected {
                    found.push((id, at, resolve(host, &self.paths[id], specifier)));
                }
            }
        }
        for (id, at, path) in found {
            self.files[id].imports[at] = path.map(|path| self.id(path));
        }
    }

    /// Reads `start` and every file they lead to that hasn't been read. From the disk, resolves to the
    /// files whose stamp says what was read, and whether that's new to the record.
    fn walk(&mut self, host: &dyn AnalysisHost, start: Vec<u32>, from: From) -> Vec<(u32, Stamp, bool)> {
        struct State<'a> {
            program: &'a mut Program,
            queue: VecDeque<(u32, Arc<Path>)>,
            reading: usize,
            stamps: Vec<(u32, Stamp, bool)>,
        }
        let mut queue = VecDeque::new();
        for id in start {
            let file = &mut self.files[id as usize];
            if !std::mem::replace(&mut file.read, true) {
                queue.push_back((id, self.paths[id as usize].clone()));
            }
        }
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(THREADS).min(1 + queue.len() * 8);
        let state = Mutex::new(State { program: self, queue, reading: 0, stamps: Vec::new() });
        let ready = Condvar::new();
        let work = || {
            let mut allocator = Allocator::default();
            loop {
                let (id, path) = {
                    let mut state = state.lock().unwrap();
                    loop {
                        if let Some(next) = state.queue.pop_front() {
                            state.reading += 1;
                            break next;
                        }
                        if state.reading == 0 {
                            return;
                        }
                        state = ready.wait(state).unwrap();
                    }
                };
                let (source, stamp) = read_source(host, &path, from, &mut allocator);
                let targets: Vec<_> = source.specifiers.iter().map(|specifier| resolve(host, &path, specifier)).collect();
                let mut file = File { source, imports: Vec::with_capacity(targets.len()), read: true };
                let mut state = state.lock().unwrap();
                state.stamps.extend(stamp.map(|(stamp, is_new)| (id, stamp, is_new)));
                for target in targets {
                    let target = target.map(|path| state.program.id(path));
                    file.imports.push(target);
                    if let Some(target) = target {
                        if !std::mem::replace(&mut state.program.files[target as usize].read, true) {
                            let path = state.program.paths[target as usize].clone();
                            state.queue.push_back((target, path));
                        }
                    }
                }
                state.program.files[id as usize] = file;
                state.reading -= 1;
                drop(state);
                ready.notify_all();
            }
        };
        if threads == 1 {
            work();
        } else {
            std::thread::scope(|scope| {
                for _ in 0..threads {
                    scope.spawn(&work);
                }
            });
        }
        state.into_inner().unwrap().stamps
    }

    /// Copies what the walk found, with each specifier once. Eight threads left it a little at a time
    /// among all they needed to find it, and none of that memory could go back to the system: 200 MB
    /// for 29,000 files.
    fn gather(&mut self) {
        let mut names: HashSet<Arc<str>> = HashSet::new();
        self.paths = self.paths.iter().map(|path| Arc::from(&**path)).collect();
        self.ids = self.paths.iter().cloned().zip(0..).collect();
        self.files = std::mem::take(&mut self.files)
            .into_iter()
            .map(|File { source, imports, read }| {
                let specifiers = source.specifiers.iter().map(|specifier| {
                    if let Some(name) = names.get(&**specifier) {
                        return name.clone();
                    }
                    let name: Arc<str> = Arc::from(&**specifier);
                    names.insert(name.clone());
                    name
                });
                let source = Source {
                    specifiers: specifiers.collect(),
                    templates: source.templates.clone(),
                    names_ng_module: source.names_ng_module,
                };
                File { source: Arc::new(source), imports: imports.as_slice().to_vec(), read }
            })
            .collect();
    }

    /// Breadth first from the roots, as the analyzer lists its program.
    fn find_entry_points(&self) -> Vec<PathBuf> {
        let mut seen = vec![false; self.files.len()];
        let mut order: Vec<u32> = Vec::new();
        let mut add = |order: &mut Vec<u32>, id: u32| {
            if !std::mem::replace(&mut seen[id as usize], true) {
                order.push(id);
            }
        };
        for &root in &self.roots {
            add(&mut order, root);
        }
        let mut next = 0;
        while let Some(&id) = order.get(next) {
            for &import in self.files[id as usize].imports.iter().flatten() {
                add(&mut order, import);
            }
            next += 1;
        }
        order
            .into_iter()
            .filter(|&id| self.files[id as usize].source.names_ng_module)
            .map(|id| self.paths[id as usize].to_path_buf())
            .collect()
    }
}

fn is_source(path: &Path) -> bool {
    ModuleFormat::from_path(path).is_some_and(ModuleFormat::is_ts_source)
}

fn stem(path: &Path) -> String {
    path.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

/// The last parts a specifier for `path` can end in.
fn names_for(path: &Path) -> Vec<String> {
    let mut names = vec![stem(path), format!("{}.js", stem(path))];
    names.extend(path.file_name().map(|name| name.to_string_lossy().into_owned()));
    if stem(path) == "index" {
        names.extend(path.parent().and_then(Path::file_name).map(|name| name.to_string_lossy().into_owned()));
        // `import '.'` and `import '..'`
        names.extend([".".into(), "..".into(), String::new()]);
    }
    names
}

/// The TypeScript source a specifier leads to. The analyzer's own resolver, which answers at once.
fn resolve(host: &dyn AnalysisHost, importer: &Path, specifier: &str) -> Option<PathBuf> {
    // The kind makes no difference to a host that reads the disk.
    let request = ResolveRequest::new(ModuleId::from_path(importer), specifier, ImportKind::Static);
    let module = host.resolve(request).now_or_never()?.ok()??;
    let path = PathBuf::from(module.id.as_str());
    (!module.external && is_source(&path)).then_some(path)
}

/// What `path` names. From the disk, also its stamp, unless a change since could have the same one,
/// and whether that's new to the record.
fn read_source(host: &dyn AnalysisHost, path: &Path, from: From, allocator: &mut Allocator) -> (Arc<Source>, Option<(Stamp, bool)>) {
    let mut stamp = None;
    if let From::Disk { recorded } = from {
        let now = SystemTime::now();
        stamp = Stamp::of(path);
        if let (Some(stamp), Some((then, source))) = (stamp, recorded.source(path)) {
            if stamp == then {
                return (Arc::new(source), Some((stamp, false)));
            }
        }
        stamp = stamp.filter(|stamp| stamp.is_settled(now));
    }
    let text = match from {
        From::Disk { .. } => std::fs::read_to_string(path).ok().map(Into::into),
        From::Analyzer => None,
    };
    let text = text.or_else(|| {
        // What isn't text on disk may be to the analyzer, and that isn't recorded.
        stamp = None;
        Some(host.load(&ModuleId::from_path(path), LoadKind::Module, false).now_or_never()?.ok()??.code)
    });
    let source = text.map(|text| parse(path, &text, allocator)).unwrap_or_default();
    allocator.reset();
    (Arc::new(source), stamp.map(|stamp| (stamp, true)))
}

fn parse(path: &Path, text: &str, allocator: &Allocator) -> Source {
    let mut source = Source::default();
    let format = ModuleFormat::from_path(path).unwrap_or(ModuleFormat::Ts);
    let parsed = Parser::new(allocator, text, format.to_oxc_source_type()).parse();

    let mut names = Names::default();
    for statement in &parsed.program.body {
        match statement {
            Statement::ImportDeclaration(import) => {
                source.names_ng_module |= imports_ng_module(import);
                let list = if is_type_only(import) { &mut names.types } else { &mut names.values };
                list.push(import.source.value.as_str().into());
            }
            Statement::ExportFromDeclaration(export) => {
                let is_value = !export.export_kind.is_type()
                    && (export.specifiers.is_empty() || export.specifiers.iter().any(|s| !s.export_kind.is_type()));
                let list = if is_value { &mut names.values } else { &mut names.types };
                list.push(export.source.value.as_str().into());
            }
            Statement::ExportAllDeclaration(export) => {
                let list = if export.export_kind.is_type() { &mut names.types } else { &mut names.values };
                list.push(export.source.value.as_str().into());
            }
            _ => {}
        }
    }
    // What the statements above don't show, such as `import a = require('a')`.
    let mut others: Vec<&str> = parsed.module_record.requested_modules.keys().map(|name| name.as_str()).collect();
    others.sort_unstable();
    names.types.extend(others.into_iter().map(Arc::from));
    // Most files have neither, and every node is visited to find them.
    if text.contains("import(") || text.contains("templateUrl") || text.contains("import (") {
        names.visit_program(&parsed.program);
    }

    let mut seen = HashSet::new();
    source.specifiers = names
        .values
        .into_iter()
        .chain(names.types)
        .chain(names.dynamic)
        .filter(|name| seen.insert(name.clone()))
        .collect();
    let folder = path.parent().unwrap_or(Path::new("/"));
    source.templates = names.templates.iter().map(|url| normalize(&folder.join(url))).collect();
    source
}

fn normalize(path: &Path) -> PathBuf {
    ng_analyze::fs::normalize_path_structural(path).into_owned()
}

/// Whether a class in the file could be decorated with `@NgModule`, under any name: the decorator
/// counts only as an import, on its own or in a namespace.
fn imports_ng_module(import: &ImportDeclaration) -> bool {
    import.specifiers.iter().flatten().any(|specifier| match specifier {
        ImportDeclarationSpecifier::ImportSpecifier(named) => named.imported.name() == "NgModule",
        ImportDeclarationSpecifier::ImportNamespaceSpecifier(_) => import.source.value == "@angular/core",
        ImportDeclarationSpecifier::ImportDefaultSpecifier(_) => false,
    })
}

/// As the analyzer has it: it puts these after the others.
fn is_type_only(import: &ImportDeclaration) -> bool {
    if import.import_kind.is_type() {
        return true;
    }
    let Some(specifiers) = &import.specifiers else { return false };
    let mut named = specifiers
        .iter()
        .filter_map(|specifier| match specifier {
            ImportDeclarationSpecifier::ImportSpecifier(named) => Some(named.import_kind.is_type()),
            _ => None,
        })
        .peekable();
    specifiers.is_empty() || (named.peek().is_some() && named.all(|is_type| is_type))
}

#[derive(Default)]
struct Names {
    values: Vec<Arc<str>>,
    types: Vec<Arc<str>>,
    dynamic: Vec<Arc<str>>,
    templates: Vec<String>,
}

fn literal(expression: &Expression) -> Option<String> {
    match expression {
        Expression::StringLiteral(string) => Some(string.value.to_string()),
        Expression::TemplateLiteral(template) => template.single_quasi().map(|text| text.to_string()),
        _ => None,
    }
}

impl<'a> Visit<'a> for Names {
    fn visit_import_expression(&mut self, import: &ImportExpression<'a>) {
        self.dynamic.extend(literal(&import.source).map(Arc::from));
        walk::walk_import_expression(self, import);
    }

    fn visit_ts_import_type(&mut self, import: &TSImportType<'a>) {
        self.dynamic.push(import.source.value.as_str().into());
        walk::walk_ts_import_type(self, import);
    }

    fn visit_object_property(&mut self, property: &ObjectProperty<'a>) {
        if property.key.static_name().is_some_and(|name| name == "templateUrl") {
            self.templates.extend(literal(&property.value));
        }
        walk::walk_object_property(self, property);
    }
}
