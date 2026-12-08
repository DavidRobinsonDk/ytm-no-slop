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

After the lockfile refresh (see Done), 8 packages still have open OSV advisories. Fixing them needs a new
major version, or no fix has been published yet. None of them ship in the extension.

| Package             | Pulled in by                                                       | Worst    | Needs                               |
| ------------------- | ------------------------------------------------------------------ | -------- | ----------------------------------- |
| `adm-zip@0.5.18`    | `web-ext` → `firefox-profile`                                      | High     | 0.6.x (one advisory has no fix yet) |
| `basic-ftp@5.3.1`   | `puppeteer` → `get-uri`                                            | High     | 6.x                                 |
| `extract-zip@2.0.1` | `puppeteer` → `@puppeteer/browsers`                                | High     | no fix published                    |
| `zod@3.25.76`       | `puppeteer` → `chromium-bidi`, `wxt` → `publish-browser-extension` | High     | 4.x                                 |
| `uuid@8.3.2`        | `web-ext` → `node-notifier`                                        | Moderate | 11.x+                               |
| `esbuild@0.27.7`    | `tsx`, `vite`, `wxt`                                               | Low      | 0.28.x                              |

Most of these clear up when the parent tools move to their next major version. Candidates for later:

- `web-ext` 10
- `puppeteer` 26
- `wxt` 0.21
- `vite` 8 (currently held back by `resolutions`, see Done)
- `typescript` 7, `eslint` 10 and `solid-js` 2

Do them one at a time, starting with `wxt`.

### 4. `web-ext lint` warning on `innerHTML`

`content.ts:361` sets `btn.innerHTML` (a fixed SVG plus fixed label text, so it is safe today). Mozilla's
linter flags it as `UNSAFE_VAR_ASSIGNMENT`, and AMO review may ask about it. Building the SVG and label with
DOM APIs would clear the warning.

### 5. Puppeteer can't unpack its browsers on Node 26

On Node 26, `extract-zip@2.0.1` (through `yauzl` 2.x) stops partway through a zip, and Node exits with code 0
and no error. Puppeteer's browser download therefore leaves `~/.cache/puppeteer/chrome*/win64-*` half-unpacked
(no `chrome.exe`). Its install step and `puppeteer browsers install` appear to succeed, and launching later
fails with "Could not find Chrome". The same zip unpacks fine on Node 24.

- **Workaround used (2026-12-08):** delete the half-unpacked `chrome` and `chrome-headless-shell` folders, then
  run the install with Node 24 through fnm:
  `fnm exec --using 24.18.0 node node_modules/puppeteer/install.mjs`.
  Launching Chrome afterwards works on Node 26.
- **Needs redoing** whenever a Puppeteer upgrade moves to a new Chrome version.
- **Real fix:** a Puppeteer release that drops `extract-zip`/`yauzl` 2 (also listed in item 3), or a project
  Node pin to 24 (for example `.node-version`, which fnm picks up).
- `addons-linter` (used by `web-ext`) also depends on `yauzl@2.10.0`. `web-ext lint` on the unpacked
  `.output/firefox-mv2` folder works, but anything that reads a packed `.zip` on Node 26 may hit the same bug.

## Done

### Local toolchain set up on Windows (2026-12-08)

- Installed yarn 1.22.22 globally with npm. Node 26 no longer ships `corepack`.
- Pre-commit hook now runs `yarn lint-staged` instead of `npx lint-staged`. On Windows, npm 11 and 12 start
  yarn-generated `.cmd` shims from the wrong folder (`%~dp0`), so `npx lint-staged` fails with
  `MODULE_NOT_FOUND`.
- Installed jq 1.8.2 (needed by the pre-push tag check). Updated FFmpeg 7.1.1 → 9.0.2 and npm 11.21.3 → 12.2.3.
  Node 26.14.0 is the current LTS.
- Installed Puppeteer's Chrome 148.0.7778.97 and chrome-headless-shell, using the Node 24 workaround in item 5.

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
