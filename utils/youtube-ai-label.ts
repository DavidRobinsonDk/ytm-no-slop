// Detects YouTube's "AI" disclosure in a youtube.com (WEB client) InnerTube `next` response.
// YouTube Music's own responses don't carry it, so the extension asks youtube.com, through the
// YouTube Music tab.

export interface InnertubeConfig {
  apiKey: string;
  clientVersion: string;
}

const MADE_WITH_AI = /^\s*made with ai\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isAiBadge(badge: unknown): boolean {
  return isRecord(badge) && badge.label === 'AI';
}

function isAiHowThisWasMade(section: unknown): boolean {
  if (!isRecord(section) || !isRecord(section.bodyHeader)) return false;
  const content = section.bodyHeader.content;
  return typeof content === 'string' && MADE_WITH_AI.test(content);
}

/** Every object in the tree (depth first), so callers need no fixed path into YouTube's layouts. */
function* walk(root: unknown): Generator<Record<string, unknown>> {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isRecord(node)) continue;
    yield node;
    for (const value of Object.values(node)) {
      if (isRecord(value)) stack.push(value);
    }
  }
}

/**
 * True when the playing video carries the AI badge under its title, or a "How this content was
 * made" section that says "Made with AI". Only the video's own title block and its description
 * panels count, so badges on related videos in the same response are ignored.
 */
export function hasYouTubeAiLabel(nextResponse: unknown): boolean {
  for (const node of walk(nextResponse)) {
    const primary = node.videoPrimaryInfoRenderer;
    if (isRecord(primary) && Array.isArray(primary.badges)) {
      if (primary.badges.some((b) => isRecord(b) && isAiBadge(b.metadataBadgeRenderer)))
        return true;
    }
  }
  const panels = isRecord(nextResponse) ? nextResponse.engagementPanels : undefined;
  for (const node of walk(panels)) {
    if (isAiHowThisWasMade(node.howThisWasMadeSectionViewModel)) return true;
  }
  return false;
}

/** The video's own title, from the same response, or null. */
export function getVideoTitle(nextResponse: unknown): string | null {
  for (const node of walk(nextResponse)) {
    const primary = node.videoPrimaryInfoRenderer;
    if (isRecord(primary) && isRecord(primary.title)) return textOf(primary.title);
  }
  return null;
}

function textOf(value: unknown): string | null {
  if (!isRecord(value)) return null;
  if (typeof value.simpleText === 'string') return value.simpleText;
  if (!Array.isArray(value.runs)) return null;
  return value.runs.map((r) => (isRecord(r) && typeof r.text === 'string' ? r.text : '')).join('');
}

/** The channel that uploaded the video (for music, usually "<artist> - Topic"), or null. */
export function getVideoOwner(nextResponse: unknown): string | null {
  for (const node of walk(nextResponse)) {
    const info = node.videoSecondaryInfoRenderer;
    if (!isRecord(info) || !isRecord(info.owner)) continue;
    const owner = info.owner.videoOwnerRenderer;
    if (isRecord(owner)) return textOf(owner.title);
  }
  return null;
}

function normalizeTitle(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when the title YouTube Music shows and the video's title on youtube.com name the same
 * track. YouTube titles often add the artist or a suffix, so the YouTube Music title may be a
 * whole-word part of it.
 */
export function titlesMatch(musicTitle: string, youtubeTitle: string): boolean {
  const music = normalizeTitle(musicTitle);
  const youtube = normalizeTitle(youtubeTitle);
  if (!music || !youtube) return false;
  return ` ${youtube} `.includes(` ${music} `);
}

function containsWords(haystack: string, needle: string): boolean {
  return !!needle && ` ${haystack} `.includes(` ${needle} `);
}

/**
 * True when what YouTube Music shows (title and artist) and the video on youtube.com (title and
 * uploading channel) are the same track: the titles match, and the artist is the channel or is
 * named in the video's title. Unknown artist or channel means no match.
 */
export function trackMatches(
  music: { title: string; artist: string },
  youtube: { title: string | null; owner: string | null },
): boolean {
  if (!youtube.title || !titlesMatch(music.title, youtube.title)) return false;
  const artist = normalizeTitle(music.artist);
  if (!artist) return false;
  if (containsWords(normalizeTitle(youtube.title), artist)) return true;
  const owner = normalizeTitle(youtube.owner ?? '').replace(/ topic$/, '');
  return !!owner && (containsWords(artist, owner) || containsWords(owner, artist));
}

/** Reads the public InnerTube key and client version from youtube.com's home page HTML. */
export function parseInnertubeConfig(html: string): InnertubeConfig | null {
  const apiKey = /"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/.exec(html)?.[1];
  const clientVersion = /"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/.exec(html)?.[1];
  if (!apiKey || !clientVersion) return null;
  return { apiKey, clientVersion };
}
