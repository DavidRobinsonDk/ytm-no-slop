# Tracking

Open items for this fork. Raised during a security review on 2026-12-08, which found nothing malicious.
These are functional and housekeeping issues, not security issues.

## Open

### 1. Chrome build likely breaks canonical artist lookup

- **Where:** `entrypoints/content.ts:62` (`maybeGetCanonicalArtistId`)
- **Problem:** `(window as any).wrappedJSObject.ytcfg` uses `wrappedJSObject`, which only exists in Firefox.
  On Chrome it is `undefined`, so the line throws. The call at `content.ts:329` is outside the `try` block,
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

### 3. Remaining dependency advisories (build tools only)

After the lockfile refresh and the Puppeteer 26 upgrade (see Done), 3 packages still have open OSV
advisories. Fixing them needs a new major version, or no fix has been published yet. None of them ship in the
extension.

| Package          | Pulled in by                  | Worst    | Needs                               |
| ---------------- | ----------------------------- | -------- | ----------------------------------- |
| `adm-zip@0.5.18` | `web-ext` → `firefox-profile` | High     | 0.6.x (one advisory has no fix yet) |
| `uuid@8.3.2`     | `web-ext` → `node-notifier`   | Moderate | 11.x+                               |
| `esbuild@0.27.7` | `tsx`, `vite`, `wxt`          | Low      | 0.28.x                              |

These should clear up when the parent tools move to their next major version. Candidates for later:

- `web-ext` 10
- `wxt` 0.21
- `vite` 8 (currently held back by `resolutions`, see Done)
- `typescript` 7, `eslint` 10 and `solid-js` 2

Do them one at a time, starting with `wxt`.

### 4. `web-ext lint` warning on `innerHTML`

`content.ts:361` sets `btn.innerHTML` (a fixed SVG plus fixed label text, so it is safe today). Mozilla's
linter flags it as `UNSAFE_VAR_ASSIGNMENT`, and AMO review may ask about it. Building the SVG and label with
DOM APIs would clear the warning.

### 5. `yauzl` 2 can silently stop unzipping on Node 26

On Node 26, `yauzl` 2.x stops partway through a zip, and Node exits with code 0 and no error. This broke
Puppeteer's browser download until the upgrade to Puppeteer 26 (see Done). `addons-linter` (used by `web-ext`)
still pins `yauzl@2.10.0`. `web-ext lint` on the unpacked `.output/firefox-mv2` folder works, but anything
that reads a packed `.zip` on Node 26 (for example linting or signing the zip) may hit the same bug. If it does,
run that step with Node 24: `fnm exec --using 24.18.0 …`. CI runs Node 24, so it is not affected.

## Done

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
