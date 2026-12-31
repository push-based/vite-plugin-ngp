//! What each file of the program compiles to follows from more than its text: the analyzer reads
//! values, inputs and scopes from every file it imports. A closure is one hash over all of it, so a
//! build can tell which modules come out as they did last time, without analyzing any.
//!
//! A file's closure covers:
//! - its path and text, and the path and outline (outline.rs) of every file it reaches by imports,
//!   re-exports and import types, with where each of them led. Not by `import()`: nothing the compiler reads comes through one,
//!   and in an app with lazy routes they'd tie every file to all others.
//! - the `<ng-content>` tags in the templates of all these files. The compiler reads nothing else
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

/// One file, for `closures`. Files are named by their place in a list.
pub struct Node<'a> {
    pub path: &'a str,
    /// Of its text.
    pub hash: u128,
    /// Of what others see of it.
    pub outline: u128,
    /// Each module it names other than in `import()`, and the source that leads to.
    pub links: Vec<(&'a str, Option<u32>)>,
    /// Its `templateUrl`s. None when one can't be told.
    pub templates: Option<Vec<PathBuf>>,
    /// It may have an NgModule that declares classes in other files.
    pub may_declare: bool,
    pub may_be_declared: bool,
}

/// Each file's closure, or `UNKNOWN`. `known` is from the last time, and for the next.
pub fn closures(nodes: &[Node], known: &mut Slots) -> Vec<u128> {
    let slots = slots_of(nodes.iter().flat_map(|node| node.templates.iter().flatten()).map(PathBuf::as_path).collect(), known);
    let paths = in_parallel(nodes, |node| hash(node.path.as_bytes()));
    // What the others see of each.
    let outlines = in_parallel(nodes, |node| {
        let path = |file: u32| paths[file as usize];
        let mut own = Hashes::default();
        own.add(hash(node.path.as_bytes()));
        own.add(node.outline);
        for (name, target) in &node.links {
            own.add(hash(name.as_bytes()));
            own.add(target.map_or(UNKNOWN, path));
        }
        for template in node.templates.iter().flatten() {
            let Some(Some(slots)) = slots.get(template.as_path()) else { return UNKNOWN };
            own.add(*slots);
        }
        if node.templates.is_some() { own.finish() } else { UNKNOWN }
    });

    let (group_of, groups) = groups(nodes);
    let targets = |file: u32| nodes[file as usize].links.iter().filter_map(|(_, target)| *target);
    // A group comes after those it leads to.
    let mut below: Vec<u128> = Vec::with_capacity(groups.len());
    for (nth, files) in groups.iter().enumerate() {
        let mut parts: Vec<u128> = files.iter().map(|&file| outlines[file as usize]).collect();
        parts.sort_unstable();
        let mut others: Vec<u32> = files.iter().flat_map(|&file| targets(file)).map(|target| group_of[target as usize]).collect();
        others.retain(|&group| group as usize != nth);
        let mut others: Vec<u128> = others.into_iter().map(|group| below[group as usize]).collect();
        others.sort_unstable();
        others.dedup();
        let is_known = !parts.contains(&UNKNOWN) && !others.contains(&UNKNOWN);
        // The length tells the two apart.
        let length = parts.len() as u128;
        let mut all = Hashes::default();
        std::iter::once(length).chain(parts).chain(others).for_each(|part| all.add(part));
        below.push(if is_known { all.finish() } else { UNKNOWN });
    }

    // What declares a file is known to those that lead to it, so this goes the other way. One that's
    // unknown makes every file it may declare unknown.
    let mut above: Vec<Vec<Option<u128>>> = vec![Vec::new(); groups.len()];
    let mut closures = vec![UNKNOWN; nodes.len()];
    for (nth, files) in groups.iter().enumerate().rev() {
        let mut modules = std::mem::take(&mut above[nth]);
        if files.iter().any(|&file| nodes[file as usize].may_declare) {
            modules.push(Some(below[nth]).filter(|&hash| hash != UNKNOWN));
        }
        modules.sort_unstable();
        modules.dedup();
        let is_known = !modules.contains(&None);
        let mut all = Hashes::default();
        modules.iter().flatten().for_each(|&module| all.add(module));
        let modules = (!modules.is_empty()).then(|| is_known.then(|| all.finish()));
        for &file in files {
            let node = &nodes[file as usize];
            let mut closure = Hashes::default();
            closure.add(outlines[file as usize]);
            closure.add(node.hash);
            closure.add(below[nth]);
            let declared = modules.filter(|_| node.may_be_declared);
            closure.add(declared.flatten().unwrap_or(UNKNOWN));
            let is_known = below[nth] != UNKNOWN && declared != Some(None);
            closures[file as usize] = if is_known { closure.finish() } else { UNKNOWN };
            if let Some(modules) = modules {
                for target in targets(file) {
                    let group = group_of[target as usize] as usize;
                    if group != nth {
                        above[group].push(modules);
                    }
                }
            }
        }
    }
    closures
}

/// The files that lead to each other, as one group each, and every group after those it leads to.
/// Tarjan's algorithm, without recursion: a chain of imports can be thousands long.
fn groups(nodes: &[Node]) -> (Vec<u32>, Vec<Vec<u32>>) {
    const NONE: u32 = u32::MAX;
    let mut group_of = vec![NONE; nodes.len()];
    let mut groups: Vec<Vec<u32>> = Vec::new();
    let mut order = vec![NONE; nodes.len()];
    let mut lowest = vec![0; nodes.len()];
    let mut count = 0;
    let mut open: Vec<u32> = Vec::new();
    for start in 0..nodes.len() as u32 {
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
            if let Some((_, target)) = nodes[at].links.get(link) {
                *next += 1;
                let Some(target) = *target else { continue };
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
fn slots_of<'a>(templates: Vec<&'a Path>, known: &mut Slots) -> HashMap<&'a Path, Option<u128>> {
    let now = SystemTime::now();
    let read = |path: &&Path| {
        // Looked at first, so a change while it's read gives another stamp than this one.
        let stamp = Stamp::of(path);
        if let Some((_, slots)) = known.get(*path).filter(|(known, _)| Some(*known) == stamp) {
            return (stamp, Some(*slots));
        }
        (stamp, std::fs::read_to_string(path).ok().map(|text| hash(slots(&text).join("\0").as_bytes())))
    };
    let hashes = in_parallel(&templates, read);
    *known = templates
        .iter()
        .zip(&hashes)
        .filter_map(|(path, (stamp, slots))| Some((path.to_path_buf(), (stamp.filter(|stamp| stamp.is_settled(now))?, (*slots)?))))
        .collect();
    templates.into_iter().zip(hashes.into_iter().map(|(_, slots)| slots)).collect()
}

/// From each `<ng-content` to the `>` that ends the tag, which one in quotes doesn't.
pub fn slots(template: &str) -> Vec<&str> {
    let starts = template.match_indices("<ng-content").map(|(at, _)| at);
    let tag = |at: usize| {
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
    starts.map(tag).collect()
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
