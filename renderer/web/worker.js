// Entry script of the render worker.
//
// The page starts it with
//
//     new Worker('renderer/worker.js', { type: 'module' })
//
// (with ?forward or ?forward&prepass to draw another way: kit/graphics.js)
//
// and the build puts this file next to `renderer.js` and `renderer_bg.wasm`,
// the wasm-bindgen output of the Rust crate in `renderer/`. Everything of
// substance happens in that Rust code. This file only loads it and passes the
// page's messages on:
//
//     { type: 'init', canvas, baseUrl, width, height, aa }  →  init(...)
//     { type: 'resize', width, height }                     →  resize(...)
//     { type: 'attach', memory, bridgePtr }                 →  attach(...)
//     { type: 'detach' }                                    →  detach()
//     { type: 'anti-alias', mode }, { type: 'taa-scale', scale },
//     { type: 'stats-view', … }, { type: 'stats-page', … }  →  kit(message)
//     { type: 'graphics', id, values }, { type: 'measure', … }  →  graphics(message)
//
// Those for `kit` are awsm-renderer-kit's (Settings and the stats panel), and
// like those for `graphics` they are passed on whole. Messages back to the page
// (`settings-options`, `loading`, `progress`, `ready`, `aa-compile-start`,
// `aa-compile-progress`, `aa-compile-done`, `graphics-options`,
// `graphics-done`, `measured`, `stats`, `gpu-lost`, `error`) are posted by the
// Rust code itself; the ones sent from here are `error` and `download` (below).
//
// Start-up does not wait in line. The moment this script runs it starts, side
// by side:
//
//   * the wasm module's download (compiled as it streams in), rather than
//     after `renderer.js` has arrived and asked for it;
//   * the scene bundle (early.js): `scene.toml`, then the pack files it lists
//     (most of the bytes of a first visit), rather than after the module is
//     compiled, the GPU device made and the core pipelines started. The Rust
//     loader takes them from here (`takeEarlyAsset`, renderer/src/early.rs)
//     instead of fetching them itself; anything not started here, or that
//     failed here, it fetches as before. Their progress goes to the page as
//     `{ type: 'download', loaded, total }` (bytes of the packs).

const wasmResponse = fetch(new URL('renderer_bg.wasm', import.meta.url));
wasmResponse.catch(() => {}); // reported once, by the instantiation below
const bindings = import('./renderer.js');
// Imported like this, not statically: a static import would hold back the wasm
// download above by a round trip.
const early = import('./early.js').then(({ prefetchBundle }) =>
    prefetchBundle(new URL('../bundle/', import.meta.url), {
        post: (message) => self.postMessage(message),
        warn: (text) => console.warn(text),
    }),
);
early.catch((error) => console.warn('render worker: no early download', error));

// The Rust loader's way in (renderer/src/early.rs): a promise of the bytes of
// `url` (absolute) as a Uint8Array if this script started fetching them, of
// undefined otherwise. Each is handed over once: a later load (the scene
// reloaded) fetches afresh.
self.takeEarlyAsset = (url) => early.then((bundle) => bundle.take(String(url)), () => undefined);

// The renderer could not start: the early downloads are no use now. (The Rust
// code calls it too: most of its start-up fails outside a message handler.)
function dropEarly(reason) {
    early.then((bundle) => bundle.clear(reason), () => {});
}
self.dropEarlyAssets = dropEarly;

let init, resize, attach, detach, kit, graphics;

// The page does not wait for the wasm module before it starts sending, so
// messages can arrive while the module is still downloading and compiling.
// They are kept here, in order, and delivered once it is ready.
let queued = [];
let ready = false;

function reportError(error) {
    const message = error instanceof Error ? error.message : String(error);
    self.postMessage({ type: 'error', message: `render worker: ${message}` });
}

function deliver(message) {
    try {
        switch (message.type) {
            case 'init':
                init(
                    message.canvas,
                    message.baseUrl,
                    message.width,
                    message.height,
                    String(message.aa),
                );
                break;
            case 'resize':
                resize(message.width, message.height);
                break;
            case 'anti-alias':
            case 'taa-scale':
            case 'stats-view':
            case 'stats-page':
                kit(message);
                break;
            case 'graphics':
            case 'measure':
                graphics(message);
                break;
            case 'attach':
                attach(message.memory, message.bridgePtr);
                break;
            case 'detach':
                detach();
                break;
            default:
                console.warn('render worker: ignoring unknown message', message);
        }
    } catch (error) {
        if (message.type === 'init') dropEarly('init failed');
        reportError(error);
    }
}

// Installed before anything asynchronous happens, so no message is missed.
self.onmessage = (event) => {
    if (ready) {
        deliver(event.data);
    } else if (queued) {
        queued.push(event.data);
    }
};

// Failures that happen outside a message handler (in the frame callback, or
// in the asynchronous scene load) surface as these two events. Forward them,
// so the page hears about every failure through the same `error` message.
//
// When the Rust code panics it posts its own `error` first, with the panic
// message, and then aborts; the abort arrives here as a second, less specific
// error ("unreachable"). The first message is the informative one.
self.addEventListener('error', (event) => {
    dropEarly('the renderer failed');
    reportError(event.error ?? event.message);
});
self.addEventListener('unhandledrejection', (event) => {
    dropEarly('the renderer failed');
    reportError(event.reason);
});

// The bindings, then the module from the download started above.
bindings
    .then((module) => {
        ({ init, resize, attach, detach, kit, graphics } = module);
        return module.default({ module_or_path: wasmResponse });
    })
    .then(
        () => {
            ready = true;
            const messages = queued;
            queued = null;
            messages.forEach(deliver);
        },
        (error) => {
            // Without the module nothing can be delivered; drop what was queued.
            queued = null;
            dropEarly('the renderer module did not load');
            reportError(error);
        },
    );
