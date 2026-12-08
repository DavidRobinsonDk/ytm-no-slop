// Looks up whether youtube.com labels a video as AI, with a per-video cache in extension storage.
// Any failure (network, timeout, consent page, changed response) means "not labelled" and is not
// cached, so the track plays as it would without this check.

import {
  STORAGE_KEY_YT_AI_LABEL_CACHE,
  STORAGE_KEY_YT_INNERTUBE_CONFIG,
  STORAGE_KEY_YT_INNERTUBE_CONFIG_FAILED_AT,
  YT_AI_LABEL_CACHE_MAX,
  YT_AI_LABEL_TIMEOUT_MS,
  YT_AI_LABEL_TTL_LABELLED_MS,
  YT_AI_LABEL_TTL_UNLABELLED_MS,
  YT_INNERTUBE_CONFIG_RETRY_MS,
} from './constants';
import {
  type InnertubeConfig,
  getVideoOwner,
  getVideoTitle,
  hasYouTubeAiLabel,
  parseInnertubeConfig,
} from './youtube-ai-label';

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

export type CacheEntry = {
  labelled: boolean;
  checkedAt: number;
  title?: string | null;
  owner?: string | null;
};

/**
 * Whether youtube.com labels the video as AI, with the video's title and uploading channel there,
 * to confirm it's the track YouTube Music is playing.
 */
export interface YouTubeAiLabelResult {
  labelled: boolean;
  title: string | null;
  owner: string | null;
}

const NOT_LABELLED: YouTubeAiLabelResult = { labelled: false, title: null, owner: null };

type Cache = Record<string, CacheEntry>;

const HOME_URL = 'https://www.youtube.com/';
const NEXT_URL = 'https://www.youtube.com/youtubei/v1/next';

/** The `next` call was refused in a way a fresh key and client version may fix. */
class StaleConfigError extends Error {}

export function createYouTubeAiLabelLookup(
  deps: LookupDeps,
): (videoId: string) => Promise<YouTubeAiLabelResult> {
  const timeoutMs = deps.timeoutMs ?? YT_AI_LABEL_TIMEOUT_MS;
  const inFlight = new Map<string, Promise<YouTubeAiLabelResult>>();
  // Cache writes are read-modify-write, so run them one at a time.
  let cacheWrites: Promise<void> = Promise.resolve();

  async function loadConfig(refresh: boolean, signal: AbortSignal): Promise<InnertubeConfig> {
    if (!refresh) {
      const stored = await deps.store.getItem<InnertubeConfig>(STORAGE_KEY_YT_INNERTUBE_CONFIG);
      if (stored?.apiKey && stored.clientVersion) return stored;
    }
    let config: InnertubeConfig | null = null;
    try {
      const res = await deps.fetch(HOME_URL, { signal });
      config = res.ok ? parseInnertubeConfig(await res.text()) : null;
    } catch (err) {
      if (signal.aborted) throw err; // Our own deadline: try again on the next track.
    }
    if (!config) {
      // No usable answer (for example a consent page, or a redirect to one that the browser
      // refuses). Asking again for every track would only repeat that, so pause for a while. Stored,
      // because Chrome stops the background service worker between tracks.
      await deps.store.setItem(STORAGE_KEY_YT_INNERTUBE_CONFIG_FAILED_AT, deps.now());
      throw new Error('no InnerTube config from youtube.com (consent page?)');
    }
    await deps.store.setItem(STORAGE_KEY_YT_INNERTUBE_CONFIG, config);
    return config;
  }

  async function fetchLabel(
    videoId: string,
    config: InnertubeConfig,
    signal: AbortSignal,
  ): Promise<YouTubeAiLabelResult> {
    const url = `${NEXT_URL}?key=${encodeURIComponent(config.apiKey)}&prettyPrint=false`;
    const res = await deps.fetch(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context: {
          client: { clientName: 'WEB', clientVersion: config.clientVersion, hl: 'en', gl: 'US' },
        },
        videoId,
      }),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new StaleConfigError(`next returned ${res.status}`);
    }
    if (!res.ok) throw new Error(`next returned ${res.status}`);
    const response: unknown = await res.json();
    return {
      labelled: hasYouTubeAiLabel(response),
      title: getVideoTitle(response),
      owner: getVideoOwner(response),
    };
  }

  async function readCached(videoId: string): Promise<YouTubeAiLabelResult | null> {
    const cache = await deps.store.getItem<Cache>(STORAGE_KEY_YT_AI_LABEL_CACHE);
    const entry = cache?.[videoId];
    if (!entry) return null;
    // Labels cached before the title and channel were kept can't be confirmed: look them up again.
    if (entry.labelled && (!entry.title || !('owner' in entry))) return null;
    const ttl = entry.labelled ? YT_AI_LABEL_TTL_LABELLED_MS : YT_AI_LABEL_TTL_UNLABELLED_MS;
    if (deps.now() - entry.checkedAt >= ttl) return null;
    return { labelled: entry.labelled, title: entry.title ?? null, owner: entry.owner ?? null };
  }

  function writeCached(
    videoId: string,
    { labelled, title, owner }: YouTubeAiLabelResult,
  ): Promise<void> {
    // Start from a settled chain, so one failed write does not block the later ones.
    cacheWrites = cacheWrites
      .catch(() => undefined)
      .then(async () => {
        const cache = { ...(await deps.store.getItem<Cache>(STORAGE_KEY_YT_AI_LABEL_CACHE)) };
        cache[videoId] = { labelled, checkedAt: deps.now(), title, owner };
        const ids = Object.keys(cache);
        if (ids.length > YT_AI_LABEL_CACHE_MAX) {
          ids
            .sort((a, b) => (cache[a]?.checkedAt ?? 0) - (cache[b]?.checkedAt ?? 0))
            .slice(0, ids.length - YT_AI_LABEL_CACHE_MAX)
            .forEach((id) => delete cache[id]);
        }
        await deps.store.setItem(STORAGE_KEY_YT_AI_LABEL_CACHE, cache);
      });
    return cacheWrites;
  }

  async function lookupUncached(
    videoId: string,
    signal: AbortSignal,
  ): Promise<YouTubeAiLabelResult> {
    const cached = await readCached(videoId);
    if (cached !== null) return cached;
    const configFailedAt = await deps.store.getItem<number>(
      STORAGE_KEY_YT_INNERTUBE_CONFIG_FAILED_AT,
    );
    if (configFailedAt !== null && deps.now() - configFailedAt < YT_INNERTUBE_CONFIG_RETRY_MS) {
      throw new Error('paused after youtube.com gave no InnerTube config');
    }

    let result: YouTubeAiLabelResult;
    try {
      result = await fetchLabel(videoId, await loadConfig(false, signal), signal);
    } catch (err) {
      if (!(err instanceof StaleConfigError)) throw err;
      // The key or client version may have rotated: refresh once and retry once.
      result = await fetchLabel(videoId, await loadConfig(true, signal), signal);
    }
    await writeCached(videoId, result);
    return result;
  }

  /** One deadline for the whole lookup: config, `next`, body reads and storage. */
  async function lookup(videoId: string): Promise<YouTubeAiLabelResult> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([lookupUncached(videoId, controller.signal), deadline]);
    } catch (err) {
      console.debug('[ytm-no-slop] YouTube AI label lookup failed for', videoId, err);
      return NOT_LABELLED;
    } finally {
      clearTimeout(timer);
    }
  }

  return (videoId: string) => {
    const pending = inFlight.get(videoId);
    if (pending) return pending;
    const result = lookup(videoId).finally(() => inFlight.delete(videoId));
    inFlight.set(videoId, result);
    return result;
  };
}
