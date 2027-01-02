//! A component's metadata has everything its template can use, in `resolvedDeclarations`. For one an
//! NgModule declares that's the module's whole scope, and so the same few thousand declarations come
//! back with file after file: 90,000 of them in an app that has 2,800 different ones. As JavaScript
//! objects they cost more time than the analysis, and most of the memory.
//!
//! `Declarations` hands out each one once, and a number for it from then on. Telling which ones it has
//! handed out takes a hash of each, which `hash` makes on the engine's threads.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures::FutureExt;
use napi::bindgen_prelude::{Object, Uint32Array};
use napi::{Env, Error, Result};
use napi_derive::napi;
use ng_analyze::compiler::analyzer::get_global_pool;
use ng_analyze::types::api::DeclarationMetadata;
use ng_analyze::{AnalysisResult, Analyzer, ModuleRef};
use siphasher::sip128::SipHasher13;

use crate::paths::to_engine;
use crate::shared::SharedAnalyzer;

/// A file's metadata, with every `resolvedDeclarations` emptied.
#[napi(object)]
pub struct NumberedMetadata {
    pub metadata: AnalysisResult,
    /// Those of each class, as numbers. Null for a class without any.
    pub scopes: Vec<Option<Uint32Array>>,
    /// The declarations that got a number just now, in the order of their numbers.
    pub added: Vec<DeclarationMetadata>,
}

/// The declarations one JavaScript thread has been given, by a hash of everything in them, as only
/// equal ones may share an object.
#[derive(Default)]
struct Known {
    numbers: HashMap<u128, u32>,
    /// Those that are yet to get a number: the only copies of them that are kept.
    waiting: HashMap<u128, DeclarationMetadata>,
}

impl Known {
    fn has(&self, hash: &u128) -> bool {
        self.numbers.contains_key(hash) || self.waiting.contains_key(hash)
    }
}

/// A file's metadata, with every `resolvedDeclarations` moved into `Known`.
struct Hashed {
    metadata: AnalysisResult,
    /// The hashes of each class's. None for a class without any.
    scopes: Vec<Option<Vec<u128>>>,
}

impl Hashed {
    fn new(mut metadata: AnalysisResult, known: &Mutex<Known>) -> Result<Self> {
        // The declaration being hashed, as JSON.
        let mut json = Vec::new();
        let mut scopes = Vec::with_capacity(metadata.classes.len());
        for class in &mut metadata.classes {
            let Some(scope) = class.component.as_mut().and_then(|component| component.resolved_declarations.as_mut()) else {
                scopes.push(None);
                continue;
            };
            let scope = std::mem::take(scope);
            let mut hashes = Vec::with_capacity(scope.len());
            for declaration in &scope {
                json.clear();
                serde_json::to_writer(&mut json, declaration).map_err(|error| Error::from_reason(error.to_string()))?;
                hashes.push(SipHasher13::new().hash(&json).as_u128());
            }
            let mut known = known.lock().unwrap();
            let mut others = Vec::new();
            for (hash, declaration) in hashes.iter().zip(scope) {
                if known.has(hash) {
                    others.push(declaration);
                } else {
                    known.waiting.insert(*hash, declaration);
                }
            }
            // Freeing them takes longer than the rest, and another thread may be waiting.
            drop(known);
            drop(others);
            scopes.push(Some(hashes));
        }
        Ok(Self { metadata, scopes })
    }
}

/// What `Declarations.hash` made of a file, for `Declarations.hashed`, which takes it: it's empty after.
#[napi]
pub struct HashedMetadata(Option<Hashed>);

/// The declarations one JavaScript thread has been given.
#[napi]
#[derive(Default)]
pub struct Declarations {
    known: Arc<Mutex<Known>>,
}

#[napi]
impl Declarations {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// `analyzer.getMetadataForFile(file)`.
    #[napi]
    pub fn metadata(&self, analyzer: &Analyzer, file_path: String) -> Result<Option<NumberedMetadata>> {
        self.answer(analyzer.get_metadata_for_file_checked(to_engine(file_path)).map_err(Error::from_reason)?)
    }

    /// The same from an analyzer that several threads share.
    #[napi]
    pub fn shared_metadata(&self, analyzer: &SharedAnalyzer, file_path: String) -> Result<Option<NumberedMetadata>> {
        self.answer(analyzer.metadata_with_slots(to_engine(file_path))?)
    }

    /// `metadata` from an analyzer that several threads share, without the slots `sharedMetadata` adds.
    #[napi]
    pub fn metadata_of_shared(&self, analyzer: &SharedAnalyzer, file_path: String) -> Result<Option<NumberedMetadata>> {
        self.metadata(analyzer.analyzer()?, file_path)
    }

    /// `metadata` as far as the engine's threads can take it: they analyze the file, copy the answer
    /// and hash it. Resolves to null when there's no answer.
    #[napi(ts_return_type = "Promise<HashedMetadata | null>")]
    pub fn hash<'env>(&self, env: &'env Env, analyzer: &Analyzer, file_path: String) -> Result<Object<'env>> {
        self.hash_metadata(env, analyzer, file_path)
    }

    /// The same from an analyzer that several threads share.
    #[napi(ts_return_type = "Promise<HashedMetadata | null>")]
    pub fn hash_shared<'env>(&self, env: &'env Env, analyzer: &SharedAnalyzer, file_path: String) -> Result<Object<'env>> {
        self.hash_metadata(env, analyzer.analyzer()?, file_path)
    }

    fn hash_metadata<'env>(&self, env: &'env Env, analyzer: &Analyzer, file_path: String) -> Result<Object<'env>> {
        let (deferred, promise) = env.create_deferred()?;
        let pool = get_global_pool();
        let known = self.known.clone();
        let request = analyzer.request_metadata_core(ModuleRef::Path(to_engine(file_path)), pool.clone()).map_err(Error::from_reason)?;
        pool.spawn_ok(request.map(move |answer| {
            let metadata = answer.ok().and_then(|answer| answer.ok()).flatten();
            let hashed = metadata.and_then(|metadata| Hashed::new(metadata, &known).ok());
            deferred.resolve(move |_| Ok(hashed.map(|hashed| HashedMetadata(Some(hashed)))));
        }));
        Ok(promise)
    }

    /// The rest of it. Null for one that's been taken, and for another `Declarations`' own.
    #[napi]
    pub fn hashed(&self, hashed: &mut HashedMetadata) -> Option<NumberedMetadata> {
        hashed.0.take().and_then(|hashed| self.number(hashed))
    }

    fn answer(&self, metadata: Option<AnalysisResult>) -> Result<Option<NumberedMetadata>> {
        let hashed = metadata.map(|metadata| Hashed::new(metadata, &self.known)).transpose()?;
        Ok(hashed.and_then(|hashed| self.number(hashed)))
    }

    fn number(&self, Hashed { metadata, scopes }: Hashed) -> Option<NumberedMetadata> {
        let known = &mut *self.known.lock().unwrap();
        let is_known = scopes.iter().flatten().flatten().all(|hash| known.has(hash));
        if !is_known {
            return None;
        }
        let mut added = Vec::new();
        let mut number = |hash| {
            if let Some(declaration) = known.waiting.remove(&hash) {
                known.numbers.insert(hash, known.numbers.len() as u32);
                added.push(declaration);
            }
            known.numbers[&hash]
        };
        let scopes = scopes.into_iter().map(|scope| scope.map(|scope| Uint32Array::new(scope.into_iter().map(&mut number).collect()))).collect();
        Some(NumberedMetadata { metadata, scopes, added })
    }
}
