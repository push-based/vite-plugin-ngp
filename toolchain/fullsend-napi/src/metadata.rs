//! The part of a file's analysis that the plugin reads: `AnalysisResult` in ngp-api.ts, field for
//! field. The whole of it is mostly what the compile needs, which stays here. For an app of 5,000
//! components that's 78 MB of JSON, parsed on Node's main thread while everything else waits.

use ng_analyze::types::metadata::{DeclaringNgModule, ReferenceMetadata, SpanMetadata, UrlMetadata};
use ng_analyze::AnalysisResult;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMetadata<'a> {
    file_path: &'a str,
    classes: Vec<Class<'a>>,
    #[serde(skip_serializing_if = "<[String]>::is_empty")]
    static_dependencies: &'a [String],
    /// Of the whole analysis: fingerprint.rs. Only for a build with an output cache.
    #[serde(skip_serializing_if = "Option::is_none")]
    fingerprint: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Class<'a> {
    symbol_id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    class_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    component: Option<Component<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    directive: Option<Declared<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pipe: Option<Declared<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ng_module: Option<Module<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Component<'a> {
    standalone: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    declaring_ng_module: Option<&'a DeclaringNgModule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resolved_declarations: Option<Vec<Declaration<'a>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    template_span: Option<&'a SpanMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    template_url: Option<&'a UrlMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    encapsulation: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    styles: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    style_urls: Option<&'a [UrlMetadata]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Declaration<'a> {
    declaration_type: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pipe_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ref_in_declaring_module: Option<&'a ReferenceMetadata>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Declared<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    declaring_ng_module: Option<&'a DeclaringNgModule>,
}

#[derive(Serialize)]
struct Module<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    declarations: Option<&'a [ReferenceMetadata]>,
}

impl<'a> FileMetadata<'a> {
    pub fn new(file: &'a AnalysisResult, fingerprint: Option<String>) -> Self {
        let classes = file.classes.iter().map(|class| Class {
            symbol_id: class.symbol_id,
            class_name: class.class_name.as_deref(),
            component: class.component.as_ref().map(|component| Component {
                standalone: component.standalone,
                declaring_ng_module: component.declaring_ng_module.as_ref(),
                resolved_declarations: component.resolved_declarations.as_ref().map(|declarations| {
                    let declarations = declarations.iter().map(|declaration| Declaration {
                        declaration_type: &declaration.declaration_type,
                        pipe_name: declaration.pipe_name.as_deref(),
                        ref_in_declaring_module: declaration.ref_in_declaring_module.as_ref(),
                    });
                    declarations.collect()
                }),
                template_span: component.template_span.as_ref(),
                template_url: component.template_url.as_ref(),
                encapsulation: component.encapsulation,
                styles: component.styles.as_deref(),
                style_urls: component.style_urls.as_deref(),
            }),
            directive: class.directive.as_ref().map(|directive| Declared { declaring_ng_module: directive.declaring_ng_module.as_ref() }),
            pipe: class.pipe.as_ref().map(|pipe| Declared { declaring_ng_module: pipe.declaring_ng_module.as_ref() }),
            ng_module: class.ng_module.as_ref().map(|module| Module { declarations: module.declarations.as_deref() }),
        });
        FileMetadata { file_path: &file.file_path, classes: classes.collect(), static_dependencies: &file.static_dependencies, fingerprint }
    }
}
