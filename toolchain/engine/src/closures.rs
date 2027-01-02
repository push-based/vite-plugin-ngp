//! What each file of the program compiles to follows from more than its text: the analyzer reads
//! values, inputs and scopes from every file it imports. A closure is one hash over all of it, so a
//! build can tell which modules come out as they did last time, without analyzing any.
//!
//! A file's closure covers:
//! - its path and text, and the path and outline (outline.rs) of every file it reaches by imports,
//!   re-exports and import types, with where each of them led. Not by `import()`: nothing the compiler reads comes through one,
//!   and in an app with lazy routes they'd tie every file to all others.
//! - the `<ng-content>` slots in the templates of all these files. The compiler reads nothing else
//!   from the template of a component that another one uses.
//! - for a file with a class that an NgModule may declare, every file that names NgModule and reaches
//!   it, with their closures: the module says what the class's template can use.
//!
//! It doesn't cover the file's own template and stylesheets, which only the analyzer can name.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::SystemTime;

use siphasher::sip128::{Hasher128, SipHasher13};
use std::hash::Hasher;

use crate::record::Stamp;

/// There's something the closure can't tell, such as a `templateUrl` that isn't a plain string.
pub const UNKNOWN: u128 = 0;

pub fn hash(bytes: &[u8]) -> u128 {
    let mut hasher = SipHasher13::new();
    hasher.write(bytes);
    hasher.finish128().as_u128()
}

/// Hashes one after the other, each of the same length.
#[derive(Default)]
struct Hashes(Vec<u8>);

impl Hashes {
    fn add(&mut self, hash: u128) {
        self.0.extend(hash.to_le_bytes());
    }

    fn finish(&self) -> u128 {
        hash(&self.0)
    }
}

/// One file, for `seen`. Files are named by their place in a list.
pub struct Node<'a> {
    pub path: &'a str,
    /// Of what others see of its text.
    pub outline: u128,
    /// Each module it names other than in `import()`, and the source that leads to.
    pub links: Vec<(&'a str, Option<u32>)>,
    /// Its `templateUrl`s. None when one can't be told.
    pub templates: Option<Vec<PathBuf>>,
}

/// What `Contexts` has to know of the files besides what's seen of each.
#[derive(Clone, Default)]
pub struct Graph {
    /// Of every file's `targets`, where they end.
    ends: Vec<usize>,
    /// The sources that each leads to.
    targets: Vec<u32>,
    /// It may have an NgModule that declares classes in other files.
    may_declare: Vec<bool>,
    may_be_declared: Vec<bool>,
}

impl Graph {
    pub fn add(&mut self, targets: impl Iterator<Item = u32>, may_declare: bool, may_be_declared: bool) {
        self.targets.extend(targets);
        self.ends.push(self.targets.len());
        self.may_declare.push(may_declare);
        self.may_be_declared.push(may_be_declared);
    }

    fn len(&self) -> usize {
        self.ends.len()
    }

    fn targets(&self, file: u32) -> &[u32] {
        let file = file as usize;
        let start = if file == 0 { 0 } else { self.ends[file - 1] };
        &self.targets[start..self.ends[file]]
    }
}

/// The closure of a file with that context, and with a text of that hash.
pub fn closure(context: u128, hash: u128) -> u128 {
    if context == UNKNOWN {
        return UNKNOWN;
    }
    let mut closure = Hashes::default();
    closure.add(context);
    closure.add(hash);
    closure.finish()
}

/// A hash of what others see of a file, or `UNKNOWN`. `paths` has the hash of each file's path.
pub fn seen(node: &Node, paths: &[u128], slots: impl Fn(&Path) -> Option<u128>) -> u128 {
    let Some(templates) = &node.templates else { return UNKNOWN };
    let mut seen = Hashes::default();
    seen.add(hash(node.path.as_bytes()));
    seen.add(node.outline);
    for (name, target) in &node.links {
        seen.add(hash(name.as_bytes()));
        seen.add(target.map_or(UNKNOWN, |file| paths[file as usize]));
    }
    for template in templates {
        let Some(slots) = slots(template) else { return UNKNOWN };
        seen.add(slots);
    }
    seen.finish()
}

/// Each file's closure without its own text, and what it takes to make some of them again: an edit
/// of one file changes few of the others, and the dev server waits for them.
#[derive(Clone, Default)]
pub struct Contexts {
    /// Of each file, or `UNKNOWN`. Empty when all has to be made again.
    pub all: Vec<u128>,
    graph: Graph,
    /// The files that lead to each other, as one group each, and every group after those it leads to.
    groups: Vec<Vec<u32>>,
    group_of: Vec<u32>,
    /// The groups that lead to each.
    importers: Vec<Vec<u32>>,
    /// Of all that each group reaches, and of the group itself.
    below: Vec<u128>,
    /// Of the files that may declare what's in each group. None without any, and None inside when one
    /// of them is unknown.
    declaring: Vec<Option<Option<u128>>>,
}

impl Contexts {
    /// From what's `seen` of each file.
    pub fn new(seen: &[u128], graph: Graph) -> Self {
        let (group_of, groups) = groups(&graph);
        let mut importers = vec![Vec::new(); groups.len()];
        for file in 0..graph.len() as u32 {
            let group = group_of[file as usize];
            for target in graph.targets(file).iter().map(|&target| group_of[target as usize]) {
                if target != group && importers[target as usize].last() != Some(&group) {
                    importers[target as usize].push(group);
                }
            }
        }
        let (below, declaring, all) = (vec![UNKNOWN; groups.len()], vec![None; groups.len()], vec![UNKNOWN; graph.len()]);
        let due = vec![true; groups.len()];
        let mut contexts = Self { all, graph, groups, group_of, importers, below, declaring };
        contexts.make(seen, due);
        contexts
    }

    /// Makes those again that follow from `files`, which others see another way. They lead to the same
    /// files as before, and declare and can be declared as before.
    pub fn follow(&mut self, seen: &[u128], files: &[u32]) {
        let mut due = vec![false; self.groups.len()];
        files.iter().for_each(|&file| due[self.group_of[file as usize] as usize] = true);
        self.make(seen, due);
    }

    /// `due` are the groups with a file that's seen another way.
    fn make(&mut self, seen: &[u128], mut due: Vec<bool>) {
        // A group comes after those it leads to.
        for nth in 0..self.groups.len() {
            if !due[nth] {
                continue;
            }
            let below = self.below_of(nth, seen);
            if below != std::mem::replace(&mut self.below[nth], below) {
                self.importers[nth].iter().for_each(|&group| due[group as usize] = true);
            }
        }
        // What declares a file is known to those that lead to it, so this goes the other way.
        for nth in (0..self.groups.len()).rev() {
            if !due[nth] {
                continue;
            }
            let declaring = self.declaring_of(nth);
            let is_same = declaring == std::mem::replace(&mut self.declaring[nth], declaring);
            for &file in &self.groups[nth] {
                let mut context = Hashes::default();
                context.add(seen[file as usize]);
                context.add(self.below[nth]);
                let declared = declaring.filter(|_| self.graph.may_be_declared[file as usize]);
                context.add(declared.flatten().unwrap_or(UNKNOWN));
                let is_known = self.below[nth] != UNKNOWN && declared != Some(None);
                self.all[file as usize] = if is_known { context.finish() } else { UNKNOWN };
                if !is_same {
                    self.graph.targets(file).iter().for_each(|&target| due[self.group_of[target as usize] as usize] = true);
                }
            }
        }
    }

    fn below_of(&self, nth: usize, seen: &[u128]) -> u128 {
        let files = &self.groups[nth];
        let mut parts: Vec<u128> = files.iter().map(|&file| seen[file as usize]).collect();
        parts.sort_unstable();
        let others = files.iter().flat_map(|&file| self.graph.targets(file)).map(|&target| self.group_of[target as usize] as usize);
        let mut others: Vec<u128> = others.filter(|&group| group != nth).map(|group| self.below[group]).collect();
        others.sort_unstable();
        others.dedup();
        if parts.contains(&UNKNOWN) || others.contains(&UNKNOWN) {
            return UNKNOWN;
        }
        // The length tells the two apart.
        let length = parts.len() as u128;
        let mut all = Hashes::default();
        std::iter::once(length).chain(parts).chain(others).for_each(|part| all.add(part));
        all.finish()
    }

    /// One that's unknown makes every file it may declare unknown.
    fn declaring_of(&self, nth: usize) -> Option<Option<u128>> {
        let mut modules: Vec<_> = self.importers[nth].iter().filter_map(|&group| self.declaring[group as usize]).collect();
        if self.groups[nth].iter().any(|&file| self.graph.may_declare[file as usize]) {
            modules.push(Some(self.below[nth]).filter(|&hash| hash != UNKNOWN));
        }
        if modules.is_empty() {
            return None;
        }
        modules.sort_unstable();
        modules.dedup();
        let known: Option<Vec<u128>> = modules.into_iter().collect();
        Some(known.map(|modules| {
            let mut all = Hashes::default();
            modules.into_iter().for_each(|module| all.add(module));
            all.finish()
        }))
    }
}

/// The files that lead to each other, as one group each, and every group after those it leads to.
/// Tarjan's algorithm, without recursion: a chain of imports can be thousands long.
fn groups(graph: &Graph) -> (Vec<u32>, Vec<Vec<u32>>) {
    const NONE: u32 = u32::MAX;
    let mut group_of = vec![NONE; graph.len()];
    let mut groups: Vec<Vec<u32>> = Vec::new();
    let mut order = vec![NONE; graph.len()];
    let mut lowest = vec![0; graph.len()];
    let mut count = 0;
    let mut open: Vec<u32> = Vec::new();
    for start in 0..graph.len() as u32 {
        if order[start as usize] != NONE {
            continue;
        }
        // Each with the next of its links to look at.
        let mut path: Vec<(u32, usize)> = vec![(start, 0)];
        while let Some((file, next)) = path.last_mut() {
            let (at, link) = (*file as usize, *next);
            if link == 0 && order[at] == NONE {
                order[at] = count;
                lowest[at] = count;
                count += 1;
                open.push(*file);
            }
            if let Some(&target) = graph.targets(*file).get(link) {
                *next += 1;
                if order[target as usize] == NONE {
                    path.push((target, 0));
                } else if group_of[target as usize] == NONE {
                    lowest[at] = lowest[at].min(order[target as usize]);
                }
                continue;
            }
            path.pop();
            if let Some(&(parent, _)) = path.last() {
                lowest[parent as usize] = lowest[parent as usize].min(lowest[at]);
            }
            if lowest[at] == order[at] {
                let first = open.iter().rposition(|&file| file as usize == at).unwrap();
                let files = open.split_off(first);
                files.iter().for_each(|&file| group_of[file as usize] = groups.len() as u32);
                groups.push(files);
            }
        }
    }
    (group_of, groups)
}

/// The hash of a template's `<ng-content>` tags, with the stamp the file had. The dev server asks for
/// the closures after every edit, and to read each template of an app again takes most of that.
pub type Slots = HashMap<PathBuf, (Stamp, u128)>;

/// A hash of the `<ng-content>` tags in each template. None for one that can't be read.
pub fn slots_of<'a>(templates: Vec<&'a Path>, known: &mut Slots) -> HashMap<&'a Path, Option<u128>> {
    let now = SystemTime::now();
    let read = |path: &&Path| {
        // Looked at first, so a change while it's read gives another stamp than this one.
        let stamp = Stamp::of(path);
        if let Some((_, slots)) = known.get(*path).filter(|(known, _)| Some(*known) == stamp) {
            return (stamp, Some(*slots));
        }
        (stamp, read_slots(path))
    };
    let hashes = in_parallel(&templates, read);
    *known = templates
        .iter()
        .zip(&hashes)
        .filter_map(|(path, (stamp, slots))| Some((path.to_path_buf(), (stamp.filter(|stamp| stamp.is_settled(now))?, (*slots)?))))
        .collect();
    templates.into_iter().zip(hashes.into_iter().map(|(_, slots)| slots)).collect()
}

/// Whether `template` has other `<ng-content>` tags than `known` says, or may have.
pub fn has_other_slots(template: &Path, known: &Slots) -> bool {
    known.get(template).is_none_or(|(_, slots)| read_slots(template) != Some(*slots))
}

pub fn read_slots(template: &Path) -> Option<u128> {
    std::fs::read_to_string(template).ok().map(|text| hash_of_slots(&text))
}

fn hash_of_slots(template: &str) -> u128 {
    hash(slots(template).join("\0").as_bytes())
}

/// What changes whenever the slots of a template do, as in the plugin's content-slots.ts: each tag from
/// `<ng-content` to the `>` that ends it, which one in quotes doesn't. The whole template where one of
/// them may be no slot, such as in a comment.
pub fn slots(template: &str) -> Vec<&str> {
    let starts = template.match_indices("<ng-content").map(|(at, _)| at);
    let mut is_hidden = false;
    let tag = |at: usize| {
        let before = &template[..at];
        // In the tag of another element, or in an interpolation.
        is_hidden |= before.rfind('<') > before.rfind('>') || before.rfind("{{") > before.rfind("}}");
        let mut quote = None;
        let end = template[at..].bytes().position(|byte| {
            match (quote, byte) {
                (None, b'>') => return true,
                (None, b'"' | b'\'') => quote = Some(byte),
                (Some(open), _) if open == byte => quote = None,
                _ => {}
            }
            false
        });
        &template[at..end.map_or(template.len(), |end| at + end + 1)]
    };
    let tags: Vec<_> = starts.map(tag).collect();
    if is_hidden || (!tags.is_empty() && hides_tags(template)) { vec![template] } else { tags }
}

/// Whether a tag in `template` may be no element: with comments, text that isn't parsed, or an ICU message.
fn hides_tags(template: &str) -> bool {
    let text = template.to_ascii_lowercase();
    let has_message = |kind: &str| text.match_indices(kind).any(|(at, _)| text[at + kind.len()..].trim_start().starts_with(','));
    ["<!", "<?", "<script", "<style", "<textarea", "<title", "ngnonbindable"].iter().any(|part| text.contains(part))
        || ["plural", "select", "selectordinal"].into_iter().any(has_message)
}

/// `answer` to each of `questions`, from several threads.
pub fn in_parallel<Q: Sync, A: Send>(questions: &[Q], answer: impl Fn(&Q) -> A + Sync) -> Vec<A> {
    const AT_ONCE: usize = 64;
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(8).min(questions.len().div_ceil(AT_ONCE));
    let next = AtomicUsize::new(0);
    let work = || {
        let mut answers = Vec::new();
        loop {
            let from = next.fetch_add(AT_ONCE, Ordering::Relaxed);
            let Some(part) = questions.get(from..questions.len().min(from + AT_ONCE)).filter(|part| !part.is_empty()) else {
                return answers;
            };
            answers.push((from, part.iter().map(&answer).collect::<Vec<_>>()));
        }
    };
    let mut parts: Vec<_> = std::thread::scope(|scope| {
        let others: Vec<_> = (1..threads).map(|_| scope.spawn(work)).collect();
        let own = work();
        others.into_iter().flat_map(|other| other.join().unwrap()).chain(own).collect()
    });
    parts.sort_unstable_by_key(|(from, _)| *from);
    parts.into_iter().flat_map(|(_, answers)| answers).collect()
}
