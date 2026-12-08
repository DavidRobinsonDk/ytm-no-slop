import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  getVideoOwner,
  getVideoTitle,
  hasYouTubeAiLabel,
  parseInnertubeConfig,
  titlesMatch,
  trackMatches,
} from '../youtube-ai-label';

type Json = Record<string, unknown>;

function fixture(name: string): Json {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as Json;
}

function primaryInfo(response: Json): Json {
  const contents = response.contents as Json;
  const watch = contents.twoColumnWatchNextResults as Json;
  const outer = watch.results as Json;
  const inner = outer.results as Json;
  const items = inner.contents as Json[];
  return items[0]?.videoPrimaryInfoRenderer as Json;
}

test('detects the AI badge', () => {
  assert.equal(hasYouTubeAiLabel(fixture('yt-next-labelled.json')), true);
});

test('detects "Made with AI" alone', () => {
  const response = fixture('yt-next-labelled.json');
  primaryInfo(response).badges = [];
  assert.equal(hasYouTubeAiLabel(response), true);
});

test('detects the badge alone', () => {
  const response = fixture('yt-next-labelled.json');
  delete response.engagementPanels;
  assert.equal(hasYouTubeAiLabel(response), true);
});

test('ignores a camera disclosure', () => {
  assert.equal(hasYouTubeAiLabel(fixture('yt-next-camera.json')), false);
});

test('ignores plain videos', () => {
  assert.equal(hasYouTubeAiLabel(fixture('yt-next-plain.json')), false);
});

test('ignores a non-AI badge', () => {
  const response = fixture('yt-next-plain.json');
  primaryInfo(response).badges = [{ metadataBadgeRenderer: { label: 'CC' } }];
  assert.equal(hasYouTubeAiLabel(response), false);
});

test('tolerates junk', () => {
  for (const junk of [null, 'x', {}, []]) {
    assert.equal(hasYouTubeAiLabel(junk), false);
  }
});

test('parses config', () => {
  const html =
    '<script>ytcfg.set({"INNERTUBE_API_KEY":"k123","INNERTUBE_CLIENT_VERSION":"2.20261201.00.00"});</script>';
  assert.deepEqual(parseInnertubeConfig(html), {
    apiKey: 'k123',
    clientVersion: '2.20261201.00.00',
  });
});

test('config missing a field', () => {
  assert.equal(
    parseInnertubeConfig('<script>ytcfg.set({"INNERTUBE_API_KEY":"k123"});</script>'),
    null,
  );
  assert.equal(
    parseInnertubeConfig('<html><form action="https://consent.youtube.com/save"></form></html>'),
    null,
  );
});

test('ignores an AI badge on a related video', () => {
  const response = fixture('yt-next-plain.json');
  const watch = (response.contents as Json).twoColumnWatchNextResults as Json;
  watch.secondaryResults = {
    secondaryResults: {
      results: [
        {
          compactVideoRenderer: {
            videoId: 'bbbbbbbbbbb',
            badges: [{ metadataBadgeRenderer: { label: 'AI' } }],
          },
        },
      ],
    },
  };
  assert.equal(hasYouTubeAiLabel(response), false);
});

test('ignores "Made with AI" outside the engagement panels', () => {
  const response = fixture('yt-next-plain.json');
  response.related = {
    howThisWasMadeSectionViewModel: { bodyHeader: { content: 'Made with AI' } },
  };
  assert.equal(hasYouTubeAiLabel(response), false);
});

test('reads the video title', () => {
  assert.equal(getVideoTitle(fixture('yt-next-labelled.json')), 'Example track');
  assert.equal(getVideoTitle({}), null);
  assert.equal(getVideoTitle(null), null);
});

test('titles match despite case, spacing and punctuation', () => {
  assert.equal(titlesMatch('Example Track', 'example  track'), true);
  assert.equal(titlesMatch('Don’t Stop', "Don't stop!"), true);
});

test('a YouTube title that adds the artist or a suffix still matches', () => {
  assert.equal(titlesMatch('Example Track', 'Some Artist - Example Track (Official Video)'), true);
});

test('different titles do not match', () => {
  assert.equal(titlesMatch('Track A', 'Track B'), false);
  assert.equal(titlesMatch('', 'Track B'), false);
  assert.equal(titlesMatch('Track A', ''), false);
});

test('reads the channel that uploaded the video', () => {
  assert.equal(getVideoOwner(fixture('yt-next-labelled.json')), 'Example Artist - Topic');
  assert.equal(getVideoOwner(fixture('yt-next-plain.json')), null);
});

test('a track matches by title and by the artist channel', () => {
  const music = { title: 'Example Track', artist: 'Example Artist' };
  assert.equal(
    trackMatches(music, { title: 'Example Track', owner: 'Example Artist - Topic' }),
    true,
  );
});

test('a track matches by title when the YouTube title names the artist', () => {
  const music = { title: 'Example Track', artist: 'Example Artist' };
  const youtube = {
    title: 'Example Artist - Example Track (Official Video)',
    owner: 'Label Channel',
  };
  assert.equal(trackMatches(music, youtube), true);
});

test("a short title inside another artist's video title does not match", () => {
  const music = { title: 'Home', artist: 'Real Artist' };
  const youtube = { title: 'Other Artist - Home Again (Official Video)', owner: 'Other Artist' };
  assert.equal(trackMatches(music, youtube), false);
});

test('a collaboration matches the channel of one of its artists', () => {
  const music = { title: 'Example Track', artist: 'Example Artist & Someone Else' };
  assert.equal(
    trackMatches(music, { title: 'Example Track', owner: 'Example Artist - Topic' }),
    true,
  );
});

test('no artist or no owner information does not match on the title alone', () => {
  assert.equal(
    trackMatches({ title: 'Example Track', artist: '' }, { title: 'Example Track', owner: 'X' }),
    false,
  );
  assert.equal(
    trackMatches(
      { title: 'Example Track', artist: 'Example Artist' },
      { title: 'Example Track', owner: null },
    ),
    false,
  );
});

test('a channel outside the video info is not taken as the uploader', () => {
  const response = fixture('yt-next-plain.json');
  response.engagementPanels = [
    { videoOwnerRenderer: { title: { runs: [{ text: 'Other Channel' }] } } },
  ];
  assert.equal(getVideoOwner(response), null);
});
