export const HISTORY_LIMIT = 1000;

export const TAB_KEYWORDS = 'keywords';
export const TAB_SONGS = 'songs';
export const TAB_ARTISTS = 'artists';
export const TAB_AI_DB = 'aidb';
export const TAB_HISTORY = 'history';

export type TabType =
  | typeof TAB_KEYWORDS
  | typeof TAB_SONGS
  | typeof TAB_ARTISTS
  | typeof TAB_AI_DB
  | typeof TAB_HISTORY;

export const STORAGE_KEY_KEYWORDS = 'local:blockedKeywords';
export const STORAGE_KEY_SONGS = 'local:blockedSongs';
export const STORAGE_KEY_ARTISTS = 'local:blockedArtists';
export const STORAGE_KEY_AI_DB = 'local:aiDb';
export const STORAGE_KEY_AI_DB_TIMESTAMP = 'local:aiDbTimestamp';
export const STORAGE_KEY_AUTO_SKIP = 'sync:autoSkip';
export const STORAGE_KEY_HISTORY = 'local:history';

export const CACHE_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours.

// YouTube AI label lookup (youtube.com InnerTube `next`).
export const STORAGE_KEY_YT_AI_LABEL_CACHE = 'local:ytAiLabelCache';
export const STORAGE_KEY_YT_INNERTUBE_CONFIG = 'local:ytInnertubeConfig';
export const STORAGE_KEY_YT_AI_LABEL_PAUSED_AT = 'local:ytAiLabelPausedAt';
export const YT_AI_LABEL_TTL_LABELLED_MS = 30 * 24 * 60 * 60 * 1000; // 30 days.
export const YT_AI_LABEL_TTL_UNLABELLED_MS = 24 * 60 * 60 * 1000; // 1 day; labels may be added later.
export const YT_AI_LABEL_CACHE_MAX = 2000;
export const YT_AI_LABEL_TIMEOUT_MS = 5000; // Whole lookup, all requests included.
// Pause after youtube.com gave no config, or refused a lookup as automated traffic.
export const YT_AI_LABEL_PAUSE_MS = 60 * 60 * 1000;
export const YT_NEXT_URL = 'https://www.youtube.com/youtubei/v1/next';
