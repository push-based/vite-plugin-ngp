//! A component's metadata has everything its template can use, in `resolvedDeclarations`. For one an
//! NgModule declares that's the module's whole scope, and so the same few thousand declarations come
//! back with file after file: 90,000 of them in an app that has 2,800 different ones. As JavaScript
//! objects they cost more time than the analysis, and most of the memory.
//!
//! `Declarations` hands out each one once, and a number for it from then on.

use std::collections::HashMap;

use napi::bindgen_prelude::Uint32Array;
use napi::{Error, Result};
use napi_derive::napi;
use ng_analyze::types::api::DeclarationMetadata;
use ng_analyze::{AnalysisResult, Analyzer};
use siphasher::sip128::SipHasher13;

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

/// The declarations one JavaScript thread has been given.
#[napi]
#[derive(Default)]
pub struct Declarations {
    /// By a hash of everything in it, as only equal ones may share an object.
    numbers: HashMap<u128, u32>,
    /// The declaration being hashed, as JSON.
    json: Vec<u8>,
}

#[napi]
impl Declarations {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// `analyzer.getMetadataForFile(file)`.
    #[napi]
    pub fn metadata(&mut self, analyzer: &Analyzer, file_path: String) -> Result<Option<NumberedMetadata>> {
        let metadata = analyzer.get_metadata_for_file_checked(file_path).map_err(Error::from_reason)?;
        self.number(metadata)
    }

    /// The same from an analyzer that several threads share.
    #[napi]
    pub fn shared_metadata(&mut self, analyzer: &SharedAnalyzer, file_path: String) -> Result<Option<NumberedMetadata>> {
        self.number(analyzer.metadata_with_slots(file_path)?)
    }

    fn number(&mut self, metadata: Option<AnalysisResult>) -> Result<Option<NumberedMetadata>> {
        let Some(mut metadata) = metadata else {
            return Ok(None);
        };
        let mut added = Vec::new();
        let mut scopes = Vec::with_capacity(metadata.classes.len());
        for class in &mut metadata.classes {
            let Some(scope) = class.component.as_mut().and_then(|component| component.resolved_declarations.as_mut()) else {
                scopes.push(None);
                continue;
            };
            let mut numbers = Vec::with_capacity(scope.len());
            for declaration in std::mem::take(scope) {
                self.json.clear();
                serde_json::to_writer(&mut self.json, &declaration).map_err(|error| Error::from_reason(error.to_string()))?;
                let hash = SipHasher13::new().hash(&self.json).as_u128();
                let next = self.numbers.len() as u32;
                let number = *self.numbers.entry(hash).or_insert(next);
                if number == next {
                    added.push(declaration);
                }
                numbers.push(number);
            }
            scopes.push(Some(Uint32Array::new(numbers)));
        }
        Ok(Some(NumberedMetadata { metadata, scopes, added }))
    }
}
