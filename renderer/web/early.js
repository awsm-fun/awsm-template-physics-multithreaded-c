// early.js — the scene bundle's early download, for the render worker
// (worker.js). Plain logic over `fetch`: no worker globals at the top level,
// so dom/test/ can import it under node with a stand-in fetch.
//
// The moment the worker starts, `prefetchBundle` fetches `scene.toml`, then
// the pack blobs it lists (most of a first visit's bytes), while the wasm
// module downloads and compiles and the GPU device is made. The Rust loader
// takes them through `take(url)` (worker.js's `self.takeEarlyAsset`,
// renderer/src/early.rs): a promise of the bytes, or of undefined when this
// did not start that URL. Each is handed over once; anything not started
// here, or that failed here, the loader fetches itself.
//
// The packs' progress goes to the page as `{ type: 'download', loaded, total }`
// (bytes), and `{ type: 'download', loaded, total, stopped: true }` once this
// will say no more before they are all in (one failed, or the early
// downloads were dropped). The page (dom/runtime/main.js) ignores both: they
// are there for a loading screen with a bar, which should hide it then rather
// than leave it frozen.

// `scene.toml`'s pack table: the byte size of each `assets/pack-<n>.bin`, in
// order (the `[pack]` table the editor's bake writes at the end of the file).
// Empty when there is none: then nothing more is fetched early.
export function packSizes(toml) {
    const table = /^\[pack\][ \t]*\r?\n[ \t]*packs[ \t]*=[ \t]*\[([^\]]*)\]/m.exec(toml);
    if (!table) return [];
    const sizes = table[1]
        .split(',')
        .map((word) => word.trim())
        .filter((word) => word !== '')
        .map(Number);
    return sizes.every((size) => Number.isSafeInteger(size) && size >= 0) ? sizes : [];
}

// The whole body of `url` as a Uint8Array, read as it streams in. `size`, if
// known, sizes the buffer up front; `onBytes(n)` hears of each chunk (n < 0:
// bytes counted before that no longer count). A body whose length is not
// `size` (a stale or cut-short cached copy) is fetched once more, past the
// HTTP cache (`cache: 'reload'`), and that copy is handed over, whatever its
// length: the loader checks what it is given.
export async function download(url, { cache = 'default', size = 0, onBytes = null, signal = undefined, fetchFn = fetch } = {}) {
    const once = async (mode) => {
        const response = await fetchFn(url, { cache: mode, signal });
        if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`);
        if (!response.body || !onBytes) return new Uint8Array(await response.arrayBuffer());
        const reader = response.body.getReader();
        let bytes = new Uint8Array(size);
        let at = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (at + value.length > bytes.length) {
                const grown = new Uint8Array(Math.max(at + value.length, bytes.length * 2));
                grown.set(bytes.subarray(0, at));
                bytes = grown;
            }
            bytes.set(value, at);
            at += value.length;
            onBytes(value.length);
        }
        return at === bytes.length ? bytes : bytes.slice(0, at);
    };
    const bytes = await once(cache);
    if (!size || bytes.length === size) return bytes;
    if (onBytes) onBytes(-bytes.length);
    return once('reload');
}

// Tells the page how far the packs have come (`post`): at most ~5 times a
// second, and once at the end. `stop()` says it will not get further.
export function downloadProgress(total, post, now = () => performance.now()) {
    let loaded = 0;
    let postedAt = -Infinity;
    let stopped = false;
    const report = (n) => {
        if (stopped) return;
        loaded = Math.max(0, loaded + n);
        const t = now();
        if (loaded < total && t - postedAt < 200) return;
        postedAt = t;
        post({ type: 'download', loaded: Math.min(loaded, total), total });
    };
    report.stop = () => {
        if (stopped || total <= 0) return;
        stopped = true;
        post({ type: 'download', loaded: Math.min(loaded, total), total, stopped: true });
    };
    return report;
}

// Starts the bundle's download (once WebGPU has an adapter: a browser that
// cannot run the renderer must not download the bundle first). `bundleUrl`:
// a URL ending in `/`. Returns { take(url), clear(reason) }.
//   post(message)  to the page (the progress)
//   warn(text)     a console warning
//   gpu            navigator.gpu (or a stand-in)
export function prefetchBundle(bundleUrl, { post = () => {}, warn = () => {}, gpu = globalThis.navigator?.gpu, fetchFn = fetch, now } = {}) {
    const pending = new Map(); // absolute URL → Promise<Uint8Array>
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    const tomlUrl = new URL('scene.toml', bundleUrl).href;
    let progress = null;
    let cleared = false;
    const start = () => {
        if (cleared) return;
        // As the loader fetches it: revalidated, so a re-exported scene shows
        // on a plain reload.
        const toml = download(tomlUrl, { cache: 'no-cache', signal: abort?.signal, fetchFn });
        toml.catch(() => {}); // the loader fetches the toml itself, and says why it failed
        pending.set(tomlUrl, toml);
        // Registered before the loader can have asked for the toml, so the
        // packs are in `pending` before its await of the toml resumes.
        toml.then(
            (bytes) => {
                if (cleared) return;
                const sizes = packSizes(new TextDecoder().decode(bytes));
                const total = sizes.reduce((sum, size) => sum + size, 0);
                progress = downloadProgress(total, post, now);
                sizes.forEach((size, i) => {
                    const url = new URL(`assets/pack-${i}.bin`, bundleUrl).href;
                    const pack = download(url, { size, onBytes: progress, signal: abort?.signal, fetchFn });
                    // The loader fetches it itself instead, without a bar.
                    pack.catch(() => progress.stop());
                    pending.set(url, pack);
                });
            },
            () => {},
        );
    };
    let started;
    try {
        started = Promise.resolve(gpu?.requestAdapter?.() ?? null).then(
            (adapter) => {
                if (adapter) start();
            },
            () => {},
        );
    } catch {
        started = Promise.resolve();
    }
    const clear = (reason) => {
        if (cleared) return;
        cleared = true;
        if (pending.size) warn(`render worker: dropping the early downloads (${reason}): ${[...pending.keys()].join(', ')}`);
        pending.clear();
        abort?.abort();
        progress?.stop();
    };
    return {
        // A promise of the bytes, or of undefined: nothing started for `url`.
        // A miss on `scene.toml` with downloads waiting means the loader is
        // not after this bundle (another URL): they are dropped.
        take(url) {
            return started.then(() => {
                const bytes = pending.get(url);
                if (bytes) {
                    pending.delete(url);
                    return bytes;
                }
                if (url.endsWith('/scene.toml') && pending.size) clear(`the loader asked for ${url}`);
                return undefined;
            });
        },
        clear,
    };
}
