//! The scene bundle's files that `web/worker.js` started downloading the
//! moment the worker started, before this module was even compiled.
//!
//! On a first visit most of the start-up is downloading: the bundle's pack
//! blobs are most of the bytes. Fetched from here, they would only start once
//! this module is compiled, the GPU device made and `scene.toml` fetched and
//! parsed; started by the worker's script, they download while all of that
//! happens (only once WebGPU has found an adapter: a browser that cannot run
//! the renderer does not download the bundle). The script keeps them by
//! absolute URL behind `self.takeEarlyAsset(url)`, a promise of the bytes (a
//! `Uint8Array`) or of `undefined`; [`take`] collects one. Each is handed over
//! once: a later load (the scene reloaded) fetches afresh, as does anything
//! the script did not start or that failed there.

use awsm_renderer_scene_loader::assets::HttpAssets;
use awsm_renderer_scene_loader::SceneAssets;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;

/// The bytes of `url` (absolute) if the worker's script has them on the way,
/// once they are in; `None` if it does not, or if its download failed (the
/// caller then fetches as before).
pub async fn take(url: &str) -> Option<Vec<u8>> {
    let take = js_sys::Reflect::get(&js_sys::global(), &JsValue::from_str("takeEarlyAsset"))
        .ok()?
        .dyn_into::<js_sys::Function>()
        .ok()?;
    let promise = take
        .call1(&JsValue::NULL, &JsValue::from_str(url))
        .ok()?
        .dyn_into::<js_sys::Promise>()
        .ok()?;
    match JsFuture::from(promise).await {
        Ok(bytes) => bytes
            .dyn_into::<js_sys::Uint8Array>()
            .ok()
            .map(|bytes| bytes.to_vec()),
        Err(err) => {
            tracing::warn!("early download of {url} failed ({err:?}); fetching it again");
            None
        }
    }
}

/// Stops the downloads nobody will collect any more.
pub fn drop_all(reason: &str) {
    if let Ok(drop) = js_sys::Reflect::get(&js_sys::global(), &JsValue::from_str("dropEarlyAssets"))
        .and_then(|drop| drop.dyn_into::<js_sys::Function>())
    {
        let _ = drop.call1(&JsValue::NULL, &JsValue::from_str(reason));
    }
}

/// The loader's asset source: [`HttpAssets`] for `bundle_url`, except that a
/// file the worker's script is already downloading is taken from there.
pub struct EarlyAssets {
    bundle_url: String,
    http: HttpAssets,
}

impl EarlyAssets {
    /// `bundle_url`: the bundle's absolute URL, without a trailing `/`.
    pub fn new(bundle_url: String) -> Self {
        Self {
            http: HttpAssets::new(bundle_url.clone()),
            bundle_url,
        }
    }
}

impl SceneAssets for EarlyAssets {
    async fn fetch(&self, path: &str) -> anyhow::Result<Vec<u8>> {
        if let Some(bytes) = take(&format!("{}/{path}", self.bundle_url)).await {
            return Ok(bytes);
        }
        self.http.fetch(path).await
    }

    fn asset_url(&self, path: &str) -> Option<String> {
        self.http.asset_url(path)
    }
}
