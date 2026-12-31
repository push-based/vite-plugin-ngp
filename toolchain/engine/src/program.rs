//! Which files of the program can declare an NgModule, for a compiler that's asked for a few files
//! of a large program: a dev server's, or Vitest's.
//!
//! To compile a directive or a pipe, the analyzer has to know which NgModule declares it, and any
//! file of the program could hold that NgModule. So for the first one it analyzes every file the
//! tsconfig's files reach, and keeps the result. Nothing else a per-file compile asks reads the
//! whole program.
//!
//! `Program` follows the same imports, but only parses each file and keeps what it names. The files
//! that import `NgModule` then become the analyzer's entry points (its `setEntryPoints`), in the
//! order the analyzer would have reached them. It finds the same NgModules in the same order, and
//! analyzes only what those files reach: nothing, in an app without NgModules. What else depends on
//! the entry points is the import graph the analyzer looks for cycles in, and it only looks from a
//! declaration in an NgModule's scope, which is a file the NgModule's file reaches.
//!
//! Everything here has to answer as the analyzer would, so it resolves with the analyzer's own
//! host, and `parse` mirrors `extract_imports` and `extract_dynamic_imports` in ng-analyze's
//! src/analyzer/imports.rs. Compare them when ngp's commit changes;
//! packages/vite-plugin-ngp/test/entry-points.test.mjs compares the outcome.

use std::collections::{HashMap, HashSet, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::SystemTime;

use futures::FutureExt;
use ng_analyze::fs::normalize_path_structural;
use ng_analyze::host::{AnalysisHost, ImportKind, LoadKind, ModuleFormat, ModuleId, ResolveRequest};
use ng_analyze::tsconfig_resolution::load_and_resolve_tsconfig;
use ng_analyze::Analyzer;
use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Expression, ImportDeclaration, ImportDeclarationSpecifier, ImportExpression, ObjectProperty,
    Statement, TSImportType,
};
use oxc_ast_visit::{walk, Visit};
use oxc_parser::Parser;
use oxc_resolver::FileSystem as _;

use crate::cached_fs::{CachedFs, Folders};
use crate::loads::Loads;
use crate::record::{self, Load, Record, Source, Specifier, Stamp};

/// The walk's file table is behind one lock: more threads than this only wait for each other.
const THREADS: usize = 8;

/// Set once nobody wants the answer any more.
pub type Closed = AtomicBool;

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
    /// The host: the last content it was sent, else the disk.
    Host,
}

#[derive(Default)]
pub struct Program {
    ids: HashMap<Arc<Path>, u32>,
    paths: Vec<Arc<Path>>,
    files: Vec<File>,
    roots: Vec<u32>,
    entry_points: Vec<u32>,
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

/// How far a scan for the modules an app loads has come.
#[derive(Default)]
pub struct Scan {
    is_verbatim: bool,
    paths: HashSet<String>,
    /// What stands before and after the star.
    patterns: Vec<(String, String)>,
    files: HashSet<u32>,
    imports: HashSet<(Arc<str>, Option<u32>, PathBuf)>,
}

impl Scan {
    /// `paths` are the names the tsconfig maps, for a bundler that follows them too.
    pub fn new(is_verbatim: bool, paths: Vec<String>) -> Self {
        let (patterns, paths): (Vec<_>, Vec<_>) = paths.into_iter().partition(|path| path.contains('*'));
        let split = |path: String| path.split_once('*').map(|(before, after)| (before.into(), after.into()));
        Self {
            is_verbatim,
            paths: paths.into_iter().collect(),
            patterns: patterns.into_iter().filter_map(split).collect(),
            ..Default::default()
        }
    }

    /// Whether an import of `name` that leads to `target` leads there for the bundler too.
    fn follows(&self, name: &str, target: &Path) -> bool {
        let is_mapped = || {
            let fits = |(before, after): &(String, String)| {
                name.len() >= before.len() + after.len() && name.starts_with(&**before) && name.ends_with(&**after)
            };
            self.paths.contains(name) || self.patterns.iter().any(fits)
        };
        let is_package = || target.components().any(|part| part.as_os_str() == "node_modules");
        name.starts_with('.') || (is_mapped() && !is_package())
    }
}

pub enum Change {
    Content(PathBuf),
    /// Created or deleted: other files' imports may now lead elsewhere.
    Existence(PathBuf),
}

impl Program {
    /// Reads the whole program from the disk, with the help of the record an earlier run left.
    /// Returns what to replace that with if it no longer says it all. None when the tsconfig can't
    /// be read, or the program is `@angular/core` itself, where a decorator needs no import from it.
    ///
    /// `fs` is what `analyzer` reads through. The caller tells `update` of the files that have
    /// other text than the disk's.
    pub fn read(
        analyzer: &Analyzer,
        tsconfig: &Path,
        fs: &CachedFs,
        record: Option<&Path>,
        closed: &Closed,
    ) -> Option<(Self, Option<Found>)> {
        let recorded = Arc::new(record.map(Record::load).unwrap_or_default());
        fs.trust(recorded.clone());
        let mut program = Self::default();
        let read = program.read_roots(analyzer, tsconfig).map(|()| {
            let start = program.roots.clone();
            program.walk(analyzer.engine().host().as_ref(), start, From::Disk { recorded: &recorded }, closed)
        });
        let (folders, listed) = fs.take();
        let stamps = read?;
        if closed.load(Ordering::Relaxed) {
            return None;
        }
        program.gather();
        program.entry_points = program.find_entry_points();
        let changed = listed
            || stamps.len() != recorded.source_count()
            || stamps.iter().any(|(_, _, is_new)| *is_new);
        let found = changed.then(|| Found {
            folders,
            sources: stamps
                .into_iter()
                .map(|(id, stamp, _)| {
                    (program.paths[id as usize].clone(), stamp, program.files[id as usize].source.clone())
                })
                .collect(),
        });
        Some((program, found))
    }

    /// The files that import `NgModule`, in the order the analyzer reaches them.
    pub fn entry_points(&self) -> impl Iterator<Item = &Path> {
        self.entry_points.iter().map(|&id| &*self.paths[id as usize])
    }

    /// The files that may have a component whose `templateUrl` is `template`: those that say so, or
    /// if none does, those where only the analyzer can tell.
    pub fn owners_of_template(&self, template: &Path) -> Vec<&Path> {
        let name = template.file_name().unwrap_or_default().to_string_lossy();
        let files = || self.paths.iter().zip(&self.files).map(|(path, file)| (&**path, &file.source.templates));
        let exact: Vec<&Path> = files()
            .filter(|(path, urls)| urls.iter().flatten().any(|url| normalize(&folder(path).join(&**url)) == template))
            .map(|(path, _)| path)
            .collect();
        if !exact.is_empty() {
            return exact;
        }
        files()
            .filter(|(_, urls)| {
                urls.iter().any(|url| url.as_ref().is_none_or(|url| url.rsplit('/').next() == Some(&name)))
            })
            .map(|(path, _)| path)
            .collect()
    }

    /// The imports by which a scan that has come to `file` goes on, each with the file it's in:
    /// those in `file`, and in every file it leads to, that `Scan::follows` can't tell the end of. None for a file that isn't in the program, or that only Vite can scan.
    pub fn scan(&self, file: &Path, scan: &mut Scan) -> Option<Vec<(&str, &Path)>> {
        let &start = self.ids.get(file)?;
        if self.files[start as usize].source.is_for_vite {
            return None;
        }
        let mut found = Vec::new();
        let mut next = vec![start];
        while let Some(id) = next.pop() {
            if !scan.files.insert(id) {
                continue;
            }
            let (path, file) = (&*self.paths[id as usize], &self.files[id as usize]);
            for (Specifier { name, load }, &import) in file.source.specifiers.iter().zip(&file.imports) {
                if *load == Load::Never || (*load == Load::IfVerbatim && !scan.is_verbatim) {
                    continue;
                }
                match import {
                    Some(import)
                        if !self.files[import as usize].source.is_for_vite
                            && scan.follows(name, &self.paths[import as usize]) =>
                    {
                        next.push(import)
                    }
                    // The same name leads elsewhere from another folder, or by another package.json.
                    _ => {
                        let from = if name.starts_with('.') { folder(path) } else { Path::new("") };
                        if scan.imports.insert((name.clone(), import, from.into())) {
                            found.push((&**name, path));
                        }
                    }
                }
            }
        }
        Some(found)
    }

    /// Follows edits `analyzer` has been told about. Whether the entry points changed.
    pub fn update(&mut self, analyzer: &Analyzer, tsconfig: &Path, changes: &[Change]) -> bool {
        let host = analyzer.engine().host().clone();
        let mut again = Vec::new();
        let mut moved = Vec::new();
        for change in changes {
            let (path, is_moved) = match change {
                Change::Content(path) => (path, false),
                Change::Existence(path) => (path, true),
            };
            if !is_source(path) {
                continue;
            }
            let path = analyzer.fs().canonicalize(path).unwrap_or_else(|_| path.clone());
            let known = self.ids.get(&*path).copied();
            again.extend(known);
            if is_moved || known.is_none() {
                moved.push(path);
            }
        }
        if !moved.is_empty() {
            self.read_roots(analyzer, tsconfig);
            self.resolve_again(host.as_ref(), &moved);
        }
        let before: Vec<_> = again
            .iter()
            .map(|&id| (id, std::mem::take(&mut self.files[id as usize])))
            .collect();
        // Those, and a new root, or a file that an import now leads to.
        let unread: Vec<u32> = (0..self.files.len() as u32).filter(|&id| !self.files[id as usize].read).collect();
        self.walk(host.as_ref(), unread, From::Host, &Closed::new(false));
        let is_same = |(id, before): &(u32, File)| {
            let now = &self.files[*id as usize];
            now.imports == before.imports && now.source.names_ng_module == before.source.names_ng_module
        };
        if moved.is_empty() && before.iter().all(is_same) {
            return false;
        }
        let entry_points = self.find_entry_points();
        let changed = entry_points != self.entry_points;
        self.entry_points = entry_points;
        changed
    }

    /// The tsconfig's files, as the analyzer takes them for its entry points.
    fn read_roots(&mut self, analyzer: &Analyzer, tsconfig: &Path) -> Option<()> {
        let config = load_and_resolve_tsconfig(tsconfig, analyzer.fs()).ok()?;
        let roots: Vec<PathBuf> = config
            .files
            .into_iter()
            .filter(|path| ModuleFormat::from_path(path).is_some_and(ModuleFormat::is_compilation_root))
            .map(|path| analyzer.fs().canonicalize(&path).unwrap_or_else(|_| normalize(&path)))
            .collect();
        // How the analyzer tells that it's compiling `@angular/core`.
        if roots.iter().any(|path| path.file_name().is_some_and(|name| name == "r3_symbols.ts")) {
            return None;
        }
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

    /// Finds again what an import leads to where a file that came or went can change the answer.
    fn resolve_again(&mut self, host: &dyn AnalysisHost, moved: &[PathBuf]) {
        let gone: HashSet<u32> = moved.iter().filter_map(|path| self.ids.get(&**path).copied()).collect();
        let names: HashSet<String> = moved.iter().flat_map(|path| names_for(path)).collect();
        // Every import of the same name from the same folder leads to the same file.
        let mut affected: HashMap<(&Path, &str), Vec<(usize, usize)>> = HashMap::new();
        for (id, file) in self.files.iter().enumerate() {
            for (at, (specifier, import)) in file.source.specifiers.iter().zip(&file.imports).enumerate() {
                let keeps = import.is_some_and(|import| {
                    !gone.contains(&import)
                        && !names.contains(last_part(&specifier.name))
                        && names_directly(&self.paths[id], &specifier.name, &self.paths[import as usize])
                });
                if !keeps {
                    affected.entry((folder(&self.paths[id]), &specifier.name)).or_default().push((id, at));
                }
            }
        }
        let affected: Vec<_> = affected.into_iter().collect();
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(THREADS);
        let paths = &self.paths;
        let found: Vec<(Vec<(usize, usize)>, Option<PathBuf>)> = std::thread::scope(|scope| {
            let parts: Vec<_> = affected
                .chunks(affected.len().div_ceil(threads).max(500))
                .map(|part| {
                    scope.spawn(move || {
                        let each = part.iter().map(|((_, specifier), imports)| {
                            (imports.clone(), resolve(host, &paths[imports[0].0], specifier))
                        });
                        each.collect::<Vec<_>>()
                    })
                })
                .collect();
            parts.into_iter().flat_map(|part| part.join().unwrap()).collect()
        });
        for (imports, path) in found {
            let target = path.map(|path| self.id(path));
            for (id, at) in imports {
                self.files[id].imports[at] = target;
            }
        }
    }

    /// Reads `start` and every file they lead to that hasn't been read. From the disk, resolves to
    /// the files whose stamp says what was read, and whether that's new to the record.
    fn walk(&mut self, host: &dyn AnalysisHost, start: Vec<u32>, from: From, closed: &Closed) -> Vec<(u32, Stamp, bool)> {
        struct State<'a> {
            program: &'a mut Program,
            queue: VecDeque<(u32, Arc<Path>)>,
            reading: usize,
            stamps: Vec<(u32, Stamp, bool)>,
            panicked: bool,
        }
        let mut queue = VecDeque::new();
        for id in start {
            let file = &mut self.files[id as usize];
            if !std::mem::replace(&mut file.read, true) {
                queue.push_back((id, self.paths[id as usize].clone()));
            }
        }
        if queue.is_empty() {
            return Vec::new();
        }
        let threads = match from {
            From::Disk { .. } => std::thread::available_parallelism().map_or(1, |n| n.get()).min(THREADS),
            From::Host => 1,
        };
        let state = Mutex::new(State { program: self, queue, reading: 0, stamps: Vec::new(), panicked: false });
        let ready = Condvar::new();
        let work = || {
            let mut allocator = Allocator::default();
            loop {
                let (id, path) = {
                    let mut state = state.lock().unwrap();
                    loop {
                        if state.panicked || closed.load(Ordering::Relaxed) {
                            state.queue.clear();
                        }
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
                let read = || {
                    let (source, stamp) = read_source(host, &path, from, &mut allocator);
                    let targets: Vec<_> =
                        source.specifiers.iter().map(|specifier| resolve(host, &path, &specifier.name)).collect();
                    (source, stamp, targets)
                };
                let Ok((source, stamp, targets)) = catch_unwind(AssertUnwindSafe(read)) else {
                    // The other threads wait for this one.
                    let mut state = state.lock().unwrap();
                    state.panicked = true;
                    state.reading -= 1;
                    drop(state);
                    ready.notify_all();
                    return;
                };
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
        let state = state.into_inner().unwrap();
        // For the caller to catch: without this file the answer could be wrong.
        assert!(!state.panicked, "reading the program panicked");
        state.stamps
    }

    /// Copies what the walk found, with each specifier once. Its threads left it a little at a time
    /// among all they needed to find it, and none of that memory could go back to the system.
    fn gather(&mut self) {
        let mut names: HashSet<Arc<str>> = HashSet::new();
        self.paths = self.paths.iter().map(|path| Arc::from(&**path)).collect();
        self.ids = self.paths.iter().cloned().zip(0..).collect();
        self.files = std::mem::take(&mut self.files)
            .into_iter()
            .map(|File { source, imports, read }| {
                let specifiers = source.specifiers.iter().map(|specifier| {
                    let name = names.get(&specifier.name).cloned().unwrap_or_else(|| {
                        let name: Arc<str> = Arc::from(&*specifier.name);
                        names.insert(name.clone());
                        name
                    });
                    Specifier { name, load: specifier.load }
                });
                let source = Source {
                    specifiers: specifiers.collect(),
                    names_ng_module: source.names_ng_module,
                    is_for_vite: source.is_for_vite,
                    templates: source.templates.clone(),
                };
                File { source: Arc::new(source), imports: imports.as_slice().to_vec(), read }
            })
            .collect();
    }

    /// Breadth first from the roots, as the analyzer lists its program.
    fn find_entry_points(&self) -> Vec<u32> {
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
        order.retain(|&id| self.files[id as usize].source.names_ng_module);
        order
    }
}

/// What an import has to lead to for the analyzer to follow it.
fn is_source(path: &Path) -> bool {
    ModuleFormat::from_path(path).is_some_and(ModuleFormat::is_ts_source)
}

/// Whether it's TypeScript that runs as it is: no declarations, CommonJS or JSX.
fn is_module(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    (name.ends_with(".ts") && !name.ends_with(".d.ts")) || (name.ends_with(".mts") && !name.ends_with(".d.mts"))
}

fn folder(path: &Path) -> &Path {
    path.parent().unwrap_or(Path::new("/"))
}

fn stem(path: &Path) -> String {
    path.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

fn last_part(specifier: &str) -> &str {
    specifier.rsplit('/').next().unwrap_or_default()
}

/// The last parts a specifier for `path` can end in, when it names the file or its folder.
fn names_for(path: &Path) -> Vec<String> {
    let stem = stem(path);
    let mut names = vec![format!("{stem}.js"), format!("{stem}.mjs"), format!("{stem}.cjs")];
    names.extend(path.file_name().map(|name| name.to_string_lossy().into_owned()));
    if stem == "index" {
        names.extend(path.parent().and_then(Path::file_name).map(|name| name.to_string_lossy().into_owned()));
        // `import '.'` and `import '..'`
        names.extend([".".into(), "..".into(), String::new()]);
    }
    names.push(stem);
    names
}

/// Whether `specifier` is the relative path of `target` from `importer`. Then only a file of the same
/// name could take its place. Otherwise a `paths` entry, a package.json or a link leads there.
fn names_directly(importer: &Path, specifier: &str, target: &Path) -> bool {
    if !specifier.starts_with('.') {
        return false;
    }
    let named = normalize(&folder(importer).join(specifier));
    let is_beside = named.parent() == target.parent()
        && names_for(target).iter().any(|name| named.file_name().is_some_and(|named| named == name.as_str()));
    is_beside || (stem(target) == "index" && target.parent() == Some(&named))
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
fn read_source(
    host: &dyn AnalysisHost,
    path: &Path,
    from: From,
    allocator: &mut Allocator,
) -> (Arc<Source>, Option<(Stamp, bool)>) {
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
    let load = || Some(host.load(&ModuleId::from_path(path), LoadKind::Module, false).now_or_never()?.ok()??.code);
    let source = load().map(|text| parse(path, &text, allocator)).unwrap_or_default();
    allocator.reset();
    (Arc::new(source), stamp.map(|stamp| (stamp, true)))
}

fn parse(path: &Path, text: &str, allocator: &Allocator) -> Source {
    let mut source = Source::default();
    let format = ModuleFormat::from_path(path).unwrap_or(ModuleFormat::Ts);
    let parsed = Parser::new(allocator, text, format.to_oxc_source_type()).parse();
    let requested = &parsed.module_record.requested_modules;

    // Each module once, where it's first named, and whether any of its imports has a value.
    let mut names: Vec<&str> = Vec::new();
    let mut values: HashSet<&str> = HashSet::new();
    let mut add = |name: &'_ str, is_value: bool| {
        // From the module record, which lives as long as `names`.
        let Some((name, _)) = requested.get_key_value(name) else { return };
        if !names.contains(&name.as_str()) {
            names.push(name.as_str());
        }
        if is_value {
            values.insert(name.as_str());
        }
    };
    for statement in &parsed.program.body {
        match statement {
            Statement::ImportDeclaration(import) => {
                source.names_ng_module |= imports_ng_module(import);
                add(import.source.value.as_str(), !is_type_only(import));
            }
            Statement::ExportFromDeclaration(export) => {
                let is_value = !export.export_kind.is_type()
                    && (export.specifiers.is_empty() || export.specifiers.iter().any(|s| !s.export_kind.is_type()));
                add(export.source.value.as_str(), is_value);
            }
            Statement::ExportAllDeclaration(export) => {
                add(export.source.value.as_str(), !export.export_kind.is_type());
            }
            _ => {}
        }
    }
    // What the statements above don't show, such as `import a = require('a')`.
    let mut others: Vec<&str> =
        requested.keys().map(|name| name.as_str()).filter(|name| !names.contains(name)).collect();
    others.sort_unstable();
    names.extend(others);
    let (values, types): (Vec<&str>, Vec<&str>) = names.into_iter().partition(|name| values.contains(name));

    let mut nested = Nested::default();
    // Most files have none of it, and every node is visited to find it.
    if text.contains("templateUrl") || may_import_in_place(text) {
        nested.visit_program(&parsed.program);
    }
    let loads = Loads::of(&parsed.program, text);
    source.is_for_vite = loads.is_for_vite || !is_module(path);
    let mut seen = HashSet::new();
    source.specifiers = values
        .into_iter()
        .chain(types)
        .map(Arc::from)
        .chain(nested.imports)
        .filter(|name: &Arc<str>| seen.insert(name.clone()))
        .map(|name| Specifier { load: loads.of_module(&name), name })
        .collect();
    source.templates = nested.templates;
    source
}

/// Whether the text could have an `import()` call or an import type: `import`, then a parenthesis,
/// or something that could stand before one: a comment, or a phase as in `import.defer()`.
pub fn may_import_in_place(text: &str) -> bool {
    text.match_indices("import").any(|(at, word)| {
        let rest = text[at + word.len()..].trim_start();
        rest.starts_with(['(', '/']) || (rest.starts_with('.') && !rest.starts_with(".meta"))
    })
}

fn normalize(path: &Path) -> PathBuf {
    normalize_path_structural(path).into_owned()
}

/// Whether a class in the file could be decorated with `@NgModule`, under any name: to the analyzer
/// the decorator counts only as an import, on its own or in a namespace.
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

/// What a file names below its statements.
#[derive(Default)]
struct Nested {
    /// Modules in `import()` calls and import types.
    imports: Vec<Arc<str>>,
    /// `templateUrl`s as written, or None for one that isn't a plain string.
    templates: Vec<Option<Arc<str>>>,
}

fn literal(expression: &Expression) -> Option<Arc<str>> {
    match expression {
        Expression::StringLiteral(string) => Some(string.value.as_str().into()),
        Expression::TemplateLiteral(template) if template.expressions.is_empty() => {
            let text = &template.quasis.first()?.value;
            Some(text.cooked.as_deref().unwrap_or(text.raw.as_str()).into())
        }
        _ => None,
    }
}

impl<'a> Visit<'a> for Nested {
    fn visit_import_expression(&mut self, import: &ImportExpression<'a>) {
        self.imports.extend(literal(&import.source));
        walk::walk_import_expression(self, import);
    }

    fn visit_ts_import_type(&mut self, import: &TSImportType<'a>) {
        self.imports.push(import.source.value.as_str().into());
        walk::walk_ts_import_type(self, import);
    }

    fn visit_object_property(&mut self, property: &ObjectProperty<'a>) {
        if property.key.static_name().is_some_and(|name| name == "templateUrl") {
            self.templates.push(literal(&property.value));
        }
        walk::walk_object_property(self, property);
    }
}
