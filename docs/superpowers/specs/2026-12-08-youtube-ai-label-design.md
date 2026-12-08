# YouTube AI label as a skip reason: design

Date: 2026-12-08. Branch: `features/ai_flag`. Status: approved, implemented.

> **Changed during implementation (code review).** Where this document and the code differ, the code and
> `TRACKING.md` are current:
>
> - The label check doesn't run inside `checkSong`. The content script sends a separate
>   `CHECK_YOUTUBE_AI_LABEL` message once the track's title and the URL's video ID have settled together (see
>   `utils/settled-video-id.ts`), and `CHECK_SONG` carries no video ID.
> - There's no fallback to a hardcoded API key: the key is always read from youtube.com.
> - Detection only looks at the video's own title badges and its description panels, not related videos.
> - A labelled video is only skipped if its title and channel on youtube.com match the title and artist
>   YouTube Music shows.
> - The `next` request goes out from the YouTube Music tab, not the background script: in Firefox, youtube.com
>   answered it from the extension's own origin with Google's "automated queries" page. A block pauses lookups
>   for an hour.

## Intent

Since 2026-10-14 YouTube labels songs it considers "made with AI". YouTube Music does not show the label, and
its own API responses do not contain it. Regular YouTube does, for the same video ID. The extension should
use that label as an extra signal next to the Soul Over AI list: a labelled track is treated exactly like a
track by an artist on the AI list.

## Findings that shape the design

Captured for "Thumbelina" by Kate Zivko (`ZKyeAdWFhV4`), which shows "ⓘ AI" under the title on youtube.com:

- **youtube.com `next` response (WEB client)** carries the label in two places:
  - `contents.twoColumnWatchNextResults.results.results.contents[].videoPrimaryInfoRenderer.badges[]
.metadataBadgeRenderer` with `label: "AI"`, `icon.iconType: "INFO"`,
    `accessibilityData.label: "AI: Content was made with AI"`.
  - `engagementPanels[].…structuredDescriptionContentRenderer.items[].howThisWasMadeSectionViewModel` with
    `bodyHeader.content: "Made with AI"` and the body "Sounds or visuals were altered or fully generated."
    The same view model is also used for other disclosures (for example "captured with a camera"), so its
    presence alone is not a signal.
- **youtube.com `player` response**: no label.
- **music.youtube.com `player` and `next` for the same track**: no label anywhere.
- Not every AI track is labelled (The Velvet Sundown's "Dust on the Wind" has no label). The label adds to
  the AI list and does not replace it.
- The label is a yes/no signal in this data. Reported "Fully/Partly Gen AI" tiers were not seen.

## Goals

- When a track playing on YouTube Music has YouTube's AI label, skip it exactly as for an AI-list match:
  dislike, skip, toast, history entry. Only while Auto-skip is on.
- Make the reason visible: History and the toast say "YouTube AI label".

## Non-goals

- Showing the label inside YouTube Music without skipping.
- Distinguishing "fully" from "partly" AI (not present in the data).
- Adding labelled tracks' artists to the blocked-artists list. The label is per track.
- Labels on search results, playlists or other list items. Only the playing track is checked.

## Anti-goals

- Skipping a track that is not labelled because of a loose match: no matching on free text the uploader wrote
  (titles, descriptions), and no treating every `howThisWasMadeSectionViewModel` as AI.
- Slowing down or breaking the existing checks. If the lookup fails or times out, the track plays as it does
  today.

## Approaches considered

1. **YouTube's InnerTube `next` API from the background script (chosen).** Structured JSON, reliable
   detection. About 800 KB per new track, cached. Needs the web API key and client version, read once from
   youtube.com and cached.
2. **Fetch the youtube.com watch page HTML and search it.** No key needed, but about twice the download,
   fragile text search, and EU consent-page redirects depending on cookies.
3. **Fetch from the content script.** Works only in Firefox, because Chrome blocks cross-origin fetches from
   content scripts. Dropped.

## Design

- **Content script** (`entrypoints/content.ts`): `getSongInfo` also returns the playing track's video ID
  (from the page URL's `v` parameter, or the player if needed). It is sent as `videoId` in the `CHECK_SONG`
  request.
- **Background** (`entrypoints/background.ts`): `checkSong` runs the existing checks first and returns on any
  match. Only if nothing matched and a `videoId` is present does it look up the YouTube AI label. If the
  track is labelled, it returns a new reason `{ type: 'matched_youtube_ai_label', videoId,
source: SkipSource.BLOCKLIST }` and blinks the icon like other matches.
- **Lookup**: `POST https://www.youtube.com/youtubei/v1/next` with the WEB client context, `hl: 'en'`,
  `gl: 'US'`, and the video ID. The API key and client version are read from `https://www.youtube.com/` once
  and cached in extension storage, then refreshed when a call fails. Detection: a `metadataBadgeRenderer` in
  `videoPrimaryInfoRenderer.badges` whose `label` is `AI`, or a `howThisWasMadeSectionViewModel` whose
  `bodyHeader` says "Made with AI". Either is enough. Forcing `hl: 'en'` keeps those strings stable.
- **Cache**: per video ID in `storage.local`. Labelled results are kept for 30 days and unlabelled results for
  1 day, since labels may be added later. Errors are not cached. The cache is size-capped (oldest entries
  dropped).
- **Failure handling**: the lookup has a timeout (about 5 s). Any error means "not labelled" for this play,
  and the track is not skipped. The extension logs a debug line and never surfaces an error to the user.
- **Types** (`utils/types.ts`): add `videoId` to `CheckSongRequest`, and add the `MatchedYouTubeAiLabel`
  reason to `SkipReason`.
- **Popup and toast**: `formatReason` (content) and `formatVerboseReason` (History) get a case for the new
  reason. The toast says "YouTube AI label" and the History tooltip says
  "Blocked by YouTube AI label (video ID: …)".
- **Manifest** (`wxt.config.ts`): add `https://www.youtube.com/*` to `host_permissions`. Existing installs
  will be asked to approve the new permission when they update.
- **Settings**: no new toggle. It follows Auto-skip, like the AI list.

## Constraints

- Chrome MV3 and Firefox MV2 builds both work: the background script fetches with host permissions.
- No new runtime dependencies.
- The extension contacts only `music.youtube.com`, `raw.githubusercontent.com/xoundbyte/soul-over-ai` and,
  new, `www.youtube.com`.

## Left to the builder

- Exact cache key names and cap size, and the timeout value.
- How to read the API key and client version robustly (regex on the homepage, with a fallback to the
  already-known WEB key if the page shape changes).
- Whether to keep a trimmed copy of the captured response as a test fixture for the detection function. The
  project has no test runner today, so any test must not add one without asking.
- Verification: the detection function against the captured responses (labelled and unlabelled), plus a
  manual check in Firefox with `ZKyeAdWFhV4` (labelled), `eQJ9IWoclhk` (unlabelled) and a normal track.
