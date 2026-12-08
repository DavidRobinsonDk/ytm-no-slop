// A fetch for the youtube.com `next` call that the YouTube Music tab makes on the background's
// behalf. youtube.com answered requests from the extension's own origin with a "sorry, automated
// queries" page (seen in Firefox), but served the same request from music.youtube.com.

import { YT_NEXT_URL } from './constants';
import {
  type FetchYouTubeNextRequest,
  MessageType,
  type ProxiedFailure,
  type ProxiedResponse,
} from './types';

/**
 * The page could not make the `next` request at all. Google's "automated queries" page carries no
 * CORS headers, so from the YouTube Music page a block can look like this; so can a lost network.
 */
export class NextRefusedError extends Error {}

/** Only the `next` endpoint, so the tab never fetches anything else on a message's say-so. */
export function isAllowedNextUrl(url: string): boolean {
  return url === YT_NEXT_URL || url.startsWith(`${YT_NEXT_URL}?`);
}

function isProxiedResponse(value: unknown): value is ProxiedResponse {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.status === 'number' &&
    typeof v.body === 'string' &&
    (v.contentType === null || typeof v.contentType === 'string')
  );
}

function isRefused(value: unknown): value is ProxiedFailure {
  return (
    typeof value === 'object' && value !== null && (value as ProxiedFailure).error === 'network'
  );
}

export function createTabFetch(
  send: (request: FetchYouTubeNextRequest) => Promise<unknown>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const signal = init?.signal;
    signal?.throwIfAborted();
    if (typeof init?.body !== 'string') throw new TypeError('tab fetch needs a string body');
    const request: FetchYouTubeNextRequest = {
      type: MessageType.FETCH_YOUTUBE_NEXT,
      url: String(input),
      body: init.body,
    };
    // The tab's request can't be cancelled from here; stop waiting for it instead.
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    let answer: unknown;
    try {
      answer = await Promise.race([send(request), aborted]);
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
    if (isRefused(answer)) throw new NextRefusedError('the YouTube Music tab could not make it');
    if (!isProxiedResponse(answer)) throw new Error('no answer from the YouTube Music tab');
    // Without a content type, a string body gets text/plain here; only an HTML 403 is told apart.
    const headers = answer.contentType ? { 'Content-Type': answer.contentType } : undefined;
    // A null body status (204, 205, 304) can't carry a body in a Response.
    const body = [204, 205, 304].includes(answer.status) ? null : answer.body;
    return new Response(body, { status: answer.status, headers });
  }) as typeof fetch;
}
