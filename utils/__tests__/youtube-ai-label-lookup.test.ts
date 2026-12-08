import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  STORAGE_KEY_YT_AI_LABEL_CACHE,
  STORAGE_KEY_YT_AI_LABEL_PAUSED_AT,
  STORAGE_KEY_YT_INNERTUBE_CONFIG,
  YT_AI_LABEL_CACHE_MAX,
} from '../constants';
import {
  type CacheEntry,
  type LabelStore,
  type LookupDeps,
  createYouTubeAiLabelLookup as createFullLookup,
} from '../youtube-ai-label-lookup';
import { NextRefusedError } from '../tab-fetch';

/** Most tests only care whether the video is labelled. */
function createYouTubeAiLabelLookup(deps: LookupDeps) {
  const lookup = createFullLookup(deps);
  return async (videoId: string) => (await lookup(videoId, deps.fetch)).labelled;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const HOME_HTML =
  '<script>ytcfg.set({"INNERTUBE_API_KEY":"k123","INNERTUBE_CLIENT_VERSION":"2.20261201.00.00"});</script>';
const LABELLED = readFileSync(new URL('./fixtures/yt-next-labelled.json', import.meta.url), 'utf8');
const PLAIN = readFileSync(new URL('./fixtures/yt-next-plain.json', import.meta.url), 'utf8');

class MemoryStore implements LabelStore {
  data = new Map<string, unknown>();
  getItem<T>(key: string): Promise<T | null> {
    return Promise.resolve((this.data.get(key) as T | undefined) ?? null);
  }
  setItem<T>(key: string, value: T): Promise<void> {
    this.data.set(key, structuredClone(value));
    return Promise.resolve();
  }
  cache(): Record<string, CacheEntry> {
    return (this.data.get(STORAGE_KEY_YT_AI_LABEL_CACHE) as Record<string, CacheEntry>) ?? {};
  }
}

interface Call {
  url: string;
  init: RequestInit | undefined;
}

type Responder = (url: string, init: RequestInit | undefined) => Promise<Response>;

/** Fake fetch: answers the homepage with HOME_HTML and `next` with the given body or responder. */
function fakeFetch(next: string | Responder, home: string = HOME_HTML) {
  const calls: Call[] = [];
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === 'https://www.youtube.com/') return Promise.resolve(new Response(home));
    if (typeof next === 'string') return Promise.resolve(new Response(next));
    return next(url, init);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function setup(next: string | Responder, home?: string) {
  const store = new MemoryStore();
  const clock = { now: 1_000_000_000_000 };
  const { fetch, calls } = fakeFetch(next, home);
  const lookup = createYouTubeAiLabelLookup({ fetch, store, now: () => clock.now });
  return { store, clock, calls, lookup };
}

const nextCalls = (calls: Call[]) => calls.filter((c) => c.url.includes('/youtubei/v1/next'));

test('labelled video → true, cached 30 days', async () => {
  const { clock, calls, lookup } = setup(LABELLED);
  assert.equal(await lookup('ZKyeAdWFhV4'), true);
  assert.equal(calls.length, 2);

  clock.now += 29 * DAY;
  assert.equal(await lookup('ZKyeAdWFhV4'), true);
  assert.equal(calls.length, 2);

  clock.now += 2 * DAY;
  assert.equal(await lookup('ZKyeAdWFhV4'), true);
  assert.equal(nextCalls(calls).length, 2);
});

test('unlabelled → false, re-checked after 1 day', async () => {
  const { clock, calls, lookup } = setup(PLAIN);
  const start = clock.now;
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(nextCalls(calls).length, 1);

  clock.now = start + 23 * HOUR;
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(nextCalls(calls).length, 1);

  clock.now = start + 25 * HOUR;
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(nextCalls(calls).length, 2);
});

test('request shape', async () => {
  const { calls, lookup } = setup(PLAIN);
  await lookup('ZKyeAdWFhV4');
  const call = nextCalls(calls)[0];
  assert.ok(call);
  assert.ok(call.url.startsWith('https://www.youtube.com/youtubei/v1/next?key=k123'), call.url);
  assert.equal(call.init?.method, 'POST');
  const body = JSON.parse(String(call.init?.body)) as {
    context: { client: { clientName: string; clientVersion: string; hl: string; gl: string } };
    videoId: string;
  };
  assert.equal(body.context.client.clientName, 'WEB');
  assert.equal(body.context.client.clientVersion, '2.20261201.00.00');
  assert.equal(body.context.client.hl, 'en');
  assert.equal(body.context.client.gl, 'US');
  assert.equal(body.videoId, 'ZKyeAdWFhV4');
});

test('config is reused', async () => {
  const { store, calls, lookup } = setup(PLAIN);
  await lookup('aaaaaaaaaaa');
  await lookup('bbbbbbbbbbb');
  assert.equal(calls.filter((c) => c.url === 'https://www.youtube.com/').length, 1);
  assert.deepEqual(store.data.get(STORAGE_KEY_YT_INNERTUBE_CONFIG), {
    apiKey: 'k123',
    clientVersion: '2.20261201.00.00',
  });
});

test('stale key → refresh once, then succeed', async () => {
  let n = 0;
  const { calls, lookup } = setup(() =>
    Promise.resolve(n++ === 0 ? new Response('', { status: 403 }) : new Response(LABELLED)),
  );
  assert.equal(await lookup('ZKyeAdWFhV4'), true);
  assert.deepEqual(
    calls.map((c) => (c.url === 'https://www.youtube.com/' ? 'home' : 'next')),
    ['home', 'next', 'home', 'next'],
  );
});

test('stale key twice → false, 4 fetches, nothing cached', async () => {
  const { store, calls, lookup } = setup(() => Promise.resolve(new Response('', { status: 403 })));
  assert.equal(await lookup('ZKyeAdWFhV4'), false);
  assert.equal(calls.length, 4);
  assert.deepEqual(store.cache(), {});
});

test('network error → false, not cached', async () => {
  const { store, lookup } = setup(() => Promise.reject(new TypeError('NetworkError')));
  assert.equal(await lookup('ZKyeAdWFhV4'), false);
  assert.deepEqual(store.cache(), {});
});

test('consent page → false, not cached', async () => {
  const { store, calls, lookup } = setup(
    LABELLED,
    '<html><form action="https://consent.youtube.com/save"></form></html>',
  );
  assert.equal(await lookup('ZKyeAdWFhV4'), false);
  assert.equal(nextCalls(calls).length, 0);
  assert.deepEqual(store.cache(), {});
});

test('non-JSON next → false, not cached', async () => {
  const { store, lookup } = setup('<html>not json</html>');
  assert.equal(await lookup('ZKyeAdWFhV4'), false);
  assert.deepEqual(store.cache(), {});
});

test('timeout → false, not cached', async () => {
  const store = new MemoryStore();
  let signal: AbortSignal | null | undefined;
  const { fetch } = fakeFetch((_url, init) => {
    signal = init?.signal;
    return new Promise<Response>(() => {});
  });
  const lookup = createYouTubeAiLabelLookup({ fetch, store, now: () => 0, timeoutMs: 20 });
  const started = Date.now();
  assert.equal(await lookup('ZKyeAdWFhV4'), false);
  assert.ok(Date.now() - started < 1000);
  assert.ok(signal, 'fetch got an AbortSignal');
  assert.equal(signal.aborted, true);
  assert.deepEqual(store.cache(), {});
});

test('cache cap drops the oldest entry', async () => {
  const { store, clock, lookup } = setup(PLAIN);
  const full: Record<string, CacheEntry> = {};
  for (let i = 0; i < YT_AI_LABEL_CACHE_MAX; i++) {
    full[`id${i}`] = { labelled: true, checkedAt: clock.now - 1000 + (i === 7 ? -5000 : i) };
  }
  await store.setItem(STORAGE_KEY_YT_AI_LABEL_CACHE, full);
  await lookup('newvideo123');
  const cache = store.cache();
  assert.equal(Object.keys(cache).length, YT_AI_LABEL_CACHE_MAX);
  assert.equal('id7' in cache, false);
  assert.ok('newvideo123' in cache);
});

test('concurrent calls share one request', async () => {
  const { calls, lookup } = setup(LABELLED);
  const [a, b] = await Promise.all([lookup('ZKyeAdWFhV4'), lookup('ZKyeAdWFhV4')]);
  assert.equal(a, true);
  assert.equal(b, true);
  assert.equal(nextCalls(calls).length, 1);
});

test('timeout covers a stalled response body', async () => {
  const store = new MemoryStore();
  const stalled = () =>
    Promise.resolve(new Response(new ReadableStream({ start() {} }), { status: 200 }));
  const { fetch, calls } = fakeFetch(stalled);
  const lookup = createYouTubeAiLabelLookup({ fetch, store, now: () => 0, timeoutMs: 30 });
  const started = Date.now();
  assert.equal(await lookup('ZKyeAdWFhV4'), false);
  assert.ok(Date.now() - started < 1000);
  assert.equal(await lookup('ZKyeAdWFhV4'), false);
  assert.equal(nextCalls(calls).length, 2, 'the hung lookup is not kept in flight');
});

test('timeout bounds the whole lookup, not each request', async () => {
  const store = new MemoryStore();
  let n = 0;
  const calls: string[] = [];
  const slowFetch = ((input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const body = url === 'https://www.youtube.com/' ? HOME_HTML : n++ === 0 ? '' : LABELLED;
    const status = body === '' ? 403 : 200;
    return new Promise<Response>((resolve) =>
      setTimeout(() => resolve(new Response(body, { status })), 25),
    );
  }) as typeof globalThis.fetch;
  const lookup = createYouTubeAiLabelLookup({
    fetch: slowFetch,
    store,
    now: () => 0,
    timeoutMs: 60,
  });
  assert.equal(await lookup('ZKyeAdWFhV4'), false);
  assert.deepEqual(store.cache(), {});
});

test('config failure pauses lookups for an hour', async () => {
  const { clock, calls, lookup } = setup(
    LABELLED,
    '<html><form action="https://consent.youtube.com/save"></form></html>',
  );
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(calls.length, 1);

  clock.now += 59 * 60 * 1000;
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(calls.length, 1);

  clock.now += 2 * 60 * 1000;
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(calls.length, 2);
});

function failingHomeFetch(home: () => Promise<Response>) {
  const calls: string[] = [];
  const fetch = ((input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    return url === 'https://www.youtube.com/' ? home() : Promise.resolve(new Response(LABELLED));
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

test('a rejected homepage request (consent redirect) also pauses lookups', async () => {
  const store = new MemoryStore();
  const { fetch, calls } = failingHomeFetch(() => Promise.reject(new TypeError('NetworkError')));
  const lookup = createYouTubeAiLabelLookup({ fetch, store, now: () => 0 });
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(calls.length, 1);
});

test('the pause survives a restart of the background script', async () => {
  const store = new MemoryStore();
  const consent = () => Promise.resolve(new Response('<html>consent.youtube.com</html>'));
  const first = failingHomeFetch(consent);
  await createYouTubeAiLabelLookup({ fetch: first.fetch, store, now: () => 0 })('aaaaaaaaaaa');
  const second = failingHomeFetch(consent);
  const lookup = createYouTubeAiLabelLookup({ fetch: second.fetch, store, now: () => 60_000 });
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(second.calls.length, 0);
});

test('our own timeout does not pause lookups', async () => {
  const store = new MemoryStore();
  const { fetch, calls } = failingHomeFetch(() => new Promise<Response>(() => {}));
  const lookup = createYouTubeAiLabelLookup({ fetch, store, now: () => 0, timeoutMs: 20 });
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(calls.length, 2);
});

test('a labelled result carries the video title, also from the cache', async () => {
  const store = new MemoryStore();
  const { fetch, calls } = fakeFetch(LABELLED);
  const lookup = createFullLookup({ fetch, store, now: () => 0 });
  assert.deepEqual(await lookup('ZKyeAdWFhV4', fetch), {
    labelled: true,
    title: 'Example track',
    owner: 'Example Artist - Topic',
  });
  assert.deepEqual(await lookup('ZKyeAdWFhV4', fetch), {
    labelled: true,
    title: 'Example track',
    owner: 'Example Artist - Topic',
  });
  assert.equal(nextCalls(calls).length, 1);
});

test('a cached label without a title is looked up again', async () => {
  const store = new MemoryStore();
  await store.setItem(STORAGE_KEY_YT_AI_LABEL_CACHE, {
    ZKyeAdWFhV4: { labelled: true, checkedAt: 0 },
  });
  const { fetch, calls } = fakeFetch(LABELLED);
  const lookup = createFullLookup({ fetch, store, now: () => 1000 });
  assert.deepEqual(await lookup('ZKyeAdWFhV4', fetch), {
    labelled: true,
    title: 'Example track',
    owner: 'Example Artist - Topic',
  });
  assert.equal(nextCalls(calls).length, 1);
});

test('a failed lookup has no title', async () => {
  const store = new MemoryStore();
  const { fetch } = fakeFetch(() => Promise.reject(new TypeError('NetworkError')));
  const lookup = createFullLookup({ fetch, store, now: () => 0 });
  assert.deepEqual(await lookup('ZKyeAdWFhV4', fetch), {
    labelled: false,
    title: null,
    owner: null,
  });
});

test('a cached label without the channel is looked up again', async () => {
  const store = new MemoryStore();
  await store.setItem(STORAGE_KEY_YT_AI_LABEL_CACHE, {
    ZKyeAdWFhV4: { labelled: true, checkedAt: 0, title: 'Example track' },
  });
  const { fetch, calls } = fakeFetch(LABELLED);
  const lookup = createFullLookup({ fetch, store, now: () => 1000 });
  assert.equal((await lookup('ZKyeAdWFhV4', fetch)).owner, 'Example Artist - Topic');
  assert.equal(nextCalls(calls).length, 1);
});

test('next goes through the fetch the caller passes, the homepage through deps.fetch', async () => {
  const store = new MemoryStore();
  const home = fakeFetch(() => Promise.reject(new Error('next must not use deps.fetch')));
  const page = fakeFetch(LABELLED);
  const lookup = createFullLookup({ fetch: home.fetch, store, now: () => 0 });
  assert.equal((await lookup('ZKyeAdWFhV4', page.fetch)).labelled, true);
  assert.deepEqual(
    home.calls.map((c) => c.url),
    ['https://www.youtube.com/'],
  );
  assert.equal(page.calls.length, 1);
  assert.equal(nextCalls(page.calls).length, 1);
});

const BLOCK_PAGE = () =>
  Promise.resolve(
    new Response('<html><h1>We&#39;re sorry...</h1></html>', {
      status: 403,
      headers: { 'Content-Type': 'text/html; charset=UTF-8' },
    }),
  );

test('a Google block page → no key refresh, no retry, lookups paused for an hour', async () => {
  const { store, clock, calls, lookup } = setup(BLOCK_PAGE);
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.deepEqual(
    calls.map((c) => (c.url === 'https://www.youtube.com/' ? 'home' : 'next')),
    ['home', 'next'],
  );
  assert.equal(store.data.get(STORAGE_KEY_YT_AI_LABEL_PAUSED_AT), clock.now);
  assert.deepEqual(store.cache(), {});

  clock.now += 59 * 60 * 1000;
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(calls.length, 2);

  clock.now += 2 * 60 * 1000;
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(nextCalls(calls).length, 2);
});

test('429 → no retry, lookups paused', async () => {
  const { store, calls, lookup } = setup(() =>
    Promise.resolve(new Response('{}', { status: 429 })),
  );
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(nextCalls(calls).length, 1);
  assert.notEqual(store.data.get(STORAGE_KEY_YT_AI_LABEL_PAUSED_AT), undefined);
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(nextCalls(calls).length, 1);
});

test('a next request the page could not make → no retry, lookups paused', async () => {
  const { store, calls, lookup } = setup(() => Promise.reject(new NextRefusedError('network')));
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(nextCalls(calls).length, 1);
  assert.notEqual(store.data.get(STORAGE_KEY_YT_AI_LABEL_PAUSED_AT), undefined);
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(nextCalls(calls).length, 1);
});

test('a JSON 403 is a stale key, not a block: refresh and retry, no pause', async () => {
  let n = 0;
  const { store, calls, lookup } = setup(() =>
    Promise.resolve(
      n++ === 0
        ? new Response('{"error":{"code":403}}', {
            status: 403,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' },
          })
        : new Response(LABELLED),
    ),
  );
  assert.equal(await lookup('ZKyeAdWFhV4'), true);
  assert.equal(nextCalls(calls).length, 2);
  assert.equal(store.data.get(STORAGE_KEY_YT_AI_LABEL_PAUSED_AT), undefined);
});

test('the HTML check ignores case', async () => {
  const { store, calls, lookup } = setup(() =>
    Promise.resolve(
      new Response('<html>', { status: 403, headers: { 'Content-Type': 'Text/HTML' } }),
    ),
  );
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(nextCalls(calls).length, 1);
  assert.notEqual(store.data.get(STORAGE_KEY_YT_AI_LABEL_PAUSED_AT), undefined);
});

test('another next failure (the tab closed, say) does not pause lookups', async () => {
  const { store, calls, lookup } = setup(() =>
    Promise.reject(new Error('Receiving end does not exist')),
  );
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(store.data.get(STORAGE_KEY_YT_AI_LABEL_PAUSED_AT), undefined);
  assert.equal(await lookup('bbbbbbbbbbb'), false);
  assert.equal(nextCalls(calls).length, 2);
});

test('a refused request on the stale-key retry also pauses lookups', async () => {
  let n = 0;
  const { store, calls, lookup } = setup(() =>
    n++ === 0
      ? Promise.resolve(
          new Response('{}', { status: 403, headers: { 'Content-Type': 'application/json' } }),
        )
      : Promise.reject(new NextRefusedError('network')),
  );
  assert.equal(await lookup('aaaaaaaaaaa'), false);
  assert.equal(nextCalls(calls).length, 2);
  assert.notEqual(store.data.get(STORAGE_KEY_YT_AI_LABEL_PAUSED_AT), undefined);
});
