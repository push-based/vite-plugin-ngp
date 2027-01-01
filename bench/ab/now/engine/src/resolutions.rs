//! Where the imports of a program lead, each answer found once.
//!
//! A large app imports the same few thousand packages and aliases from everywhere: 89,000 imports
//! have 6,400 names. For a specifier that isn't relative, the analyzer's host looks at the importer's
//! folder for three things: whether it's inside a `node_modules`, the nearest package.json, and the
//! `node_modules` of that folder and of each above it. So every folder has the answers of the nearest
//! one above it that has either. The tsconfig's `paths` and `baseUrl` are the same for all of them.

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use foldhash::HashMap;
use futures::FutureExt;
use ng_analyze::host::{AnalysisHost, ImportKind, ModuleId, ResolveRequest};

use crate::cached_fs::CachedFs;
use crate::program::{folder, is_read};

/// What the specifiers lead to from a folder, and from those below it that have the same answers.
#[derive(Default)]
struct Scope(RwLock<HashMap<Box<str>, Option<Arc<Path>>>>);

/// For as long as nothing changes on the disk.
pub struct Resolutions<'a> {
    host: &'a dyn AnalysisHost,
    /// What `host` reads through. Without it, every answer is the host's.
    fs: Option<&'a CachedFs>,
    scopes: RwLock<HashMap<PathBuf, Arc<Scope>>>,
}

impl<'a> Resolutions<'a> {
    pub fn new(host: &'a dyn AnalysisHost, fs: Option<&'a CachedFs>) -> Self {
        Self { host, fs, scopes: RwLock::default() }
    }

    /// What each of `specifiers` leads to from `importer`.
    pub fn of<'s>(&self, importer: &Path, specifiers: impl Iterator<Item = &'s str>) -> Vec<Option<Arc<Path>>> {
        let mut scope = None;
        let resolve = |specifier: &str| resolve(self.host, importer, specifier).map(Arc::from);
        let each = specifiers.map(|specifier| {
            let Some(fs) = self.fs.filter(|_| !specifier.starts_with('.')) else { return resolve(specifier) };
            let Scope(known) = &**scope.get_or_insert_with(|| self.scope(fs, folder(importer)));
            if let Some(found) = known.read().unwrap().get(specifier) {
                return found.clone();
            }
            let found = resolve(specifier);
            known.write().unwrap().insert(specifier.into(), found.clone());
            found
        });
        each.collect()
    }

    fn scope(&self, fs: &CachedFs, folder: &Path) -> Arc<Scope> {
        if let Some(scope) = self.scopes.read().unwrap().get(folder) {
            return scope.clone();
        }
        let above = folder.parent().filter(|_| {
            !folder.ends_with("node_modules") && fs.is_plain(folder) && ["package.json", "node_modules"].iter().all(|name| fs.lacks(&folder.join(name)))
        });
        let scope = above.map(|above| self.scope(fs, above)).unwrap_or_default();
        // Another thread may have been first, and its answers are as good.
        self.scopes.write().unwrap().entry(folder.into()).or_insert(scope).clone()
    }
}

/// The source or the declarations that `specifier` leads to from `importer`, as the analyzer finds it.
pub fn resolve(host: &dyn AnalysisHost, importer: &Path, specifier: &str) -> Option<PathBuf> {
    // The kind makes no difference to a host that reads the disk.
    let request = ResolveRequest::new(ModuleId::from_path(importer), specifier, ImportKind::Static);
    let module = host.resolve(request).now_or_never()?.ok()??;
    let path = PathBuf::from(module.id.as_str());
    (!module.external && is_read(&path)).then_some(path)
}
