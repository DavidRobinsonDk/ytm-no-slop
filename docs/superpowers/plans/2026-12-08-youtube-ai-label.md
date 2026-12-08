# YouTube AI Label Skip Reason Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** Skip tracks on YouTube Music that regular YouTube labels "AI", exactly like an AI-list match.

**Architecture:** Pure detection and config parsing live in `utils/youtube-ai-label.ts`. The lookup (fetch,
timeout, cache, config refresh) is a factory in `utils/youtube-ai-label-lookup.ts` that takes injected
`fetch`, storage and clock, so it is unit-testable. `background.ts` calls the lookup only after the existing
checks miss. `content.ts` sends the video ID.

**Tech Stack:** TypeScript 6, WXT 0.21 (Chrome MV3, Firefox MV2), Solid 1.9, Node's built-in `node:test`
run through `tsx` (already a devDependency).

**Spec:** `docs/superpowers/specs/2026-12-08-youtube-ai-label-design.md`

## Global Constraints

- No new runtime dependencies, and no new devDependencies. Tests use `node:test` and `node:assert/strict` via
  `tsx --test`. This is the planner's call: the spec says not to add a test runner without asking, and
  `node:test` is built into Node.
- Lookup endpoint: `POST https://www.youtube.com/youtubei/v1/next?key=<apiKey>&prettyPrint=false`, body
  `{ context: { client: { clientName: 'WEB', clientVersion, hl: 'en', gl: 'US' } }, videoId }`.
- Config source: `GET https://www.youtube.com/`, parsing `"INNERTUBE_API_KEY":"…"` and
  `"INNERTUBE_CLIENT_VERSION":"…"`. **No hardcoded API key** in the repo (planner's call, overriding the
  spec's optional fallback). If parsing fails, the lookup returns "not labelled".
- TTLs: labelled 30 days (`2_592_000_000` ms), unlabelled 1 day (`86_400_000` ms). Errors are never cached.
- Timeout: 5000 ms per lookup (config fetch plus `next` call).
- Cache cap: 2000 entries. When it is exceeded, drop the oldest by `checkedAt`.
- Storage keys: `local:ytAiLabelCache` and `local:ytInnertubeConfig`.
- New reason type string: `'matched_youtube_ai_label'`. Toast text: `YouTube AI label`. History tooltip:
  `Blocked by YouTube AI label (video ID: <id>)`.
- New host permission: `https://www.youtube.com/*`. The extension contacts no other new hosts.
- Test fixtures are **hand-written minimal JSON** that mirrors the captured structure. Never commit the raw
  captures in `captures/`: they come from the user's signed-in session.

## Review Focus

1. **Lookup fails** (network error, non-2xx, consent or HTML page instead of JSON, timeout): the track plays,
   nothing is cached, and no error reaches the user. Tested in Task 2.
2. **A non-AI "How this was made" section** (for example camera capture): not labelled. Tested in Task 1.
3. **Same track replayed:** served from cache with no network call, and a stale unlabelled entry is
   re-checked after 1 day. Tested in Task 2.
4. **API key or client version rotated** (the `next` call returns 400/403): the config is refreshed once and
   the call retried once, with no loop. Tested in Task 2.
5. **The track changes while a lookup is pending:** the existing `performDownvoteAndSkip`/`skipSong` title
   guard must still prevent skipping the next track. Not unit-testable here; covered by the manual check in
   Task 4.

---

### Task 1: Detection and config parsing

**Files:**

- Create: `utils/youtube-ai-label.ts`
- Create: `utils/__tests__/youtube-ai-label.test.ts`
- Create: `utils/__tests__/fixtures/yt-next-labelled.json`, `yt-next-camera.json`, `yt-next-plain.json`
- Modify: `package.json` (add `"test": "tsx --test utils/__tests__/*.test.ts"` to `scripts`)

**Interfaces:**

- Produces: `hasYouTubeAiLabel(nextResponse: unknown): boolean` and
  `parseInnertubeConfig(html: string): InnertubeConfig | null`, where
  `interface InnertubeConfig { apiKey: string; clientVersion: string }` (exported).

Fixtures (minimal, hand-written, matching the paths recorded in the spec's findings):

- `yt-next-labelled.json`: `contents.twoColumnWatchNextResults.results.results.contents[0]
.videoPrimaryInfoRenderer.badges[0].metadataBadgeRenderer` with `label: "AI"`,
  `icon: { iconType: "INFO" }`, and `accessibilityData.label: "AI: Content was made with AI"`. Also
  `engagementPanels[0].engagementPanelSectionListRenderer.content.structuredDescriptionContentRenderer.items[0]
.howThisWasMadeSectionViewModel.bodyHeader.content: "Made with AI"`.
- `yt-next-camera.json`: no badges, and a `howThisWasMadeSectionViewModel` with
  `bodyHeader.content: "Captured with a camera"`.
- `yt-next-plain.json`: `videoPrimaryInfoRenderer` with `badges: []` and no engagement panels.

- [ ] **Step 1: Write the failing tests** in `utils/__tests__/youtube-ai-label.test.ts`:
  - `detects the AI badge`: `hasYouTubeAiLabel(labelled) === true`.
  - `detects "Made with AI" alone`: the labelled fixture with `badges` emptied returns `true`.
  - `detects the badge alone`: the labelled fixture with `engagementPanels` removed returns `true`.
  - `ignores a camera disclosure`: `hasYouTubeAiLabel(camera) === false`.
  - `ignores plain videos`: `hasYouTubeAiLabel(plain) === false`.
  - `ignores a non-AI badge`: a badge with `label: "CC"` returns `false`.
  - `tolerates junk`: `null`, `"x"`, `{}` and `[]` all return `false` without throwing.
  - `parses config`: the HTML
    `…ytcfg.set({"INNERTUBE_API_KEY":"k123","INNERTUBE_CLIENT_VERSION":"2.20261201.00.00"})…` returns
    `{ apiKey: 'k123', clientVersion: '2.20261201.00.00' }`.
  - `config missing a field`: HTML with only the key returns `null`. A consent page
    (`<html>…consent.youtube.com…</html>`) returns `null`.
- [ ] **Step 2: Run `yarn test`.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement both functions.** `hasYouTubeAiLabel` walks the object recursively (no fixed path,
      because YouTube nests these differently across layouts). It returns `true` on a `metadataBadgeRenderer`
      whose `label` is exactly `"AI"`, or a `howThisWasMadeSectionViewModel` whose `bodyHeader.content`
      matches `/\bmade with ai\b/i`. `parseInnertubeConfig` uses two regexes and returns `null` unless both
      match.
- [ ] **Step 4: Run `yarn test`.** Expected: all pass. Also run `yarn compile` and `yarn eslint .`, both
      clean apart from the existing `solid/reactivity` warning.
- [ ] **Step 5: Commit** `feat: detect YouTube's AI label in watch-next data`.

### Task 2: Lookup with cache, timeout and config refresh

**Files:**

- Create: `utils/youtube-ai-label-lookup.ts`
- Create: `utils/__tests__/youtube-ai-label-lookup.test.ts`
- Modify: `utils/constants.ts` (add `STORAGE_KEY_YT_AI_LABEL_CACHE = 'local:ytAiLabelCache'`,
  `STORAGE_KEY_YT_INNERTUBE_CONFIG = 'local:ytInnertubeConfig'`, `YT_AI_LABEL_TTL_LABELLED_MS`,
  `YT_AI_LABEL_TTL_UNLABELLED_MS`, `YT_AI_LABEL_CACHE_MAX = 2000` and `YT_AI_LABEL_TIMEOUT_MS = 5000`, with
  the values from Global Constraints)

**Interfaces:**

- Consumes: `hasYouTubeAiLabel` and `parseInnertubeConfig` (with `InnertubeConfig`) from Task 1.
- Produces:
  ```ts
  export interface LabelStore {
    getItem<T>(key: string): Promise<T | null>;
    setItem<T>(key: string, value: T): Promise<void>;
  }
  export interface LookupDeps {
    fetch: typeof fetch;
    store: LabelStore;
    now: () => number;
    timeoutMs?: number;
  }
  export type CacheEntry = { labelled: boolean; checkedAt: number };
  export function createYouTubeAiLabelLookup(
    deps: LookupDeps,
  ): (videoId: string) => Promise<boolean>;
  ```
  The WXT `storage` object satisfies `LabelStore`. The cache is stored as
  `Record<string, CacheEntry>` under `STORAGE_KEY_YT_AI_LABEL_CACHE`. The config is stored as
  `InnertubeConfig` under `STORAGE_KEY_YT_INNERTUBE_CONFIG`.

Tests use an in-memory `LabelStore`, a fake `fetch` that records calls and returns scripted `Response`s
(homepage HTML with config, then `next` JSON from the Task 1 fixtures), and a settable clock.

- [ ] **Step 1: Write the failing tests:**
  - `labelled video → true, cached 30 days`: first call returns `true` with 2 fetches (homepage, `next`). A
    second call at `now + 29 days` makes 0 fetches and returns `true`. At `now + 31 days` it fetches `next`
    again.
  - `unlabelled → false, re-checked after 1 day`: re-fetch at `now + 25 h`, but not at `now + 23 h`.
  - `request shape`: the `next` call's URL starts with `https://www.youtube.com/youtubei/v1/next?key=k123`,
    and its body has `context.client.clientName === 'WEB'`, `hl === 'en'`, `gl === 'US'` and the video ID.
  - `config is reused`: a second, different video ID does not fetch the homepage again.
  - `stale key → refresh once`: `next` returns 403, then the homepage is fetched again, then `next` returns
    labelled → `true`. If it returns 403 twice, the result is `false`, exactly 4 fetches happen, and nothing
    is cached.
  - `network error → false, not cached`: `fetch` rejects, the result is `false`, and the cache is unchanged.
  - `consent page → false, not cached`: the homepage returns HTML without the config.
  - `non-JSON next → false, not cached`.
  - `timeout → false`: `fetch` never resolves, `timeoutMs: 20` resolves to `false` within 1 s, and nothing
    is cached. Pass an `AbortSignal` to `fetch` and treat an abort as an error.
  - `cache cap`: with 2000 entries present, adding one drops the entry with the smallest `checkedAt`.
  - `concurrent calls share one request`: two calls for the same ID before resolution produce 1 `next`
    fetch.
- [ ] **Step 2: Run `yarn test`.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement `createYouTubeAiLabelLookup`.** Keep an in-flight `Map<string, Promise<boolean>>`
      for de-duplication. Read the config from the store, or fetch the homepage, parse it and store it. The
      refresh path ignores the stored config and replaces it. Log failures with `console.debug` only.
- [ ] **Step 4: Run `yarn test`, `yarn compile` and `yarn eslint .`** Expected: pass and clean.
- [ ] **Step 5: Commit** `feat: cached YouTube AI label lookup`.

### Task 3: Wire into the extension

**Files:**

- Modify: `utils/types.ts`: in `CheckSongRequest`, add `videoId: string | null`. Add
  `export interface MatchedYouTubeAiLabel { type: 'matched_youtube_ai_label'; videoId: string; source: SkipSource.BLOCKLIST }`
  and add it to the `SkipReason` union.
- Modify: `entrypoints/content.ts`: `SongInfo` gains `videoId: string | null`. `getSongInfo` reads it from
  `new URLSearchParams(location.search).get('v')`, accepted only if it matches `/^[\w-]{11}$/`. The
  `CHECK_SONG` request includes it. `formatReason` gets a case that returns `YouTube AI label`.
- Modify: `entrypoints/background.ts`: create the lookup once with
  `{ fetch: globalThis.fetch.bind(globalThis), store: storage, now: Date.now }`. `checkSong` becomes `async`
  and takes `videoId`. After all existing checks miss, and only when `videoId` is set, it awaits the lookup.
  On `true` it calls `blinkIcon()` and returns `{ reason: { type: 'matched_youtube_ai_label', videoId,
source: SkipSource.BLOCKLIST } }`. The early return when Auto-skip is off stays first, so no lookup
  happens then.
- Modify: `entrypoints/popup/components/HistoryList.tsx`: `formatVerboseReason` gets a case returning
  `Blocked by YouTube AI label (video ID: ${reason.videoId})`.
- Modify: `wxt.config.ts`: add `'https://www.youtube.com/*'` to `host_permissions`.
- Modify: `scripts/screenshots/mock-setup.ts`: add one history item with a
  `matched_youtube_ai_label` reason, so the screenshots exercise the new tooltip path. (Planner's call.)

**Interfaces:**

- Consumes: `createYouTubeAiLabelLookup` and `LookupDeps` (Task 2), and the storage key constants (Task 2).

- [ ] **Step 1: Make the edits above.**
- [ ] **Step 2: Run `yarn compile`, `yarn eslint .` and `yarn test`.** Expected: clean and passing. TypeScript
      will flag every `switch` over `SkipReason` that misses the new case, so fix any it reports.
- [ ] **Step 3: Build and inspect.** Run `yarn build:chrome && yarn build:firefox`. In both
      `.output/*/manifest.json`, the hosts are now `music.youtube.com`, `www.youtube.com` and
      `raw.githubusercontent.com/xoundbyte/soul-over-ai`, and nothing else. `grep -o "youtubei/v1/next"` matches
      in the background bundle.
- [ ] **Step 4: Run `yarn screenshots`**, then restore the GIFs with
      `git restore .github/dark-demo.gif .github/light-demo.gif`. Expected: 10 PNGs and no errors.
- [ ] **Step 5: Commit** `feat: skip tracks YouTube labels as AI`.

### Task 4: Manual verification and docs

**Files:**

- Modify: `TRACKING.md`: add a Done entry for the feature, and an open item: "YouTube AI label depends on
  youtube.com's watch-next shape. If detection stops, re-capture `ZKyeAdWFhV4` and compare with
  `utils/__tests__/fixtures/`."
- Modify: `README.md`: one sentence under the description saying the extension also skips tracks that
  YouTube itself labels as AI.

- [ ] **Step 1: Ask the user to run the manual check in Firefox** (`yarn build:firefox`, reload the temporary
      add-on, and approve the new permission if asked). With Auto-skip on:
  - `music.youtube.com/watch?v=ZKyeAdWFhV4` is skipped, the toast says "YouTube AI label", and History has an
    entry whose tooltip shows the video ID.
  - `eQJ9IWoclhk` is skipped by the AI list (artist), not the label.
  - An ordinary track keeps playing, with no errors in either console.
  - Replaying `ZKyeAdWFhV4` is skipped without a new `youtubei/v1/next` request in the background console's
    Network tab (cache).
  - With Auto-skip off, `ZKyeAdWFhV4` plays.
  - Pressing "next" quickly while the label lookup is pending does not skip the following track (Review
    Focus 5).
- [ ] **Step 2: Update the docs above.**
- [ ] **Step 3: Commit** `docs: YouTube AI label feature`.
