//! Messages from this worker to the page.
//!
//! These are the renderer's half of the `postMessage` contract. They are all
//! rare (loading progress, one-off milestones, failures); nothing that
//! happens every frame goes through `postMessage` — that is what the bridge
//! block is for. The Settings messages (`settings-options`, `aa-compile-*`)
//! and the stats report (`stats`, about once a second) are
//! awsm-renderer-kit's, posted with its `post_to_page` / `post_report`.

use wasm_bindgen::{JsCast, JsValue};
use web_sys::DedicatedWorkerGlobalScope;

/// `{type: 'progress', message}`: a line for the page's loading overlay.
pub fn post_progress(message: &str) {
    post("progress", &[("message", message.into())]);
}

/// `{type: 'ready'}`: the scene is on screen (after start-up, and again after
/// every scene reload).
pub fn post_ready() {
    post("ready", &[]);
}

/// `{type: 'loading'}`: the scene is about to be loaded again (the app asked
/// for a reload). The page shows its loading screen again, appends the
/// `progress` lines that follow, and hides it on the next `ready`.
pub fn post_loading() {
    post("loading", &[]);
}

/// `{type: 'gpu-lost', reason}`: the WebGPU device is gone (`GPUDevice.lost`;
/// `reason` is "destroyed" or "unknown", the browser's message is in the
/// console). The renderer has stopped drawing; only a page reload brings it
/// back.
pub fn post_gpu_lost(reason: &str) {
    post("gpu-lost", &[("reason", reason.into())]);
}

/// `{type: 'error', message}`: something failed. Also logged to the console,
/// so the failure is visible even if the page does not show it.
pub fn post_error(message: &str) {
    web_sys::console::error_1(&JsValue::from_str(message));
    post("error", &[("message", message.into())]);
}

fn post(kind: &str, fields: &[(&str, JsValue)]) {
    let data = js_sys::Object::new();
    // Setting a plain property on a fresh object cannot fail.
    let _ = js_sys::Reflect::set(&data, &JsValue::from_str("type"), &JsValue::from_str(kind));
    for (name, value) in fields {
        let _ = js_sys::Reflect::set(&data, &JsValue::from_str(name), value);
    }
    // This module only ever runs as a dedicated worker (see web/worker.js).
    let scope: DedicatedWorkerGlobalScope = js_sys::global().unchecked_into();
    // `postMessage` only fails for data that cannot be cloned; strings,
    // numbers and booleans can.
    let _ = scope.post_message(&data);
}
