// YouTube Music updates the track title and the page URL (`watch?v=…`) at different moments, in
// either order, and sometimes far apart (a slow connection, Next pressed twice). A video ID is only
// used with a title when the pairing is certain.
//
// The anchor is the last state we know the pairing of; at the start, "nothing playing" is certain.
//
// - From a certain anchor, every new non-blank title and every new ID shown is collected. When
//   exactly one of each has been seen, in either order, and the page shows both, that is one clean
//   track change: the new state is certain. Anything more tangled (two titles, two IDs) makes the
//   current state an untrusted anchor.
// - From an untrusted anchor (also after a moment without an ID), only a poll in which both the
//   title and the ID change makes the new state certain. A change of just one of them moves the
//   untrusted anchor along.
// - Any title and ID that stay unchanged for `trustMs` become certain: no track shows another
//   track's title for that long.
//
// A certain state is due once both have held steady for `settleMs`. When in doubt, nothing is due:
// a labelled track is missed rather than another one skipped. The background script also checks
// that the video's title on youtube.com matches, as a last guard.

export interface SettledVideoId {
  /** Record what the page shows now. */
  observe(title: string, videoId: string | null, now: number): void;
  /** The video ID to check now, if the page has settled on one that isn't done yet. */
  due(now: number): string | null;
  /** Mark a video ID as checked, so it isn't due again until another track has played. */
  done(videoId: string): void;
}

/** How long an untrusted title and ID must stay unchanged before they're trusted. */
export const TRUST_MS = 10_000;

interface Anchor {
  title: string;
  videoId: string | null;
  certain: boolean;
}

export function createSettledVideoId(settleMs: number, trustMs = TRUST_MS): SettledVideoId {
  let title = '';
  let videoId: string | null = null;
  let lastTitle = ''; // The last non-blank title.
  let since = 0;
  let anchor: Anchor = { title: '', videoId: null, certain: true };
  let newTitles = new Set<string>();
  let newIds = new Set<string>();
  let lastDone: string | null = null;

  function setAnchor(certain: boolean) {
    anchor = { title: lastTitle, videoId, certain };
    newTitles = new Set();
    newIds = new Set();
  }

  function observeFromCertain() {
    if (title && title !== anchor.title) newTitles.add(title);
    if (videoId !== null && videoId !== anchor.videoId) newIds.add(videoId);
    if (newTitles.size > 1 || newIds.size > 1) return setAnchor(false);
    if (videoId !== null && newTitles.has(title) && newIds.has(videoId)) setAnchor(true);
  }

  function observeFromUntrusted(previousTitle: string, previousId: string | null) {
    const bothChanged =
      !!title && title !== previousTitle && videoId !== null && videoId !== previousId;
    setAnchor(bothChanged);
  }

  return {
    observe(nextTitle, nextVideoId, now) {
      if (nextTitle === title && nextVideoId === videoId) return;
      const previousTitle = lastTitle;
      const previousId = videoId;
      title = nextTitle;
      videoId = nextVideoId;
      if (nextTitle) lastTitle = nextTitle;
      since = now;

      if (videoId === null) return setAnchor(false);
      if (lastTitle === anchor.title && videoId === anchor.videoId) {
        newTitles = new Set();
        newIds = new Set();
        return;
      }
      if (anchor.certain) observeFromCertain();
      else observeFromUntrusted(previousTitle, previousId);
    },
    due(now) {
      if (!title || !videoId) return null;
      const steadyForTrust = now - since >= trustMs;
      if (title !== anchor.title || videoId !== anchor.videoId) {
        // Shown state isn't the anchor (for example a change the polls only saw half of): trust it
        // once it has been unchanged long enough, like an untrusted anchor.
        if (!steadyForTrust) return null;
        setAnchor(true);
      }
      if (!anchor.certain && steadyForTrust) anchor.certain = true;
      if (!anchor.certain || videoId === lastDone) return null;
      return now - since < settleMs ? null : videoId;
    },
    done(id) {
      lastDone = id;
    },
  };
}
