//! Component styles the plugin compiled (Sass, PostCSS), given to full-send through its own hook,
//! `AnalysisHost::transform_style`. The plugin has a file's styles before it asks for the compile,
//! so they're put here first, and every request is answered from here without going back to
//! JavaScript.

use std::collections::HashMap;
use std::future::{poll_fn, Future};
use std::pin::pin;
use std::sync::RwLock;
use std::task::Poll;

use ng_analyze::{
    BatchingHost, HostBatchResults, StyleOrigin, StyleTransformRequest, WireSlotOutcome,
    WireStyleTransformResult,
};
use serde::Deserialize;

/// One file's compiled styles, as the plugin sends them.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FileStyles {
    /// Each class's inline `styles`, in order.
    inline: HashMap<String, Vec<String>>,
    /// `styleUrl` files by resolved path.
    external: HashMap<String, String>,
}

#[derive(Default)]
pub struct Styles {
    /// By component file, class and place in `styles`.
    inline: RwLock<HashMap<(String, String, u32), String>>,
    external: RwLock<HashMap<String, String>>,
}

impl Styles {
    pub fn set(&self, file: &str, styles: FileStyles) {
        if !styles.inline.is_empty() {
            let mut inline = self.inline.write().unwrap();
            for (class, list) in styles.inline {
                for (index, css) in list.into_iter().enumerate() {
                    inline.insert((file.to_string(), class.clone(), index as u32), css);
                }
            }
        }
        if !styles.external.is_empty() {
            self.external.write().unwrap().extend(styles.external);
        }
    }

    /// `None` keeps the text as written, as hybrid does for a template's `<style>` blocks. A
    /// component's own style the plugin didn't send is an error, not raw Sass in the output.
    fn answer(&self, req: &StyleTransformRequest) -> Option<WireSlotOutcome<WireStyleTransformResult>> {
        let css = match req.origin {
            StyleOrigin::Template => return None,
            StyleOrigin::Component => self
                .inline
                .read()
                .unwrap()
                .get(&(req.containing_file.to_string(), req.class_name.clone(), req.index))
                .cloned(),
            StyleOrigin::External => {
                let path = req.resource_path.as_ref()?.to_string();
                self.external.read().unwrap().get(&path).cloned()
            }
        };
        Some(match css {
            Some(code) => WireSlotOutcome::Ok(WireStyleTransformResult { code }),
            None => WireSlotOutcome::Error {
                error: format!(
                    "vite-plugin-ngp sent no compiled CSS for style {} of {} in {}",
                    req.index, req.class_name, req.containing_file
                ),
            },
        })
    }

    /// Runs `work` to its end on this thread, answering what it asks the host. The host is shared,
    /// so this may answer another thread's request, whose own waker then resumes it.
    pub fn drive<T>(&self, host: Option<&BatchingHost>, work: impl Future<Output = T>) -> T {
        let mut work = pin!(work);
        futures::executor::block_on(poll_fn(|cx| loop {
            if let Poll::Ready(value) = work.as_mut().poll(cx) {
                return Poll::Ready(value);
            }
            let Some(batch) = host.and_then(BatchingHost::take_pending_batch) else {
                return Poll::Pending;
            };
            let results = HostBatchResults {
                transform_style: batch.transform_style.iter().map(|req| self.answer(req)).collect(),
                ..Default::default()
            };
            host.unwrap()
                .provide_results(batch.id, results)
                .expect("one answer per request");
        }))
    }
}
