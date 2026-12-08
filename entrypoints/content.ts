import {
  type CheckSongResponse,
  type CheckSongRequest,
  type CheckYouTubeAiLabelRequest,
  type FetchYouTubeNextRequest,
  type ProxiedFailure,
  type ProxiedResponse,
  type BlockArtistRequest,
  type BlockSongRequest,
  MessageType,
  type HistoryItem,
  SkipSource,
} from '@/utils/types';
import { STORAGE_KEY_AUTO_SKIP, STORAGE_KEY_HISTORY, HISTORY_LIMIT } from '@/utils/constants';
import { createSettledVideoId } from '@/utils/settled-video-id';
import { isAllowedNextUrl } from '@/utils/tab-fetch';

// Firefox content-script globals: `content` is the page's window, `cloneInto` hands it an object.
declare const content: { fetch: typeof fetch };
declare function cloneInto<T>(obj: T, target: object): T;

type SongInfo = {
  title: string;
  artistName: string;
  artistId: string | null;
  canonicalArtistId: string | null;
};

let lastCheckedIdentifier = '';

// YouTube AI label check: polled, because the page URL can change without a player-bar mutation.
const LABEL_POLL_MS = 500;
const LABEL_SETTLE_MS = 1500;
const settledVideoId = createSettledVideoId(LABEL_SETTLE_MS);
let labelCheckInFlight = false;

// The last skip started, so a list match and a label match for the same track skip it only once.
const SKIP_DEDUPE_MS = 10_000;
let lastSkip: { title: string; artistName: string; at: number } | null = null;

function simulateClick(element: Element) {
  ['mousedown', 'mouseup', 'click'].forEach((eventType) => {
    element.dispatchEvent(
      new MouseEvent(eventType, {
        bubbles: true,
        cancelable: true,
        view: window,
      }),
    );
  });
}

function extractCarouselArtistIds(data: any): Set<string> {
  const artistIds = new Set<string>();
  function traverse(obj: any) {
    if (!obj || typeof obj !== 'object') return;
    if (obj.musicCarouselShelfRenderer) {
      const shelfContents = obj.musicCarouselShelfRenderer.contents || [];
      shelfContents.forEach((item: any) => {
        const subtitleRuns = item.musicTwoRowItemRenderer?.subtitle?.runs;
        if (Array.isArray(subtitleRuns)) {
          subtitleRuns.forEach((run: any) => {
            const bId = run.navigationEndpoint?.browseEndpoint?.browseId;
            if (bId && bId.startsWith('UC')) {
              artistIds.add(bId);
            }
          });
        }
      });
    }
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        traverse(obj[key]);
      }
    }
  }
  traverse(data);
  return artistIds;
}

async function maybeGetCanonicalArtistId(artistId: string): Promise<string | null> {
  const ytcfg = (window as any).wrappedJSObject.ytcfg;
  const apiKey = ytcfg.get('INNERTUBE_API_KEY');
  const context = ytcfg.get('INNERTUBE_CONTEXT');
  const response = await fetch(`https://music.youtube.com/youtubei/v1/browse?key=${apiKey}`, {
    method: 'POST',
    body: JSON.stringify({
      context,
      browseId: artistId,
    }),
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await response.json();
  const ids = extractCarouselArtistIds(data);
  // Remove self.
  ids.delete(artistId);
  // Avoid false positives.
  if (ids.size === 1) {
    return ids.values().next().value as string;
  }
  return null;
}

function getSongInfo(): SongInfo | null {
  const titleEl = document.querySelector('ytmusic-player-bar .title');
  const bylineEl = document.querySelector('ytmusic-player-bar .byline');

  if (!titleEl || !bylineEl) return null;

  const title = titleEl.textContent?.trim() || '';
  let artistName = '';
  let artistId: string | null = null;

  // TODO: Handle multiple artists.
  const link = bylineEl.querySelector('a[href*="channel/"]');
  if (link) {
    const href = link.getAttribute('href');
    if (href) {
      const match = href.match(/channel\/(UC[\w-]+)/);
      if (match) artistId = match[1] ?? null;
    }
    artistName = link.textContent?.trim() || '';
  }

  if (!artistName) {
    const rawText = bylineEl.textContent?.trim() || '';
    artistName = (rawText.split(' • ')[0] ?? rawText).trim();
  }

  return { title, artistName, artistId, canonicalArtistId: null };
}

function injectToastStyles() {
  if (document.getElementById('ytm-no-slop-toast-styles')) return;
  const style = document.createElement('style');
  style.id = 'ytm-no-slop-toast-styles';
  style.textContent = `
        #ytm-no-slop-toast-container {
            position: fixed;
            bottom: 100px;
            right: 20px;
            z-index: 10000;
            display: flex;
            flex-direction: column;
            gap: 10px;
            pointer-events: none;
        }
        .ytm-no-slop-toast {
            background: #1a1a1a;
            border-left: 4px solid #ff4444;
            color: #fff;
            padding: 12px 20px;
            border-radius: 4px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.5);
            font-family: 'Roboto', 'Arial', sans-serif;
            font-size: 14px;
            opacity: 0;
            transform: translateX(20px);
            transition: all 0.3s ease;
            max-width: 350px;
            pointer-events: auto;
        }
        .ytm-no-slop-toast.show {
            opacity: 1;
            transform: translateX(0);
        }
        .ytm-no-slop-toast-reason {
            font-size: 12px;
            color: #aaa;
            margin-top: 4px;
        }
    `;
  document.head.appendChild(style);
}

function showToast(message: string, reason?: string) {
  let container = document.getElementById('ytm-no-slop-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'ytm-no-slop-toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = 'ytm-no-slop-toast';

  const messageEl = document.createElement('div');
  messageEl.textContent = message;
  toast.appendChild(messageEl);

  if (reason) {
    const reasonEl = document.createElement('div');
    reasonEl.className = 'ytm-no-slop-toast-reason';
    reasonEl.textContent = reason;
    toast.appendChild(reasonEl);
  }

  container.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add('show');
  });

  setTimeout(() => {
    toast.classList.remove('show');
    toast.addEventListener('transitionend', () => {
      toast.remove();
    });
  }, 5000);
}

function skipSong(expectedTitle?: string) {
  if (expectedTitle) {
    const info = getSongInfo();
    if (!info || info.title !== expectedTitle) {
      console.debug(
        `[YTM No Slop] Aborting skip: title mismatch. Expected "${expectedTitle}", found "${info?.title}"`,
      );
      return;
    }
  }

  const nextBtn = document.querySelector('ytmusic-player-bar .next-button');
  if (nextBtn) simulateClick(nextBtn);

  setTimeout(() => {
    // Double check we're still on the same song before nuclear option (seek to end).
    if (expectedTitle) {
      const info = getSongInfo();
      if (!info || info.title !== expectedTitle) return;
    }

    const video = document.querySelector('video');
    if (video && !video.ended) video.currentTime = video.duration || 99999;
  }, 500);
}

function addToHistory(title: string, artist: string, reason: SkipReason) {
  storage.getItem<HistoryItem[]>(STORAGE_KEY_HISTORY).then((history) => {
    const newHistory = history || [];
    newHistory.unshift({
      title,
      artist,
      timestamp: Date.now(),
      reason,
    });

    if (newHistory.length > HISTORY_LIMIT) {
      newHistory.length = HISTORY_LIMIT;
    }

    storage.setItem(STORAGE_KEY_HISTORY, newHistory);
  });
}

/** The playing track's video ID, from the page URL (`watch?v=…`), if it looks like one. */
function getVideoId(): string | null {
  const id = new URLSearchParams(location.search).get('v');
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

function formatReason(reason: SkipReason): string {
  const manually = reason.source === SkipSource.MANUAL ? ' (manually)' : '';
  switch (reason.type) {
    case 'matched_keyword':
      return `Blocked keyword “${reason.keyword}”`;
    case 'matched_song':
      return `Blocked song “${reason.title}”${manually}`;
    case 'matched_artist':
      return `Blocked artist “${reason.artistName}”${manually}`;
    case 'matched_youtube_ai_label':
      return `YouTube AI label`;
    default:
      return `Blocked`;
  }
}

function performDownvoteAndSkip(songTitle: string, artistName: string, reason: SkipReason) {
  // The check can take a few seconds (YouTube AI label lookup). If the track changed meanwhile,
  // don't report a skip that won't happen.
  if (getSongInfo()?.title !== songTitle) {
    console.debug(`[YTM No Slop] Not skipping "${songTitle}": the track changed during the check.`);
    return;
  }
  // Manual blocks (the Artist and Song buttons) always go through.
  const automatic = reason.source !== SkipSource.MANUAL;
  if (
    automatic &&
    lastSkip?.title === songTitle &&
    lastSkip.artistName === artistName &&
    Date.now() - lastSkip.at < SKIP_DEDUPE_MS
  ) {
    console.debug(`[YTM No Slop] Already skipping "${songTitle}".`);
    return;
  }
  lastSkip = { title: songTitle, artistName, at: Date.now() };
  showToast(`Skipped “${songTitle}”`, formatReason(reason));

  addToHistory(songTitle, artistName, reason);

  const dislikeWrapper =
    document.querySelector('.middle-controls-buttons .dislike') ||
    document.querySelector('ytmusic-player-bar .dislike');

  if (!dislikeWrapper) {
    skipSong(songTitle);
    return;
  }

  const actualBtn = dislikeWrapper.querySelector('button') || dislikeWrapper;
  const isPressed =
    dislikeWrapper.getAttribute('aria-pressed') === 'true' ||
    actualBtn.getAttribute('aria-pressed') === 'true';

  // If already disliked, we just need to skip manually since it's still playing.
  if (isPressed) {
    skipSong(songTitle);
    return;
  }

  // Verify song before clicking dislike.
  const info = getSongInfo();
  if (!info || info.title !== songTitle) {
    console.debug('[YTM No Slop] Aborting dislike: Song changed.');
    return;
  }

  simulateClick(actualBtn);

  let attempts = 0;
  const poll = setInterval(() => {
    attempts++;
    const success =
      dislikeWrapper.getAttribute('aria-pressed') === 'true' ||
      actualBtn.getAttribute('aria-pressed') === 'true';

    if (success || attempts >= 20) {
      clearInterval(poll);
      if (success) {
        // If dislike succeeded, it should natively skip.
        // We wait a bit to see if it actually does.
        // If we are STILL on the same song after a delay, only then do we force skip.
        setTimeout(() => {
          const currentInfo = getSongInfo();
          if (currentInfo && currentInfo.title === songTitle) {
            skipSong(songTitle);
          }
        }, 1000);
      } else {
        // Dislike failed to register, force skip.
        skipSong(songTitle);
      }
    }
  }, 100);
}

async function checkAndSkip() {
  const isAutoSkipEnabled = (await storage.getItem<boolean>(STORAGE_KEY_AUTO_SKIP)) ?? true;
  if (!isAutoSkipEnabled) return;

  const song = getSongInfo();
  if (!song) return;

  const identifier = `${song.artistId || song.artistName}|${song.title}`;
  if (identifier === lastCheckedIdentifier) return;
  lastCheckedIdentifier = identifier;

  if (song.artistId) {
    const canonicalArtistId = await maybeGetCanonicalArtistId(song.artistId);
    if (canonicalArtistId) {
      song.canonicalArtistId = canonicalArtistId;
    }
  }

  try {
    const request = {
      type: MessageType.CHECK_SONG,
      title: song.title,
      artistName: song.artistName,
      artistId: song.artistId,
      canonicalArtistId: song.canonicalArtistId,
    } as CheckSongRequest;
    const response: CheckSongResponse = await browser.runtime.sendMessage(request);
    if (response.reason) {
      // If we actually skipped it, we record the title to prevent re-skipping
      // the next one if it has the same title but different metadata (unlikely
      // but safe).
      performDownvoteAndSkip(song.title, song.artistName, response.reason);
    }
  } catch (e) {
    console.error('RPC Failed', e);
    // Reset identifier on failure so we can retry.
    lastCheckedIdentifier = '';
  }
}

async function isAutoSkipEnabled(): Promise<boolean> {
  return (await storage.getItem<boolean>(STORAGE_KEY_AUTO_SKIP)) ?? true;
}

/** Asks the background script about YouTube's AI label once the playing track has settled. */
async function pollYouTubeAiLabel() {
  const song = getSongInfo();
  settledVideoId.observe(song?.title ?? '', getVideoId(), Date.now());
  const videoId = settledVideoId.due(Date.now());
  if (!song || !videoId || labelCheckInFlight) return;

  labelCheckInFlight = true;
  try {
    // While Auto-skip is off the ID isn't marked done, so turning it back on checks this track.
    if (!(await isAutoSkipEnabled())) return;
    // Marked done before asking, so a failure (for example right after an extension update) costs
    // one missed check for this track instead of a retry every poll.
    settledVideoId.done(videoId);
    const request: CheckYouTubeAiLabelRequest = {
      type: MessageType.CHECK_YOUTUBE_AI_LABEL,
      videoId,
      title: song.title,
      artistName: song.artistName,
    };
    const response: CheckSongResponse = await browser.runtime.sendMessage(request);
    // The lookup can take seconds: only act if the same video is still playing and Auto-skip is
    // still on.
    if (response.reason && getVideoId() === videoId && (await isAutoSkipEnabled())) {
      performDownvoteAndSkip(song.title, song.artistName, response.reason);
    }
  } catch (e) {
    console.debug('[YTM No Slop] YouTube AI label check failed', e);
  } finally {
    labelCheckInFlight = false;
  }
}

/**
 * Makes the youtube.com `next` request for the background script, from this page: youtube.com
 * refused it from the extension's own origin (seen in Firefox). No cookies, as before.
 */
async function fetchNextAsPage(url: string, body: string): Promise<ProxiedResponse> {
  const init: RequestInit = {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body,
  };
  // Chrome sends a content script's fetch as the page. Firefox sends it as the extension, unless it
  // goes through the page's own fetch.
  const res = import.meta.env.FIREFOX
    ? await content.fetch(url, cloneInto(init, window))
    : await fetch(url, init);
  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    body: await res.text(),
  };
}

function listenForNextRequests() {
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const msg = message as Partial<FetchYouTubeNextRequest> | null;
    if (msg?.type !== MessageType.FETCH_YOUTUBE_NEXT) return false;
    if (
      sender.id !== browser.runtime.id ||
      typeof msg.url !== 'string' ||
      !isAllowedNextUrl(msg.url) ||
      typeof msg.body !== 'string'
    ) {
      sendResponse(undefined);
      return false;
    }
    fetchNextAsPage(msg.url, msg.body).then(sendResponse, (e: unknown) => {
      const name = (e as { name?: unknown } | null)?.name;
      console.debug('[YTM No Slop] youtube.com next request failed:', name, e);
      // A network or CORS failure is a TypeError, and is also how a block looks from here: Google's
      // block page has no CORS headers. Anything else (an abort as the tab unloads, say) is just no
      // answer. By name, since in Firefox the error comes from the page's compartment.
      const failure: ProxiedFailure = { error: 'network' };
      sendResponse(name === 'TypeError' ? failure : undefined);
    });
    return true;
  });
}

const BAN_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle; margin-right: 4px;"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>`;

function createButton(text: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.innerHTML = `${BAN_ICON}<span>${text}</span>`;
  btn.style.cssText = `
        background: rgba(255, 68, 68, 0.15); 
        border: 1px solid rgba(255, 68, 68, 0.4); 
        color: #ff4444; 
        border-radius: 6px; 
        margin: 0 4px; 
        padding: 6px 10px; 
        cursor: pointer; 
        font-size: 11px; 
        font-weight: 700; 
        text-transform: uppercase; 
        z-index: 9999;
        display: inline-flex;
        align-items: center;
        transition: all 0.2s ease;
    `;
  btn.onmouseenter = () => {
    btn.style.background = '#ff4444';
    btn.style.color = 'white';
    btn.style.borderColor = '#ff4444';
  };
  btn.onmouseleave = () => {
    btn.style.background = 'rgba(255, 68, 68, 0.15)';
    btn.style.color = '#ff4444';
    btn.style.borderColor = 'rgba(255, 68, 68, 0.4)';
  };
  btn.onclick = (e) => {
    e.stopPropagation();
    onClick();
  };
  return btn;
}

function injectButtons() {
  if (document.getElementById('ytm-no-slop-controls')) return;

  const threeDots =
    document.querySelector('ytmusic-player-bar .middle-controls-buttons ytmusic-menu-renderer') ||
    document.querySelector('ytmusic-player-bar ytmusic-menu-renderer');

  const targetParent = threeDots
    ? threeDots.parentNode
    : document.querySelector('ytmusic-player-bar .middle-controls-buttons');

  if (targetParent) {
    const container = document.createElement('div');
    container.id = 'ytm-no-slop-controls';
    container.style.display = 'inline-flex';
    container.style.alignItems = 'center';
    container.style.marginLeft = '8px';

    container.appendChild(
      createButton('Artist', async () => {
        const song = getSongInfo();
        if (song && song.artistId) {
          // Cleaner name check.
          const bylineEl = document.querySelector('ytmusic-player-bar .byline');
          let cleanName = song.artistName;
          if (bylineEl) {
            const link = bylineEl.querySelector(`a[href*="${song.artistId}"]`);
            if (link && link.textContent) cleanName = link.textContent.trim();
          }

          await browser.runtime.sendMessage({
            type: MessageType.BLOCK_ARTIST,
            artistId: song.artistId,
            artistName: cleanName,
          } as BlockArtistRequest);

          performDownvoteAndSkip(song.title, song.artistName, {
            type: 'matched_artist',
            artistName: cleanName,
            artistId: song.artistId ?? undefined,
            canonicalArtistId: song.canonicalArtistId ?? undefined,
            source: SkipSource.MANUAL,
          });
        } else {
          console.warn('[YTM No Slop] No Artist ID found to block.');
        }
      }),
    );

    container.appendChild(
      createButton('Song', async () => {
        const song = getSongInfo();
        if (song) {
          await browser.runtime.sendMessage({
            type: MessageType.BLOCK_SONG,
            title: song.title,
            artistName: song.artistName,
          } as BlockSongRequest);

          performDownvoteAndSkip(song.title, song.artistName, {
            type: 'matched_song',
            title: song.title,
            artistName: song.artistName,
            source: SkipSource.MANUAL,
          });
        }
      }),
    );

    if (threeDots && threeDots.nextSibling) {
      targetParent.insertBefore(container, threeDots.nextSibling);
    } else {
      targetParent.appendChild(container);
    }
  }
}

function init() {
  injectToastStyles();

  const playerBarObserver = new MutationObserver(() => {
    checkAndSkip();
    injectButtons();
  });

  const waitForPlayer = setInterval(() => {
    const playerBar = document.querySelector('ytmusic-player-bar');
    if (playerBar) {
      clearInterval(waitForPlayer);
      injectButtons();
      checkAndSkip();
      playerBarObserver.observe(playerBar, { subtree: true, childList: true, attributes: true });
      setInterval(() => void pollYouTubeAiLabel(), LABEL_POLL_MS);

      const titleNode = document.querySelector('ytmusic-player-bar .title');
      if (titleNode) {
        new MutationObserver(() => checkAndSkip()).observe(titleNode, {
          characterData: true,
          subtree: true,
          childList: true,
        });
      }
    }
  }, 1000);
}

export default defineContentScript({
  matches: ['https://music.youtube.com/*'],
  main() {
    listenForNextRequests();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  },
});
