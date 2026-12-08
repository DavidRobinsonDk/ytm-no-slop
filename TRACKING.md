# Tracking

Open items for this fork. Raised during a security review on 2026-12-08, which found nothing malicious.
These are functional and housekeeping issues, not security issues.

## Open

### 1. Chrome build likely breaks canonical artist lookup

- **Where:** `entrypoints/content.ts:81` (`maybeGetCanonicalArtistId`)
- **Problem:** `(window as any).wrappedJSObject.ytcfg` uses `wrappedJSObject`, which only exists in Firefox.
  On Chrome it is `undefined`, so the line throws. The call at `content.ts:369` is outside the `try` block,
  so `checkAndSkip()` probably stops before it asks the background script about the song. That means
  auto-skip may not run on Chrome for any song that has an artist ID.
- **Introduced in:** `faf96d9` ("Implement canonical artist ID discovery for improved blocking accuracy.")
- **Fix ideas:**
  - Guard the lookup and fall back to `null` when `wrappedJSObject` or `ytcfg` is missing,
    and move the call inside the existing `try`.
  - For Chrome, read `ytcfg` from the page by running a script in the page's own context
    (for example a WXT `injectScript` or `world: 'MAIN'`) and pass it back with a message.
- **Verify:** load the Chrome build on music.youtube.com, play a blocked artist, and check that it is skipped
  with no errors in the console.

### 2. Upstream author's identifiers still in the fork

- **Where:**
  - `firefox-amo-metadata.json`: `homepage` points at `https://github.com/zopieux/ytm-no-slop`.
  - `wxt.config.ts` (`browser_specific_settings.gecko.id`) and `.github/workflows/ci.yml`
    (`FIREFOX_EXTENSION_ID`): add-on ID `ytm-no-slop@zopi.eu`.
- **Why it matters:** only if this fork is published. Mozilla add-on IDs must be unique, so a separate
  listing needs its own ID and homepage. Leave them as they are if changes only go back upstream as a PR.
- **Fix:** before publishing, change the add-on ID and homepage, and set up our own
  `FIREFOX_JWT_ISSUER` / `FIREFOX_JWT_SECRET` repository secrets.

### 3. Remaining dependency advisories and blocked upgrades

After the upgrades in Done, the OSV scan of `yarn.lock` shows one package with open advisories. It is a build
tool and is not shipped in the extension:

| Package            | Pulled in by             | Worst    | Needs                                    |
| ------------------ | ------------------------ | -------- | ---------------------------------------- |
| `minimatch@10.2.6` | `web-ext` → `multimatch` | Moderate | 11.x (`multimatch` 8 requires `^10.2.2`) |

Every other dependency is on its latest major version except these two, which are blocked:

- **TypeScript 7** (the native Go port): `typescript-eslint` 8.75 supports TypeScript `>=4.8.4 <6.1.0`, so the
  project is on `~6.0.3`. Revisit when `typescript-eslint` supports TypeScript 7.
- **Solid 2** (`solid-js` 2.0.0, released 2026-11-17): only the prerelease `vite-plugin-solid` 3.0.0-next.x
  supports it. `@wxt-dev/module-solid` 1.1.4 still uses `vite-plugin-solid` 2, which requires `solid-js ^1.7.2`.
  Solid 2 also reworks the reactivity APIs the popup uses (`createStore`, `createEffect`, `on`, `untrack`), so
  it changes shipped code. Plan it as its own task once `@wxt-dev/module-solid` supports it.

### 4. `web-ext lint` warning on `innerHTML`

`content.ts:487` sets `btn.innerHTML` (a fixed SVG plus fixed label text, so it is safe today). Mozilla's
linter flags it as `UNSAFE_VAR_ASSIGNMENT`, and AMO review may ask about it. Building the SVG and label with
DOM APIs would clear the warning.

### 5. Prettier formatting not applied to `.github/workflows/ci.yml`

The upstream `ci.yml` does not match Prettier's style. It was already like that when the fork was cloned, and
`prettier --check .` fails on it. lint-staged only formats staged files, so it stays as is until someone edits
it. `ControlPanel.tsx` had the same issue and was formatted when the WXT 0.21 upgrade touched it.

### 6. YouTube AI label depends on youtube.com's watch-next shape

Detection (`utils/youtube-ai-label.ts`) looks for the `AI` badge and the "Made with AI" section in youtube.com's
InnerTube `next` response, and reads the API key and client version from youtube.com's HTML. If YouTube
changes either, the feature quietly stops skipping (every failure means "not labelled"). If detection stops,
re-capture `ZKyeAdWFhV4` and compare with `utils/__tests__/fixtures/`.

### 7. YouTube AI label isn't checked while browsing other pages

The content script takes the video ID from the page URL (`watch?v=…`). While the user browses Home, Library or
Explore with the player minimised, the URL has no `v`, so tracks that play then are only checked against the
lists. Fix: read the ID from the player instead (needs a selector checked against the live YouTube Music
DOM).

### 8. Smaller YouTube AI label gaps (deferred from review)

None of these can cause a wrong skip; they only make the feature skip less, or cost requests.

- Firefox `data_collection_permissions` is still `['none']`, while the playing track's video ID is now sent
  to youtube.com. Decide the declaration before an AMO submission.
- If `next` keeps returning a JSON 400/401/403 even with a fresh key, every new track costs two `next` calls
  and a homepage download (the first track two). A cooldown after a refresh that didn't help would stop that.
  (A block already pauses lookups for an hour, see the Done entry.)
- A homepage download slower than the 5 s deadline is never cached, so slow connections never get a config.
- A failed cache write turns a found label into "not labelled" for that play.
- A label is cached for 30 days. If YouTube removes it, the track keeps being skipped until then.
- Residual wrong-skip paths, each needing several unlikely things at once: a wrong pairing (the URL lagging
  1.5 s or more through a double change), plus a title-and-artist match with the other video, plus a label.
  Within one artist's catalogue the guard is weaker, since a short title ("Love") is a whole-word part of
  longer ones ("Love Me Again"); requiring an exact title for short titles would tighten it.
- The consent-page question applies to Chrome too: its background service worker sends no youtube.com
  cookies either. Check both browsers in the EU.
- The last guard compares YouTube Music's title and artist with youtube.com's English (`hl: 'en'`) title and
  channel. With YouTube Music in another language, translated titles may not match; an artist who uploads
  under a differently named channel and isn't named in the video title doesn't match either. Those tracks
  are missed.
- On Chrome, an update that adds a host permission disables the extension until the user approves it; on
  Firefox the update waits for approval. Say so in the release notes.

## Done

### YouTube AI label (2026-12-08)

- YouTube marks some tracks as AI ("AI" under the title, and "Made with AI" in the description), but YouTube
  Music's own data doesn't carry it. For each playing track, the extension asks youtube.com's InnerTube
  `next` endpoint and the track is skipped if it's labelled, with the reason "YouTube AI label". It follows
  Auto-skip, like the AI list.
- In Firefox, youtube.com answered `next` from the extension's own origin with Google's "automated queries"
  403 page, but served the same request from music.youtube.com. So the background script asks the YouTube
  Music tab to make that one request (`utils/tab-fetch.ts`, `FETCH_YOUTUBE_NEXT`), still without cookies. The
  homepage download for the API key stays in the background script. Chrome takes the same path, but hasn't
  been tried in a browser yet.
- Results are cached per video in `storage.local` (labelled 30 days, unlabelled 1 day, at most 2000 entries).
  Errors and timeouts (5 s for the whole lookup) are not cached and let the track play. If youtube.com gives
  no API config (a consent page, a redirect the browser refuses, or no network), or `next` looks blocked
  (an HTML 403, a 429, or a request the page could not make at all: Google's block page carries no CORS
  headers, so from the page it fails like a lost network), lookups pause for an hour.
- The label check runs apart from the list check, which is unchanged. The content script polls the title and
  the page URL every 0.5 s and asks about a video ID only when the pairing is certain and both have held
  steady for 1.5 s (`utils/settled-video-id.ts`). Certain means one clean track change from a known state
  (one new title and one new ID, in either order), a change where both update in the same poll after
  anything unclear (Next pressed twice, a page without a video, a lagging or leading URL), or the same title
  and ID unchanged for 10 s. As a last guard, the video's title and channel on youtube.com must match the
  title and artist YouTube Music shows, so a wrong pairing almost always means a missed label rather than a
  wrong skip. After an unclear change, the track is only checked once it has played for 10 s. A list match
  and a label match for the same track skip it once.
- New host permission `https://www.youtube.com/*`; existing installs are asked to approve it on update.
- Added a test runner: `yarn test` (`node:test` via `tsx`, no new dependencies), with hand-written fixtures.

### Remaining major upgrades (2026-12-08)

Each was one commit, checked with `tsc`, ESLint, Prettier (files changed on the branch), both browser builds,
the manifest permissions and hosts, `web-ext lint`, `zip:firefox`, `yarn screenshots` and an OSV scan.

- **WXT 0.20 → 0.21.5** (`050aaa3`). Its generated tsconfig turns on `verbatimModuleSyntax` and
  `noUncheckedIndexedAccess`. Type-only imports now use inline `type`, enforced by
  `@typescript-eslint/consistent-type-imports`. Without that, Vite kept imports such as `Component` from
  `solid-js` at runtime, and the screenshots harness rendered a blank popup. `getSongInfo` in `content.ts`
  handles possibly-undefined indexes (behaviour unchanged). Requires Node `>=22`.
  - Found after the upgrade, in the Nix CI run: WXT 0.21 applies `zip.excludeSources` on top of
    `zip.includeSources`, so the config's `excludeSources: ['**']` left the Firefox **sources zip** (uploaded to
    AMO for review) with only `.gitignore` and `.prettierrc`. Removed that line, and the sources zip has
    57 files again. The local check now also checks the sources zip contents.
- **Vite 7 → 8.4.2** (`b2c2fd7`). Removed the `vite ^7.3.8` resolution. The build now uses Rolldown.
- **web-ext 9 → 10.9.0** (`e79d815`). Its dependencies are already patched, so the whole `resolutions` block
  was removed. That also removed the last `yauzl` 2 copy: `addons-linter` now reads the packed Firefox zip
  correctly on Node 26. That closes the old item 5, the Node 26 unzip bug.
- **ESLint 10.16, eslint-plugin-solid 0.20.1, lint-staged 17.7, typescript-eslint 8.75** (`eac535c`).
  `@eslint/js` and `globals` are now direct devDependencies. `eslint.config.js` imports them, but they were only
  present through ESLint 9. Fixed one `no-useless-assignment` hit in `background.ts`. lint-staged 17 requires
  Node `>=22.22.1`.
- **TypeScript 5.9 → 6.0.3** (`1aeed7f`), kept at `~6.0.3`, see item 3.
- OSV: 4 packages with advisories → 1 (`minimatch`, item 3).
- Nix CI run (container, as before) on `6108362`: `yarn install` (lockfile unchanged), both zips and `tsc`
  pass on Node 24.13. That run found the empty sources zip above.
- Not tested: loading the extension in a browser on music.youtube.com.

### Puppeteer 24 → 26 (2026-12-08)

- `puppeteer` `^24.36.0` → `^26.0.0`. It now uses `@puppeteer/browsers` 3.3.1, which no longer depends on
  `extract-zip` or the proxy agents. That fixes the Node 26 unzip bug (item 5) and removes the `extract-zip`,
  `basic-ftp` and `zod` 3 advisories.
- Browsers reinstalled on Node 26 with no workaround: Chrome 158.0.8127.91 and chrome-headless-shell.
  The old Chrome 148 cache was deleted.
- `scripts/generate-screenshots.ts` started Vite with `spawn('npx', …)`, which fails on Windows with
  `ENOENT`. It now runs `node_modules/vite/bin/vite.js` with `process.execPath`.
- `yarn screenshots` runs end to end on Windows. The screenshots render correctly. The new GIFs were not
  kept: the committed ones in `.github/` were restored.
- `flake.nix`: `nodejs_20` → `nodejs_24`. Puppeteer 26 requires Node `>=22.12.0`, and yarn 1 refuses to
  install it on Node 20, so CI (`nix develop --command yarn install`) would fail. Node 20 has been EOL since
  April 2026. The pinned nixpkgs (2026-01-26) has `nodejs_24`.
- Tested the CI steps locally in the `nixos/nix` container (Nix 2.36), on a fresh clone of `afd704d`.
  Nix does not run on Windows, so Podman ran the container directly in its WSL machine
  (`wsl -d podman-machine-default -- podman run …`). The dev shell gives Node 24.13.0, yarn 1.22.22,
  jq 1.8.1, FFmpeg 8.0.1 and Chromium 144. `yarn install` passes and leaves `yarn.lock` unchanged.
  `zip:chrome` and `zip:firefox` (run in parallel, as in CI) both build their zips, and `tsc` passes.
  Not covered: the GitHub release and AMO submit steps.
- Open detail: in the Nix shell, Puppeteer downloads no browser and uses Nix's Chromium 144 through
  `PUPPETEER_EXECUTABLE_PATH`, while Puppeteer 26 targets Chrome 158. CI never runs `yarn screenshots`, but
  running it in the Nix shell may hit protocol differences. Not tested.
- `tsc`, ESLint (one existing warning) and both browser builds pass. OSV: 3 packages left (item 3).

### Local toolchain set up on Windows (2026-12-08)

- Installed yarn 1.22.22 globally with npm. Node 26 no longer ships `corepack`.
- Pre-commit hook now runs `yarn lint-staged` instead of `npx lint-staged`. On Windows, npm 11 and 12 start
  yarn-generated `.cmd` shims from the wrong folder (`%~dp0`), so `npx lint-staged` fails with
  `MODULE_NOT_FOUND`.
- Installed jq 1.8.2 (needed by the pre-push tag check). Updated FFmpeg 7.1.1 → 9.0.2 and npm 11.21.3 → 12.2.3.
  Node 26.14.0 is the current LTS.
- Installed Puppeteer's Chrome 148.0.7778.97 and chrome-headless-shell, using Node 24 to get around the unzip
  bug in item 5. Replaced by Chrome 158 after the Puppeteer 26 upgrade.

### Lockfile refresh within current major versions (2026-12-08)

- Regenerated `yarn.lock` within the existing `package.json` ranges. Key changes:
  - `solid-js` 1.9.11 → 1.9.20 (its `seroval` dependency 1.5.0 → 1.6.12, which fixes critical `fromJSON` advisories)
  - `vite` 7.3.1 → 7.3.8
  - `wxt` 0.20.13 → 0.20.27
  - `web-ext` 9.2.0 → 9.4.0
  - `puppeteer` 24.36.0 → 24.43.1
  - `cross-spawn` 7.0.6 → 7.1.2 (fixes Windows command-injection advisories)
- `sharp` `^0.34.5` → `^0.35.6` (libvips/libheif/librsvg advisories; only used by `scripts/generate-icons.ts`).
- Added `resolutions` in `package.json`:
  - `vite ^7.3.8`: the newer `wxt` also accepts Vite 8, and without the pin the build moved to Vite 8.
    Remove the pin when deliberately moving to Vite 8.
  - `shell-quote ^1.9.0`, `image-size ^2.0.3`, `tmp ^0.2.6` and `**/addons-scanner-utils/yauzl ^3.2.1`:
    same-major patch fixes for packages that `web-ext` tooling pins to exact vulnerable versions.
    Drop them once `web-ext` ships with fixed versions.
- Removed two `@ts-expect-error` comments in `wxt.config.ts`. The newer `wxt` fixed those type bugs
  (wxt issues 1120 and 1975), so `tsc` flagged the comments as unused.
- Result: OSV advisories went from 41 packages to 8, and all 8 are build tools. `tsc`, ESLint (one existing
  warning), the Chrome and Firefox builds and `web-ext lint` (0 errors) all pass. The built manifest's
  permissions and the hosts the extension contacts are unchanged.
- Not tested: loading the built extension in a browser on music.youtube.com.
