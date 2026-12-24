// The render worker's early download of the scene bundle
// (renderer/web/early.js): the pack table, each download handed over once, a
// failed one left to the Rust loader (its own fetch) with the bar told to
// stop, a body of the wrong size fetched again past the cache, and the
// downloads dropped when the loader is not after them.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { download, packSizes, prefetchBundle } = await import('../../renderer/web/early.js');

const BUNDLE = 'https://game.test/bundle/';
const TOML = `${BUNDLE}scene.toml`;
const PACK = (i) => `${BUNDLE}assets/pack-${i}.bin`;
const toml = (sizes) => `[scene]\nname = "x"\n\n[pack]\npacks = [${sizes.join(', ')}]\n`;
const bytes = (n, fill = 7) => new Uint8Array(n).fill(fill);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A stand-in server: `files` maps URL → body (Uint8Array or string) or an
// Error to fail with; every request is logged with its cache mode.
function server(files) {
  const log = [];
  const fetchFn = async (url, init = {}) => {
    log.push({ url, cache: init.cache });
    const body = typeof files[url] === 'function' ? files[url](init) : files[url];
    if (body instanceof Error) throw body;
    if (body === undefined) return new Response('', { status: 404 });
    return new Response(body);
  };
  return { fetchFn, log };
}
const gpu = { requestAdapter: async () => ({}) };

test('the pack table: sizes in order, or none', () => {
  assert.deepEqual(packSizes(toml([10, 20, 30])), [10, 20, 30]);
  assert.deepEqual(packSizes('[pack]\r\npacks = [ 5 ,6, ]\n'), [5, 6]);
  assert.deepEqual(packSizes('[scene]\nname = "no packs"\n'), []);
  assert.deepEqual(packSizes('[pack]\npacks = [1, -2]\n'), []);
  assert.deepEqual(packSizes('[pack]\npacks = [1.5]\n'), []);
});

test('each file is handed over once; a second ask, or an unknown file, gets undefined', async () => {
  const { fetchFn, log } = server({ [TOML]: toml([3, 4]), [PACK(0)]: bytes(3), [PACK(1)]: bytes(4) });
  const posts = [];
  const early = prefetchBundle(BUNDLE, { gpu, fetchFn, post: (m) => posts.push(m) });
  const first = await early.take(TOML);
  assert.equal(new TextDecoder().decode(first), toml([3, 4]));
  assert.deepEqual([...(await early.take(PACK(0)))], [7, 7, 7]);
  assert.equal(await early.take(PACK(0)), undefined);
  assert.equal((await early.take(PACK(1))).length, 4);
  assert.equal(await early.take(`${BUNDLE}assets/other.png`), undefined);
  assert.equal(await early.take(TOML), undefined); // a later load fetches afresh
  assert.deepEqual(log.map((r) => [r.url, r.cache]), [[TOML, 'no-cache'], [PACK(0), 'default'], [PACK(1), 'default']]);
  // the bar's last word: everything
  assert.deepEqual(posts.at(-1), { type: 'download', loaded: 7, total: 7 });
});

test('a failed pack rejects (the loader fetches it itself) and the bar is told to stop', async () => {
  const { fetchFn } = server({ [TOML]: toml([3, 4]), [PACK(0)]: new Error('offline'), [PACK(1)]: bytes(4) });
  const posts = [];
  const early = prefetchBundle(BUNDLE, { gpu, fetchFn, post: (m) => posts.push(m) });
  await early.take(TOML);
  await assert.rejects(early.take(PACK(0)), /offline/);
  assert.ok(posts.some((m) => m.stopped === true), 'a stopped message');
  // the other pack still arrives, but the bar says no more
  assert.equal((await early.take(PACK(1))).length, 4);
  assert.equal(posts.filter((m) => m.stopped).length, 1);
  assert.ok(posts.indexOf(posts.find((m) => m.stopped)) === posts.length - 1);
});

test('an HTTP error on the toml rejects (the loader fetches it and says why); nothing else starts', async () => {
  const { fetchFn, log } = server({});
  const early = prefetchBundle(BUNDLE, { gpu, fetchFn });
  await assert.rejects(early.take(TOML), /HTTP 404/);
  await settle();
  assert.deepEqual(log.map((r) => r.url), [TOML]);
});

test('no WebGPU adapter: nothing is downloaded', async () => {
  const { fetchFn, log } = server({ [TOML]: toml([3]) });
  const early = prefetchBundle(BUNDLE, { gpu: { requestAdapter: async () => null }, fetchFn });
  assert.equal(await early.take(TOML), undefined);
  const none = prefetchBundle(BUNDLE, { gpu: undefined, fetchFn });
  assert.equal(await none.take(TOML), undefined);
  assert.equal(log.length, 0);
});

test('the loader asking for another scene.toml drops the early downloads, with a warning', async () => {
  const { fetchFn } = server({ [TOML]: toml([3]), [PACK(0)]: bytes(3) });
  const warnings = [];
  const posts = [];
  const early = prefetchBundle(BUNDLE, { gpu, fetchFn, warn: (w) => warnings.push(w), post: (m) => posts.push(m) });
  await settle();
  await settle();
  assert.equal(await early.take('https://elsewhere.test/bundle/scene.toml'), undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /dropping the early downloads/);
  assert.equal(await early.take(TOML), undefined);
  assert.equal(await early.take(PACK(0)), undefined);
});

test('clear() (the renderer did not start) drops what waits and stops the bar', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { fetchFn } = server({
    [TOML]: toml([3]),
    // a pack that never finishes on its own
    [PACK(0)]: (init) =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes(1));
          init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
          gate.then(() => {
            try {
              controller.close();
            } catch {
              // errored by the abort
            }
          });
        },
      }),
  });
  const posts = [];
  const early = prefetchBundle(BUNDLE, { gpu, fetchFn, post: (m) => posts.push(m), warn: () => {} });
  await early.take(TOML);
  await settle();
  early.clear('init failed');
  assert.equal(await early.take(PACK(0)), undefined);
  assert.equal(posts.at(-1).stopped, true);
  release();
});

test('a body shorter than the table says is fetched once more, past the cache', async () => {
  let calls = 0;
  const { fetchFn, log } = server({
    [PACK(0)]: () => {
      calls += 1;
      return calls === 1 ? bytes(2) : bytes(5, 9);
    },
  });
  const counted = [];
  const got = await download(PACK(0), { size: 5, onBytes: (n) => counted.push(n), fetchFn });
  assert.deepEqual([...got], [9, 9, 9, 9, 9]);
  assert.deepEqual(log.map((r) => r.cache), ['default', 'reload']);
  assert.equal(counted.reduce((a, b) => a + b, 0), 5, 'progress counts the second copy only');
  // the right size: one request
  const once = server({ [PACK(0)]: bytes(5) });
  await download(PACK(0), { size: 5, onBytes: () => {}, fetchFn: once.fetchFn });
  assert.equal(once.log.length, 1);
});
