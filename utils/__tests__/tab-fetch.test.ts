import assert from 'node:assert/strict';
import { test } from 'node:test';
import { YT_NEXT_URL } from '../constants';
import { type FetchYouTubeNextRequest, MessageType } from '../types';
import { NextRefusedError, createTabFetch, isAllowedNextUrl } from '../tab-fetch';

const URL_OK = `${YT_NEXT_URL}?key=k&prettyPrint=false`;

test('sends the URL and body to the tab and rebuilds its answer as a Response', async () => {
  const sent: FetchYouTubeNextRequest[] = [];
  const fetch = createTabFetch((request) => {
    sent.push(request);
    return Promise.resolve({ status: 200, contentType: 'application/json', body: '{"a":1}' });
  });
  const res = await fetch(URL_OK, { method: 'POST', body: '{"videoId":"x"}' });
  assert.deepEqual(sent, [
    { type: MessageType.FETCH_YOUTUBE_NEXT, url: URL_OK, body: '{"videoId":"x"}' },
  ]);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.deepEqual(await res.json(), { a: 1 });
});

test('keeps an error status and the HTML content type', async () => {
  const fetch = createTabFetch(() =>
    Promise.resolve({ status: 403, contentType: 'text/html; charset=UTF-8', body: '<html>' }),
  );
  const res = await fetch(URL_OK, { method: 'POST', body: '{}' });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('content-type'), 'text/html; charset=UTF-8');
});

test('a null-body status gives an empty Response instead of throwing', async () => {
  const fetch = createTabFetch(() =>
    Promise.resolve({ status: 204, contentType: null, body: 'ignored' }),
  );
  const res = await fetch(URL_OK, { method: 'POST', body: '{}' });
  assert.equal(res.status, 204);
  assert.equal(await res.text(), '');
});

test('rejects a body that is not a string, without sending', async () => {
  let sent = false;
  const fetch = createTabFetch(() => {
    sent = true;
    return Promise.resolve(undefined);
  });
  await assert.rejects(fetch(URL_OK, { method: 'POST', body: new Blob(['{}']) }), TypeError);
  assert.equal(sent, false);
});

test('rejects at once when the signal is already aborted, without sending', async () => {
  let sent = false;
  const fetch = createTabFetch(() => {
    sent = true;
    return Promise.resolve(undefined);
  });
  await assert.rejects(fetch(URL_OK, { method: 'POST', body: '{}', signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
  assert.equal(sent, false);
});

test('rejects when aborted while the tab is still answering', async () => {
  const controller = new AbortController();
  const fetch = createTabFetch(() => new Promise(() => {}));
  const pending = fetch(URL_OK, { method: 'POST', body: '{}', signal: controller.signal });
  controller.abort();
  await assert.rejects(pending);
});

test('only the youtube.com next endpoint is allowed', () => {
  assert.equal(isAllowedNextUrl(URL_OK), true);
  assert.equal(isAllowedNextUrl(YT_NEXT_URL), true);
  assert.equal(isAllowedNextUrl('https://www.youtube.com/youtubei/v1/player?key=k'), false);
  assert.equal(isAllowedNextUrl('https://www.youtube.com/youtubei/v1/next.evil.com/'), false);
  assert.equal(
    isAllowedNextUrl('https://evil.com/?https://www.youtube.com/youtubei/v1/next'),
    false,
  );
});

test('a request the page could not make rejects as refused', async () => {
  const fetch = createTabFetch(() => Promise.resolve({ error: 'network' }));
  await assert.rejects(fetch(URL_OK, { method: 'POST', body: '{}' }), NextRefusedError);
});

test('no answer at all is not taken as refused', async () => {
  const fetch = createTabFetch(() => Promise.resolve(undefined));
  await assert.rejects(fetch(URL_OK, { method: 'POST', body: '{}' }), (err) => {
    assert.ok(!(err instanceof NextRefusedError));
    return true;
  });
});
