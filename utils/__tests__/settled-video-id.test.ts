import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSettledVideoId } from '../settled-video-id';

const SETTLE = 1500;
const TRUST = 10_000;

/** What the content script does on each poll: check whatever is due and mark it done. */
function take(s: ReturnType<typeof createSettledVideoId>, now: number): string | null {
  const id = s.due(now);
  if (id) s.done(id);
  return id;
}

test('a track that holds steady is due once', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, SETTLE - 1), null);
  assert.equal(take(s, SETTLE), 'aaaaaaaaaaa');
  assert.equal(take(s, SETTLE * 3), null);
});

test('URL lagging the title: the mixed state is never due', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, 2000), 'aaaaaaaaaaa');
  s.observe('Track B', 'aaaaaaaaaaa', 5000);
  s.observe('Track B', 'bbbbbbbbbbb', 5050);
  assert.equal(take(s, 5000 + SETTLE), null);
  assert.equal(take(s, 5050 + SETTLE), 'bbbbbbbbbbb');
});

test('URL briefly leading the title: the mixed state is never due', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, 2000), 'aaaaaaaaaaa');
  s.observe('Track A', 'bbbbbbbbbbb', 5000);
  s.observe('Track B', 'bbbbbbbbbbb', 5050);
  assert.equal(take(s, 5000 + SETTLE), null);
  assert.equal(take(s, 5050 + SETTLE), 'bbbbbbbbbbb');
});

test('consecutive tracks with the same title: the second is not checked (looks like a URL lead)', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Intro', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, 2000), 'aaaaaaaaaaa');
  s.observe('Intro', 'bbbbbbbbbbb', 5000);
  assert.equal(take(s, 9000), null);
});

test('re-observing the same state does not restart the clock', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  s.observe('Track A', 'aaaaaaaaaaa', 1000);
  assert.equal(take(s, SETTLE), 'aaaaaaaaaaa');
});

test('no ID or no title is never due', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', null, 0);
  assert.equal(take(s, SETTLE), null);
  s.observe('', 'aaaaaaaaaaa', 2000);
  assert.equal(take(s, 2000 + SETTLE), null);
});

test('an empty title before the real one does not use up the ID', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, SETTLE), null);
  s.observe('Track A', 'aaaaaaaaaaa', 2000);
  assert.equal(take(s, 2000 + SETTLE), 'aaaaaaaaaaa');
});

test('returning to a track after another one is due again', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, SETTLE), 'aaaaaaaaaaa');
  s.observe('Track B', 'bbbbbbbbbbb', 5000);
  assert.equal(take(s, 5000 + SETTLE), 'bbbbbbbbbbb');
  s.observe('Track A', 'aaaaaaaaaaa', 9000);
  assert.equal(take(s, 9000 + SETTLE), 'aaaaaaaaaaa');
});

test('due is not used up until done', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  assert.equal(s.due(SETTLE), 'aaaaaaaaaaa');
  assert.equal(s.due(SETTLE + 500), 'aaaaaaaaaaa');
  s.done('aaaaaaaaaaa');
  assert.equal(s.due(SETTLE + 1000), null);
});

test('an ID left over from a track that was never checked is not used for the next title', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0); // skipped by the list check before it settled
  s.observe('Track B', 'aaaaaaaaaaa', 1000); // URL stays behind
  assert.equal(take(s, 3000), null);
  s.observe('Track B', 'bbbbbbbbbbb', 3000);
  assert.equal(take(s, 3000 + SETTLE), 'bbbbbbbbbbb');
});

test('the same video can play again after another one', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  s.observe('Track B', 'aaaaaaaaaaa', 1000); // left over: not used for B
  s.observe('Track B', 'bbbbbbbbbbb', 1100);
  assert.equal(take(s, 1100 + SETTLE), 'bbbbbbbbbbb');
  s.observe('Track A', 'aaaaaaaaaaa', 9000);
  assert.equal(take(s, 9000 + SETTLE), 'aaaaaaaaaaa');
});

test('a blank title between tracks does not free a left-over ID', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  s.observe('', 'aaaaaaaaaaa', 1000);
  s.observe('Track B', 'aaaaaaaaaaa', 1200);
  assert.equal(take(s, 1200 + SETTLE), null);
  assert.equal(take(s, 9000), null);
});

test('two quick title changes do not move an ID twice', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track Y', 'yyyyyyyyyyy', 0);
  assert.equal(take(s, SETTLE), 'yyyyyyyyyyy');
  s.observe('Track Y', 'aaaaaaaaaaa', 5000); // URL leads
  s.observe('Track A', 'aaaaaaaaaaa', 5100); // title follows: a belongs to Track A
  s.observe('Track B', 'aaaaaaaaaaa', 5400); // Next again, URL lagging
  assert.equal(take(s, 9000), null);
});

test('going back to the track an ID belongs to makes it due again', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  s.observe('Track B', 'aaaaaaaaaaa', 1000);
  s.observe('Track A', 'aaaaaaaaaaa', 1200);
  assert.equal(take(s, 1200 + SETTLE), 'aaaaaaaaaaa');
});

test('URL leading the title for longer than the settle time: the old title never gets the new ID', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, 2000), 'aaaaaaaaaaa');
  s.observe('Track A', 'bbbbbbbbbbb', 5000); // URL changed, old track still showing
  assert.equal(take(s, 8000), null);
  s.observe('Track B', 'bbbbbbbbbbb', 8000);
  assert.equal(take(s, 8000 + SETTLE), 'bbbbbbbbbbb');
});

test('coming from a page without a video: the showing title does not get the new ID', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', null, 0); // browsing Home while Track A plays
  s.observe('Track A', 'bbbbbbbbbbb', 1000); // clicked Track B, title not updated yet
  assert.equal(take(s, 4000), null);
  s.observe('Track B', 'bbbbbbbbbbb', 4000);
  assert.equal(take(s, 4000 + SETTLE), null); // can't tell yet which ID is whose
  assert.equal(take(s, 4000 + TRUST), 'bbbbbbbbbbb'); // trusted once steady long enough
});

/** Track A was playing and checked, then the page shows `steps`. Nothing may be due for Track A. */
function afterCheckedTrackA(steps: [string, string | null][]) {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, SETTLE), 'aaaaaaaaaaa');
  steps.forEach(([title, id], i) => s.observe(title, id, 5000 + i * 100));
  return s;
}

test('URL two tracks ahead: the newest ID is not given to the old title', () => {
  const s = afterCheckedTrackA([
    ['Track A', 'bbbbbbbbbbb'],
    ['Track A', 'ccccccccccc'],
  ]);
  assert.equal(take(s, 9000), null);
});

test('URL two tracks ahead through blank readings', () => {
  const s = afterCheckedTrackA([
    ['', 'aaaaaaaaaaa'],
    ['', 'bbbbbbbbbbb'],
    ['', 'ccccccccccc'],
    ['Track A', 'ccccccccccc'],
  ]);
  assert.equal(take(s, 9000), null);
});

test('URL two tracks ahead after a page without a video', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', null, 0);
  s.observe('Track A', 'bbbbbbbbbbb', 100);
  s.observe('Track A', 'ccccccccccc', 200);
  assert.equal(take(s, 9000), null);
});

test('URL two tracks behind: the middle ID is not given to the newest title', () => {
  const s = afterCheckedTrackA([
    ['Track B', 'aaaaaaaaaaa'],
    ['Track C', 'aaaaaaaaaaa'],
    ['Track C', 'bbbbbbbbbbb'],
  ]);
  assert.equal(take(s, 9000), null);
});

test('after a tangle, the next clean track change is checked again', () => {
  const s = afterCheckedTrackA([
    ['Track A', 'bbbbbbbbbbb'],
    ['Track A', 'ccccccccccc'],
    ['Track C', 'ccccccccccc'],
  ]);
  assert.equal(take(s, 9000), null); // Track C can't be placed: missed
  s.observe('Track D', 'ddddddddddd', 10000);
  assert.equal(take(s, 10000 + SETTLE), 'ddddddddddd');
});

test('back from browsing, then title-first changes: checked again after the trust time', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track 1', null, 0);
  s.observe('Track 1', 'v1v1v1v1v1v', 500); // back on the watch page
  assert.equal(take(s, 500 + SETTLE), null);
  assert.equal(take(s, 500 + TRUST), 'v1v1v1v1v1v');
  s.observe('Track 2', 'v1v1v1v1v1v', 20000); // title first
  assert.equal(take(s, 21900), null); // mixed state, even after the settle time
  s.observe('Track 2', 'v2v2v2v2v2v', 22000); // URL 2 s later
  assert.equal(take(s, 22000 + SETTLE), 'v2v2v2v2v2v');
});

test('back from browsing, then a change where both update together', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track 1', null, 0);
  s.observe('Track 1', 'v1v1v1v1v1v', 500);
  s.observe('Track 2', 'v2v2v2v2v2v', 3000);
  assert.equal(take(s, 3000 + SETTLE), 'v2v2v2v2v2v');
});

test('double Next, then title-first changes: back in step after the trust time', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track 1', 'v1v1v1v1v1v', 0);
  assert.equal(take(s, SETTLE), 'v1v1v1v1v1v');
  s.observe('Track 2', 'v1v1v1v1v1v', 5000);
  s.observe('Track 3', 'v1v1v1v1v1v', 5300);
  s.observe('Track 3', 'v3v3v3v3v3v', 7000);
  assert.equal(take(s, 7000 + SETTLE), null);
  assert.equal(take(s, 7000 + TRUST), 'v3v3v3v3v3v');
  s.observe('Track 4', 'v3v3v3v3v3v', 30000);
  s.observe('Track 4', 'v4v4v4v4v4v', 32000);
  assert.equal(take(s, 31900), null);
  assert.equal(take(s, 32000 + SETTLE), 'v4v4v4v4v4v');
});

test('an untrusted state is never paired one track behind', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track 1', null, 0);
  s.observe('Track 1', 'v1v1v1v1v1v', 500); // untrusted
  s.observe('Track 2', 'v1v1v1v1v1v', 3000); // title first, URL lagging 2 s
  assert.equal(take(s, 4900), null);
  s.observe('Track 2', 'v2v2v2v2v2v', 5000);
  assert.equal(take(s, 5000 + SETTLE), null);
});

test('a pairing one track behind recovers after the trust time', () => {
  const s = createSettledVideoId(SETTLE);
  s.observe('Track A', 'aaaaaaaaaaa', 0);
  assert.equal(take(s, SETTLE), 'aaaaaaaaaaa');
  s.observe('Track B', 'aaaaaaaaaaa', 5000); // title first
  s.observe('Track B', 'ccccccccccc', 5300); // B skipped fast: URL b never seen
  s.observe('Track C', 'ccccccccccc', 5800);
  assert.equal(take(s, 5800 + SETTLE), null);
  assert.equal(take(s, 5800 + TRUST), 'ccccccccccc');
});
