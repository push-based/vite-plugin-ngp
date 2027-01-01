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

use std::borrow::Cow;
use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{BuildHasher, RandomState};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::SystemTime;

use futures::FutureExt;
use hashbrown::hash_table::{Entry, HashTable};
use ng_analyze::fs::normalize_path_structural;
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
use oxc_resolver::FileSystem as _;

use crate::cached_fs::{Asked, CachedFs, Folders};
use crate::closures::{closure, has_other_slots, hash, in_parallel, read_slots, seen, slots_of, Contexts, Graph, Node, Slots};
use crate::loads::Loads;
use crate::outline::outline;
use crate::record::{self, Linked, Load, Name, Record, Source, Stamp, NONE};

/// The walk's file table is behind one lock: more threads than this only wait for each other.
const THREADS: usize = 8;

/// Set once nobody wants the answer any more.
pub type Closed = AtomicBool;

#[derive(Clone, Default)]
struct File {
    /// Its part of `Program::links`: where that starts, and how many.
    links: (u32, u32),
    /// Its `templateUrl`s, as written.
    templates: Box<[Box<str>]>,
    /// See `Source`.
    hash: u128,
    outline: u128,
    names_ng_module: bool,
    /// See `Source::may_be_declared`.
    may_be_declared: bool,
    /// See `Source::is_for_vite`.
    is_for_vite: bool,
    read: bool,
}

/// A module the file names.
#[derive(Clone, Copy, PartialEq)]
struct Link {
    /// The specifier, in `names`.
    name: Name,
    /// The file it leads to, or `NONE`.
    target: u32,
}

/// Where a file's text comes from.
#[derive(Clone, Copy)]
enum From<'a> {
    /// The disk, unless the file is as it was when it was recorded.
    Disk { recorded: &'a Record },
    /// The host: the last content it was sent, else the disk. With where the imports of an edited
    /// file are known to lead.
    Host { known: &'a Targets },
}

/// By file, and by specifier.
type Targets = HashMap<u32, HashMap<Box<str>, PathBuf>>;

impl From<'_> {
    fn target(self, file: u32, specifier: &str) -> Option<PathBuf> {
        let Self::Host { known } = self else { return None };
        known.get(&file)?.get(specifier).cloned()
    }
}

/// Texts, each once, by their place. A large program has 29,000 paths, so it matters that nothing
/// else holds them, and that they aren't 29,000 allocations.
#[derive(Clone, Default)]
struct Texts {
    /// All of them, one after the other.
    all: String,
    /// Where each ends.
    ends: Vec<u32>,
    places: HashTable<u32>,
    state: RandomState,
}

impl Texts {
    fn len(&self) -> usize {
        self.ends.len()
    }

    fn get(&self, place: u32) -> &str {
        nth(&self.all, &self.ends, place)
    }

    fn iter(&self) -> impl Iterator<Item = &str> {
        (0..self.len() as u32).map(|place| self.get(place))
    }

    fn find(&self, text: &str) -> Option<u32> {
        self.places.find(self.state.hash_one(text), |&place| self.get(place) == text).copied()
    }

    /// Its place, and whether it's new.
    fn place(&mut self, text: &str) -> (u32, bool) {
        let Self { all, ends, places, state } = self;
        let entry = places.entry(
            state.hash_one(text),
            |&place| nth(all, ends, place) == text,
            |&place| state.hash_one(nth(all, ends, place)),
        );
        match entry {
            Entry::Occupied(known) => (*known.get(), false),
            Entry::Vacant(entry) => {
                let place = ends.len() as u32;
                entry.insert(place);
                all.push_str(text);
                ends.push(all.len() as u32);
                (place, true)
            }
        }
    }

    /// With no room to spare: a program seldom gets more.
    fn of<'a>(texts: impl ExactSizeIterator<Item = &'a str> + Clone) -> Self {
        let mut all = Self {
            all: String::with_capacity(texts.clone().map(str::len).sum()),
            ends: Vec::with_capacity(texts.len()),
            places: HashTable::with_capacity(texts.len()),
            state: RandomState::default(),
        };
        for text in texts {
            all.place(text);
        }
        all
    }
}

fn nth<'a>(all: &'a str, ends: &[u32], place: u32) -> &'a str {
    let place = place as usize;
    let start = if place == 0 { 0 } else { ends[place - 1] };
    &all[start as usize..ends[place] as usize]
}

#[derive(Clone, Default)]
pub struct Program {
    paths: Texts,
    /// By the place of their path.
    files: Vec<File>,
    /// Every file's, in one list. A file that's read again gets a new part, and its old one stays.
    links: Vec<Link>,
    /// Every specifier.
    names: Texts,
    roots: Vec<u32>,
    entry_points: Vec<u32>,
    closures: Closures,
    /// Set until `complete`: a library's files that an import leads to aren't read.
    is_partial: bool,
    /// When reading it began.
    since: Option<SystemTime>,
    mapped: Mapped,
}

/// What `closures` found, and what edits have made of it since.
#[derive(Clone, Default)]
struct Closures {
    /// Of each file's path.
    paths: Vec<u128>,
    /// What others see of each file.
    seen: Vec<u128>,
    contexts: Contexts,
    /// The files that others see another way since these were made.
    reshaped: Vec<u32>,
    /// One of those leads elsewhere, or declares or can be declared where it couldn't.
    is_regraphed: bool,
    /// Each file's context, and the hash of its text, as they were in the last `closures`.
    before: Vec<(u128, u128)>,
    /// Of every template.
    slots: Slots,
}

/// What `read` leaves for `complete`.
pub struct Rest {
    key: String,
    recorded: Arc<Record>,
    stamps: Vec<(u32, Option<Stamp>)>,
}

/// What the walk read, for the record.
pub struct Found {
    key: String,
    program: Program,
    folders: Folders,
    asked: Asked,
    stamps: Vec<(u32, Option<Stamp>)>,
}

impl Found {
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let Self { key, program, folders, asked, stamps } = self;
        let mut stamp_of = vec![None; program.files.len()];
        stamps.iter().for_each(|&(id, stamp)| stamp_of[id as usize] = stamp);
        let sources = program.files.iter().zip(program.paths.iter()).zip(stamp_of).map(|((file, path), stamp)| {
            let links = program.links_of(file).iter().map(|link| (link.name, link.target)).collect();
            let File { hash, outline, names_ng_module, may_be_declared, is_for_vite, .. } = *file;
            let templates = file.templates.to_vec();
            (path, stamp, Linked { hash, outline, names_ng_module, may_be_declared, is_for_vite, links, templates })
        });
        let known = folders.iter().filter_map(|(path, folder)| {
            let (stamp, asked, entries) = folder.as_ref()?.recorded();
            Some((Path::new(path), stamp, asked, entries))
        });
        let contents = record::Contents {
            key,
            folders: known.collect(),
            absent: folders.iter().filter(|(_, folder)| folder.is_none()).map(|(path, _)| Path::new(path)).collect(),
            asks: asked.iter().map(|((ask, path), answer)| (*ask, path.as_path(), &**answer)).collect(),
            names: program.names.iter().collect(),
            sources: sources.collect(),
            roots: &program.roots,
        };
        record::save(path, contents)
    }
}

/// The names a tsconfig maps.
#[derive(Clone, Default)]
struct Mapped {
    names: HashSet<String>,
    /// What stands before and after the star.
    patterns: Vec<(String, String)>,
}

impl Mapped {
    fn new(paths: impl IntoIterator<Item = String>) -> Self {
        let (patterns, names): (Vec<_>, Vec<_>) = paths.into_iter().partition(|path| path.contains('*'));
        let split = |path: String| path.split_once('*').map(|(before, after)| (before.into(), after.into()));
        Self { names: names.into_iter().collect(), patterns: patterns.into_iter().filter_map(split).collect() }
    }

    fn has(&self, name: &str) -> bool {
        let fits = |(before, after): &(String, String)| {
            name.len() >= before.len() + after.len() && name.starts_with(&**before) && name.ends_with(&**after)
        };
        self.names.contains(name) || self.patterns.iter().any(fits)
    }
}

/// How far a scan for the modules an app loads has come.
#[derive(Default)]
pub struct Scan {
    is_verbatim: bool,
    mapped: Mapped,
    files: HashSet<u32>,
    imports: HashSet<(u32, u32, PathBuf)>,
}

impl Scan {
    /// `paths` are the names the tsconfig maps, for a bundler that follows them too.
    pub fn new(is_verbatim: bool, paths: Vec<String>) -> Self {
        Self { is_verbatim, mapped: Mapped::new(paths), ..Default::default() }
    }

    /// Whether an import of `name` that leads to `target` leads there for the bundler too.
    fn follows(&self, name: &str, target: &Path) -> bool {
        name.starts_with('.') || (self.mapped.has(name) && !is_package(target))
    }
}

pub enum Change {
    Content(PathBuf),
    /// Created or deleted: other files' imports may now lead elsewhere.
    Existence(PathBuf),
}

/// In place of a `templateUrl` that isn't a plain string.
const UNKNOWN_TEMPLATE: &str = "";

/// More changed sources than this, and the record is made anew: each start would read them again.
const MOST_CHANGES: usize = 200;

/// A module of the app's, and not a declaration.
fn is_ours(path: &str) -> bool {
    (is_module(Path::new(path)) || path.ends_with(".cts")) && !path.contains("/node_modules/") && !path.ends_with(".d.cts")
}

impl Program {
    /// Reads the whole program from the disk, with the help of the record an earlier run left.
    /// Returns what to replace that with if it's no longer good. None when the tsconfig can't be read,
    /// or the program is `@angular/core` itself, where a decorator needs no import from it.
    ///
    /// `fs` is what `analyzer` reads through, made with `noting`, and it forgets everything. `key` is
    /// what else the program depends on. The caller tells `update` of the files that have other text
    /// than the disk's.
    pub fn read(
        analyzer: &Analyzer,
        tsconfig: &Path,
        fs: &CachedFs,
        record: Option<&Path>,
        key: String,
        is_partial: bool,
        closed: &Closed,
    ) -> Option<(Self, Option<Rest>)> {
        let since = Some(SystemTime::now());
        let recorded = Arc::new(record.map(Record::load).unwrap_or_default());
        fs.trust(recorded.clone());
        if let Some(program) = Self::restore(analyzer, tsconfig, &recorded, &key, closed) {
            fs.take();
            return (!closed.load(Ordering::Relaxed)).then_some((Self { since, ..program }, None));
        }
        let mut program = Self { is_partial, since, ..Self::default() };
        let roots = program.read_roots(analyzer, tsconfig)?;
        program.roots = roots.clone();
        let stamps = program.walk(analyzer.engine().host().as_ref(), roots, From::Disk { recorded: &recorded }, closed);
        if closed.load(Ordering::Relaxed) {
            return None;
        }
        if is_partial {
            program.gather();
        }
        program.entry_points = program.find_entry_points();
        Some((program, Some(Rest { key, recorded, stamps })))
    }

    /// Reads what a library's files say, for the closures. Returns what to record: nothing once an
    /// edit has made `fs` forget what it was asked.
    pub fn complete(&mut self, analyzer: &Analyzer, fs: &CachedFs, rest: Rest, closed: &Closed) -> Option<Found> {
        self.is_partial = false;
        let unread = (0..).zip(&self.files).filter(|(_, file)| !file.read).map(|(id, _)| id).collect();
        let Rest { key, recorded, mut stamps } = rest;
        stamps.extend(self.walk(analyzer.engine().host().as_ref(), unread, From::Disk { recorded: &recorded }, closed));
        let known = fs.take();
        if closed.load(Ordering::Relaxed) {
            return None;
        }
        self.gather();
        known.map(|(folders, asked)| Found { key, program: self.clone(), folders, asked, stamps })
    }

    /// The program as it was recorded, with the sources read again that have changed. None when
    /// anything else has, or too many.
    fn restore(analyzer: &Analyzer, tsconfig: &Path, recorded: &Record, key: &str, closed: &Closed) -> Option<Self> {
        let (program, changes) = std::thread::scope(|scope| {
            let changes = scope.spawn(|| recorded.changes(MOST_CHANGES));
            let program = || {
                let (roots, names, sources) = recorded.program(key)?;
                let mut program = Self {
                    paths: Texts::of(sources.iter().map(|(path, _)| *path)),
                    files: Vec::with_capacity(sources.len()),
                    links: Vec::with_capacity(sources.iter().map(|(_, source)| source.links.len()).sum()),
                    names: Texts::of(names.into_iter()),
                    roots,
                    ..Self::default()
                };
                for (_, source) in sources {
                    let links = program.add_links(source.links.into_iter().map(|(name, target)| Link { name, target }));
                    let Linked { hash, outline, names_ng_module, may_be_declared, is_for_vite, templates, .. } = source;
                    let templates = templates.into();
                    program.files.push(File { links, templates, hash, outline, names_ng_module, may_be_declared, is_for_vite, read: true });
                }
                // A text that's there twice would move all that follow.
                let is_whole = program.paths.len() == program.files.len();
                (is_whole && program.read_roots(analyzer, tsconfig)? == program.roots).then_some(program)
            };
            let program = program();
            (program, changes.join().ok().flatten())
        });
        let (mut program, changes) = (program?, changes?);
        for &id in &changes {
            program.files[id as usize].read = false;
        }
        program.walk(analyzer.engine().host().as_ref(), changes, From::Disk { recorded }, closed);
        program.entry_points = program.find_entry_points();
        Some(program)
    }

    /// The files that import `NgModule`, in the order the analyzer reaches them.
    pub fn entry_points(&self) -> impl Iterator<Item = &Path> {
        self.entry_points.iter().map(|&id| self.path(id))
    }

    /// The files that may have a component whose `templateUrl` is `template`: those that say so, or
    /// if none does, those where only the analyzer can tell.
    pub fn owners_of_template(&self, template: &Path) -> Vec<&Path> {
        let name = template.file_name().unwrap_or_default().to_string_lossy();
        let may_be = |url: &str| url == UNKNOWN_TEMPLATE || url.rsplit('/').next() == Some(&name);
        let files = (0..).zip(&self.files).map(|(id, file)| (self.path(id), &file.templates));
        let possible: Vec<_> = files.filter(|(_, urls)| urls.iter().any(|url| may_be(url))).collect();
        let says_so = |path: &Path, urls: &[Box<str>]| urls.iter().any(|url| normalize(&folder(path).join(&**url)) == template);
        let exact: Vec<&Path> = possible.iter().filter(|(path, urls)| says_so(path, urls)).map(|(path, _)| *path).collect();
        if exact.is_empty() {
            return possible.into_iter().map(|(path, _)| path).collect();
        }
        exact
    }

    /// The imports by which a scan that has come to `file` goes on, each with the file it's in:
    /// those in `file`, and in every file it leads to, that `Scan::follows` can't tell the end of.
    /// None for a file that isn't in the program, or that only Vite can scan.
    pub fn scan(&self, file: &str, scan: &mut Scan) -> Option<Vec<(&str, &Path)>> {
        let start = self.paths.find(file)?;
        // What isn't read yet is no module.
        let is_for_vite = |file: &File| !file.read || file.is_for_vite;
        if is_for_vite(&self.files[start as usize]) {
            return None;
        }
        let mut found = Vec::new();
        let mut next = vec![start];
        while let Some(id) = next.pop() {
            if !scan.files.insert(id) {
                continue;
            }
            let path = self.path(id);
            for Link { name, target } in self.links_of(&self.files[id as usize]) {
                if name.load() == Load::Never || (name.load() == Load::IfVerbatim && !scan.is_verbatim) {
                    continue;
                }
                let text = self.names.get(name.place());
                if *target != NONE && !is_for_vite(&self.files[*target as usize]) && scan.follows(text, self.path(*target)) {
                    next.push(*target);
                    continue;
                }
                // The same name leads elsewhere from another folder, or by another package.json.
                let from = if text.starts_with('.') { folder(path) } else { Path::new("") };
                if scan.imports.insert((name.place(), *target, from.into())) {
                    found.push((text, path));
                }
            }
        }
        Some(found)
    }

    /// Reads `files` too, and what they lead to. For files that are checked but that nothing in the
    /// program imports: they don't become entry points.
    pub fn include(&mut self, analyzer: &Analyzer, files: &[String]) {
        let ids = files.iter().map(|file| self.id(Path::new(file))).collect();
        self.walk(analyzer.engine().host().as_ref(), ids, From::Disk { recorded: &Record::default() }, &Closed::new(false));
    }

    /// Each module that isn't a package's, with its closure (closures.rs), and whether the tsconfig's
    /// files lead to it.
    pub fn closures(&mut self) -> Vec<(&str, u128, bool)> {
        let mut slots = std::mem::take(&mut self.closures.slots);
        let paths: Vec<_> = self.paths.iter().collect();
        let paths = in_parallel(&paths, |path| hash(path.as_bytes()));
        let nodes: Vec<_> = (0..self.files.len() as u32).map(|id| self.node(id)).collect();
        let found = slots_of(nodes.iter().flat_map(|node| node.templates.iter().flatten()).map(PathBuf::as_path).collect(), &mut slots);
        let seen = in_parallel(&nodes, |node| seen(node, &paths, |template| *found.get(template)?));
        let contexts = Contexts::new(&seen, self.graph());
        let before = contexts.all.iter().zip(&self.files).map(|(&context, file)| (context, file.hash)).collect();
        self.closures = Closures { paths, seen, contexts, reshaped: Vec::new(), is_regraphed: false, before, slots };
        let all = (0..).zip(self.paths.iter()).zip(self.is_reached());
        all.filter(|((_, path), _)| is_ours(path)).map(|((id, path), reached)| (path, self.closure(id), reached)).collect()
    }

    /// Those that are another than in the last `closures`. It takes the edits' word for what changed.
    /// None when it takes another look at every file: one came or went, or a template has other slots.
    pub fn changed_closures(&mut self) -> Option<Vec<(&str, u128)>> {
        if self.closures.contexts.all.is_empty() || self.closures.contexts.all.len() != self.files.len() {
            return None;
        }
        let reshaped = std::mem::take(&mut self.closures.reshaped);
        for &id in &reshaped {
            self.closures.seen[id as usize] = seen(&self.node(id), &self.closures.paths, read_slots);
        }
        if std::mem::take(&mut self.closures.is_regraphed) | std::env::var_os("NGP_RACE_OLD").is_some() {
            self.closures.contexts = Contexts::new(&self.closures.seen, self.graph());
        } else if !reshaped.is_empty() {
            self.closures.contexts.follow(&self.closures.seen, &reshaped);
        }
        let Closures { contexts, before, .. } = &self.closures;
        let now = contexts.all.iter().zip(&self.files).map(|(&context, file)| (context, file.hash));
        let changed = (0..).zip(now.zip(before)).filter(|(_, (now, before))| now != *before).map(|(id, _)| id);
        let changed = changed.map(|id| (self.paths.get(id), self.closure(id)));
        Some(changed.filter(|(path, _)| is_ours(path)).collect())
    }

    fn closure(&self, id: u32) -> u128 {
        closure(self.closures.contexts.all[id as usize], self.files[id as usize].hash)
    }

    fn node(&self, id: u32) -> Node<'_> {
        let (file, path) = (&self.files[id as usize], self.paths.get(id));
        let template = |url: &Box<str>| (**url != *UNKNOWN_TEMPLATE).then(|| normalize(&folder(Path::new(path)).join(&**url)));
        let links = self.links_of(file).iter().filter(|link| !link.name.is_lazy());
        Node {
            path,
            outline: file.outline,
            links: links.map(|link| (self.names.get(link.name.place()), Some(link.target).filter(|&id| id != NONE))).collect(),
            templates: file.templates.iter().map(template).collect(),
        }
    }

    fn graph(&self) -> Graph {
        let mut graph = Graph::default();
        // An NgModule that nothing imports any more stays in `files`, and the analyzer no longer sees it.
        let is_reached = self.is_reached();
        for ((file, path), is_reached) in self.files.iter().zip(self.paths.iter()).zip(is_reached) {
            let links = self.links_of(file).iter().filter(|link| !link.name.is_lazy() && link.target != NONE);
            // A package's has declared its own classes already.
            let is_declaration = !is_module(Path::new(path));
            graph.add(links.map(|link| link.target), is_reached && file.names_ng_module && !is_declaration, file.may_be_declared && !is_declaration);
        }
        graph
    }

    /// Its files that have changed since `time`, or are gone.
    pub fn changed_since(&self, time: SystemTime) -> Vec<&str> {
        let paths: Vec<_> = self.paths.iter().collect();
        let is_older = in_parallel(&paths, |path| Stamp::of(Path::new(path)).is_some_and(|stamp| stamp.is_older_than(time)));
        paths.into_iter().zip(is_older).filter(|(_, is_older)| !is_older).map(|(path, _)| path).collect()
    }

    fn path(&self, id: u32) -> &Path {
        Path::new(self.paths.get(id))
    }

    fn links_of(&self, file: &File) -> &[Link] {
        let (start, count) = file.links;
        &self.links[start as usize..][..count as usize]
    }

    /// Where an edited file's imports lead, by specifier, as far as that's sure from where they led.
    /// To find it again is most of an edit: one import takes the tsconfigs and a listing of each
    /// folder above, all forgotten by then.
    fn targets(&self, id: u32, file: &File) -> HashMap<Box<str>, PathBuf> {
        let links = self.links_of(file).iter().filter(|link| link.target != NONE);
        let targets = links.map(|link| (self.names.get(link.name.place()), self.path(link.target)));
        let sure = targets.filter(|(specifier, target)| self.still_leads(self.path(id), specifier, target));
        sure.map(|(specifier, target)| (specifier.into(), target.to_path_buf())).collect()
    }

    /// The caller knows of every file that came or went, apart from those of packages: one can go,
    /// its link lead to another folder, and its package.json name another entry.
    fn still_leads(&self, importer: &Path, specifier: &str, target: &Path) -> bool {
        if !target.exists() {
            return false;
        }
        if specifier.starts_with('.') {
            return names_directly(importer, specifier, target);
        }
        if self.mapped.has(specifier) && !is_package(target) {
            return true;
        }
        let name_ends = specifier.match_indices('/').map(|(at, _)| at).nth(usize::from(specifier.starts_with('@')));
        let package = &specifier[..name_ends.unwrap_or(specifier.len())];
        let mut folders = importer.ancestors().skip(1).filter(|folder| !folder.ends_with("node_modules"));
        let folder = folders.find_map(|folder| folder.join("node_modules").join(package).canonicalize().ok());
        folder.is_some_and(|folder| {
            let stamp = Stamp::of(&folder.join("package.json"));
            target.starts_with(&folder) && stamp.zip(self.since).is_some_and(|(stamp, since)| stamp.is_settled(since))
        })
    }

    fn add_links(&mut self, links: impl Iterator<Item = Link>) -> (u32, u32) {
        let start = self.links.len();
        self.links.extend(links);
        (start as u32, (self.links.len() - start) as u32)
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
            if !is_read(path) {
                let is_stylesheet = path.extension().is_some_and(|ending| ["css", "scss", "sass", "less"].iter().any(|&css| ending == css));
                if !is_stylesheet && has_other_slots(path, &self.closures.slots) {
                    self.closures.contexts.all.clear();
                }
                continue;
            }
            let path = canonical(path);
            let known = self.paths.find(&text_of(&path));
            again.extend(known.filter(|id| !again.contains(id)));
            if moved || known.is_none() {
                appeared.push(path);
            }
        }
        if !appeared.is_empty() {
            if let Some(roots) = self.read_roots(analyzer, tsconfig) {
                self.roots = roots;
            }
            self.resolve_again(host.as_ref(), &appeared);
        }
        let before: Vec<_> = again.iter().map(|&id| (id, std::mem::take(&mut self.files[id as usize]))).collect();
        // Those, and a new root, or a file that an import now leads to.
        // A library's declarations wait for `complete`.
        let is_due = |id: u32| !self.files[id as usize].read && !(self.is_partial && !is_source(self.path(id)));
        let unread = (0..self.files.len() as u32).filter(|&id| is_due(id)).collect();
        let known = if appeared.is_empty() && std::env::var_os("NGP_RACE_BEFORE").is_none() { before.iter().map(|(id, file)| (*id, self.targets(*id, file))).collect() } else { Targets::new() };
        self.walk(host.as_ref(), unread, From::Host { known: &known }, &Closed::new(false));
        if appeared.is_empty() {
            let changed = |is_other: &dyn Fn(&File, &File) -> bool| {
                let changed = before.iter().filter(|(id, before)| is_other(&self.files[*id as usize], before));
                changed.map(|(id, _)| *id).collect::<Vec<_>>()
            };
            let regraphed = changed(&|now, before| {
                let marks = |file: &File| (file.names_ng_module, file.may_be_declared);
                self.links_of(now) != self.links_of(before) || marks(now) != marks(before)
            });
            let reshaped = changed(&|now, before| now.outline != before.outline || now.templates != before.templates);
            self.closures.is_regraphed |= !regraphed.is_empty();
            self.closures.reshaped.extend(regraphed.into_iter().chain(reshaped));
        } else {
            self.closures.contexts.all.clear();
        }
        let is_same = |(id, before): &(u32, File)| {
            let now = &self.files[*id as usize];
            self.links_of(now) == self.links_of(before) && now.names_ng_module == before.names_ng_module
        };
        if appeared.is_empty() && before.iter().all(is_same) {
            return false;
        }
        let entry_points = self.find_entry_points();
        let changed = entry_points != self.entry_points;
        self.entry_points = entry_points;
        changed
    }

    /// The tsconfig's files, as the analyzer takes them for its entry points.
    fn read_roots(&mut self, analyzer: &Analyzer, tsconfig: &Path) -> Option<Vec<u32>> {
        let config = load_and_resolve_tsconfig(tsconfig, analyzer.fs()).ok()?;
        self.mapped = Mapped::new(config.compiler_options.paths.iter().flat_map(|paths| paths.keys().cloned()));
        let roots = config
            .files
            .into_iter()
            .filter(|path| ModuleFormat::from_path(path).is_some_and(ModuleFormat::is_compilation_root))
            .map(|path| analyzer.fs().canonicalize(&path).unwrap_or_else(|_| normalize(&path)))
            .collect::<Vec<_>>();
        // How the analyzer tells that it's compiling `@angular/core`.
        let is_core = roots.iter().any(|path| path.file_name().is_some_and(|name| name == "r3_symbols.ts"));
        (!is_core).then(|| roots.iter().map(|path| self.id(path)).collect())
    }

    fn id(&mut self, path: &Path) -> u32 {
        let (id, is_new) = self.paths.place(&text_of(path));
        if is_new {
            self.files.push(File::default());
        }
        id
    }

    /// Finds again what an import leads to where a file that came or went can change the answer.
    fn resolve_again(&mut self, host: &dyn AnalysisHost, moved: &[PathBuf]) {
        let gone: HashSet<u32> = moved.iter().filter_map(|path| self.paths.find(&text_of(path))).collect();
        let names: HashSet<String> = moved.iter().flat_map(|path| names_for(path)).collect();
        // Every import of the same name from the same folder leads to the same file.
        let mut affected: HashMap<(&Path, u32), (u32, Vec<usize>)> = HashMap::new();
        for (id, file) in (0..).zip(&self.files) {
            for (at, link) in (file.links.0 as usize..).zip(self.links_of(file)) {
                let specifier = self.names.get(link.name.place());
                let keeps = link.target != NONE
                    && !gone.contains(&link.target)
                    && !names.contains(last_part(specifier))
                    && names_directly(self.path(id), specifier, self.path(link.target));
                if !keeps {
                    affected.entry((folder(self.path(id)), link.name.place())).or_insert((id, Vec::new())).1.push(at);
                }
            }
        }
        let affected: Vec<_> = affected.into_iter().collect();
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(THREADS);
        let this = &*self;
        let found: Vec<(Vec<usize>, Option<PathBuf>)> = std::thread::scope(|scope| {
            let parts: Vec<_> = affected
                .chunks(affected.len().div_ceil(threads).max(500))
                .map(|part| {
                    scope.spawn(move || {
                        let each = part.iter().map(|((_, name), (id, links))| {
                            (links.clone(), resolve(host, this.path(*id), this.names.get(*name)))
                        });
                        each.collect::<Vec<_>>()
                    })
                })
                .collect();
            parts.into_iter().flat_map(|part| part.join().unwrap()).collect()
        });
        for (links, path) in found {
            let target = path.map_or(NONE, |path| self.id(&path));
            for at in links {
                self.links[at].target = target;
            }
        }
    }

    /// Reads `start` and every file they lead to that hasn't been read, apart from a library's while
    /// the program is partial. Returns each with its stamp,
    /// if that says what was read.
    fn walk(&mut self, host: &dyn AnalysisHost, start: Vec<u32>, from: From, closed: &Closed) -> Vec<(u32, Option<Stamp>)> {
        struct State<'a> {
            program: &'a mut Program,
            queue: VecDeque<(u32, PathBuf)>,
            reading: usize,
            stamps: Vec<(u32, Option<Stamp>)>,
            panicked: bool,
        }
        let mut queue = VecDeque::new();
        for id in start {
            if !std::mem::replace(&mut self.files[id as usize].read, true) {
                queue.push_back((id, self.path(id).to_path_buf()));
            }
        }
        if queue.is_empty() {
            return Vec::new();
        }
        let threads = match from {
            From::Disk { .. } => std::thread::available_parallelism().map_or(1, |n| n.get()).min(THREADS),
            From::Host { .. } => 1,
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
                    let targets: Vec<_> = source.specifiers.iter().map(|(name, ..)| from.target(id, name).or_else(|| resolve(host, &path, name))).collect();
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
                let mut state = state.lock().unwrap();
                state.stamps.push((id, stamp));
                let mut links = Vec::with_capacity(targets.len());
                for ((name, load, is_lazy), target) in source.specifiers.iter().zip(targets) {
                    let name = Name::new(state.program.names.place(name).0, *load, *is_lazy);
                    let target = target.map_or(NONE, |path| state.program.id(&path));
                    links.push(Link { name, target });
                    if target == NONE || (state.program.is_partial && !is_source(state.program.path(target))) {
                        continue;
                    }
                    if !std::mem::replace(&mut state.program.files[target as usize].read, true) {
                        let path = state.program.path(target).to_path_buf();
                        state.queue.push_back((target, path));
                    }
                }
                let links = state.program.add_links(links.into_iter());
                let Source { hash, outline, names_ng_module, may_be_declared, is_for_vite, templates, .. } = source;
                let templates = templates.into();
                state.program.files[id as usize] =
                    File { links, templates, hash, outline, names_ng_module, may_be_declared, is_for_vite, read: true };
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

    /// Copies what the walk found. Eight threads left it a little at a time among all they needed to
    /// find it, and none of that memory could go back to the system: 200 MB for 29,000 files.
    fn gather(&mut self) {
        *self = self.clone();
    }

    fn find_entry_points(&self) -> Vec<u32> {
        let mut order = self.reach();
        order.retain(|&id| self.files[id as usize].names_ng_module);
        order
    }

    fn is_reached(&self) -> Vec<bool> {
        let mut is_reached = vec![false; self.files.len()];
        self.reach().into_iter().for_each(|id| is_reached[id as usize] = true);
        is_reached
    }

    /// The sources the roots lead to, breadth first from there, as the analyzer lists its program.
    fn reach(&self) -> Vec<u32> {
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
            for link in self.links_of(&self.files[id as usize]).iter().filter(|link| link.target != NONE && is_source(self.path(link.target))) {
                add(&mut order, link.target);
            }
            next += 1;
        }
        order
    }
}

/// What an import can lead to for the analyzer to read it: a source, or a library's declarations,
/// which say what its components match and what its constants are.
fn is_read(path: &Path) -> bool {
    ModuleFormat::from_path(path).is_some()
}

/// What an import has to lead to for the analyzer to list it in its program.
fn is_source(path: &Path) -> bool {
    ModuleFormat::from_path(path).is_some_and(ModuleFormat::is_ts_source)
}

/// Whether it's TypeScript that runs as it is: no declarations, CommonJS or JSX.
fn is_module(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    (name.ends_with(".ts") && !name.ends_with(".d.ts")) || (name.ends_with(".mts") && !name.ends_with(".d.mts"))
}

fn is_package(path: &Path) -> bool {
    path.components().any(|part| part.as_os_str() == "node_modules")
}

fn last_part(specifier: &str) -> &str {
    specifier.rsplit('/').next().unwrap_or_default()
}

/// Without `.ts`, or `.d.ts`.
fn stem(path: &Path) -> String {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let is_declaration = ModuleFormat::from_path(path).is_some_and(ModuleFormat::is_dts);
    stem.strip_suffix(".d").filter(|_| is_declaration).unwrap_or(&stem).into()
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

/// The file a specifier leads to. The analyzer's own resolver, which answers at once.
fn resolve(host: &dyn AnalysisHost, importer: &Path, specifier: &str) -> Option<PathBuf> {
    // The kind makes no difference to a host that reads the disk.
    let request = ResolveRequest::new(ModuleId::from_path(importer), specifier, ImportKind::Static);
    let module = host.resolve(request).now_or_never()?.ok()??;
    let path = PathBuf::from(module.id.as_str());
    (!module.external && is_read(&path)).then_some(path)
}

/// What `path` names. From the disk, also its stamp, unless a change since could have the same one.
fn read_source(host: &dyn AnalysisHost, path: &Path, from: From, allocator: &mut Allocator) -> (Source, Option<Stamp>) {
    let mut stamp = None;
    if let From::Disk { recorded } = from {
        let now = SystemTime::now();
        stamp = Stamp::of(path);
        if let (Some(now), Some((then, source))) = (stamp, recorded.source(path)) {
            if now == then {
                return (source, stamp);
            }
        }
        stamp = stamp.filter(|stamp| stamp.is_settled(now));
    }
    let text = match from {
        From::Disk { .. } => std::fs::read_to_string(path).ok().map(Into::into),
        From::Host { .. } => None,
    };
    let text = text.or_else(|| {
        // What isn't text on disk may be to the analyzer, and that isn't recorded.
        stamp = None;
        Some(host.load(&ModuleId::from_path(path), LoadKind::Module, false).now_or_never()?.ok()??.code)
    });
    let source = text.map(|text| parse(path, &text, allocator)).unwrap_or_default();
    allocator.reset();
    (source, stamp)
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
    let may_import = may_import_in_place(text);
    if may_import || has(text, "templateUrl") || has(text, "standalone") {
        nested.visit_program(&parsed.program);
    }
    let loads = Loads::of(&parsed.program, text, may_import);
    source.is_for_vite = loads.is_for_vite || !is_module(path);
    let mut seen = HashSet::new();
    source.hash = hash(text.as_bytes());
    // A package's declarations have nothing to leave out.
    source.outline = if is_module(path) && !parsed.panicked { outline(&parsed.program, text) } else { source.hash };
    source.may_be_declared = nested.may_be_declared;
    let is_lazy = |name: &Arc<str>| !nested.types.contains(name);
    source.specifiers = values
        .into_iter()
        .chain(types)
        .map(|name| (Arc::from(name), false))
        .chain(nested.imports.iter().map(|name| (name.clone(), is_lazy(name))))
        .filter(|(name, _): &(Arc<str>, bool)| seen.insert(name.clone()))
        .map(|(name, is_lazy)| (name.clone(), loads.of_module(&name), is_lazy))
        .collect();
    source.templates = nested.templates.into_iter().map(|url| url.as_deref().unwrap_or(UNKNOWN_TEMPLATE).into()).collect();
    source
}

/// `text.contains(word)`, which is slower: it looks at no more than a few characters at once.
pub fn has(text: &str, word: &str) -> bool {
    memchr::memmem::find(text.as_bytes(), word.as_bytes()).is_some()
}

/// Whether the text could have an `import()` call or an import type: `import`, then a parenthesis,
/// or something that could stand before one: a comment, or a phase as in `import.defer()`.
fn may_import_in_place(text: &str) -> bool {
    memchr::memmem::find_iter(text.as_bytes(), "import").any(|at| {
        let rest = text[at + "import".len()..].trim_start();
        rest.starts_with(['(', '/']) || (rest.starts_with('.') && !rest.starts_with(".meta"))
    })
}

/// What `to_string_lossy` gives, which looks at every character of a path that is text already.
fn text_of(path: &Path) -> Cow<'_, str> {
    path.to_str().map_or_else(|| path.to_string_lossy(), Cow::Borrowed)
}

fn folder(path: &Path) -> &Path {
    path.parent().unwrap_or(Path::new("/"))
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
    /// Those in import types.
    types: HashSet<Arc<str>>,
    /// See `Source::may_be_declared`.
    may_be_declared: bool,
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
        let name: Arc<str> = import.source.value.as_str().into();
        self.types.insert(name.clone());
        self.imports.push(name);
        walk::walk_ts_import_type(self, import);
    }

    fn visit_object_property(&mut self, property: &ObjectProperty<'a>) {
        if property.key.static_name().is_some_and(|name| name == "templateUrl") {
            self.templates.push(literal(&property.value));
        }
        if property.key.static_name().is_some_and(|name| name == "standalone") {
            self.may_be_declared |= !matches!(&property.value, Expression::BooleanLiteral(value) if value.value);
        }
        walk::walk_object_property(self, property);
    }
}
