/**
 * @fileoverview A stand-in for Our World in Data at the `fetch` boundary. It answers by path, counts
 * and times every request, and honors the request's signal in the headers and in the body as a real
 * connection does. Use it with fake timers, so that a reply can take 30 seconds at no cost.
 * @module tests/helpers/fake-upstream
 */

import { vi } from 'vitest';

/** One request as it was sent. */
export interface SentRequest {
  /** `Date.now()` when it was sent. */
  readonly at: number;
  readonly headers: Headers;
  readonly signal: AbortSignal;
  readonly url: URL;
}

/** Makes one response. `fetch` itself rejects with what it throws. */
export type Reply = (request: SentRequest) => Promise<Response> | Response;

export const json = (value: unknown, init: ResponseInit = {}): Reply => {
  const body = typeof value === 'string' ? value : JSON.stringify(value);
  const headers = { 'content-type': 'application/json; charset=utf-8', ...init.headers };
  return () => new Response(body, { ...init, headers });
};

export const status =
  (code: number, headers: Record<string, string> = {}, body = ''): Reply =>
  () =>
    new Response(body, { headers, status: code });

export const redirect = (location: string, code = 301): Reply => status(code, { location }, '');

/** A CSV that arrives in the given chunks, then ends as told. */
export function csv(
  chunks: readonly (string | Uint8Array)[],
  ending: 'complete' | 'connection_lost' | 'stalls' = 'complete',
): Reply {
  return () => {
    const rest = chunks.map((chunk) =>
      typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk,
    );
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = rest.shift();
        if (chunk) controller.enqueue(chunk);
        else if (ending === 'complete') controller.close();
        else if (ending === 'connection_lost') controller.error(new TypeError('terminated'));
        else await new Promise(() => {});
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/csv; charset=utf-8' } });
  };
}

/** Never answers. Only the request's signal ends it. */
export const silence: Reply = () => new Promise(() => {});

/** The connection fails before any response. */
export const unreachable: Reply = () => {
  throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 10.0.0.1:443') });
};

/** Answers in the order given; the last reply repeats. */
export class FakeUpstream {
  readonly requests: SentRequest[] = [];
  /** Bodies the client cancelled before their end, by path. */
  readonly cancelledBodies: string[] = [];
  readonly #replies = new Map<string, Reply[]>();

  /** Replaces `fetch` until `vi.unstubAllGlobals()`. */
  install(): this {
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) =>
      this.#answer(input, init),
    );
    return this;
  }

  on(path: string, ...replies: Reply[]): this {
    this.#replies.set(path, replies);
    return this;
  }

  /** The requests sent for a path so far. */
  sent(path: string): SentRequest[] {
    return this.requests.filter(({ url }) => url.pathname === path);
  }

  async #answer(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const { headers, signal, url } = new Request(input, init);
    const request: SentRequest = { at: Date.now(), headers, signal, url: new URL(url) };
    this.requests.push(request);
    const { pathname } = request.url;
    const replies = this.#replies.get(pathname);
    if (!replies) throw new Error(`The test has no reply for ${url}`);
    const reply = replies[Math.min(this.sent(pathname).length, replies.length) - 1] as Reply;

    signal.throwIfAborted();
    const response = await Promise.race([reply(request), aborted(signal)]);
    if (!response.body) return response;
    return new Response(this.#abortable(response.body, signal, pathname), response);
  }

  /** The same bytes, cut off when the signal fires. */
  #abortable(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    path: string,
  ): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    return new ReadableStream<Uint8Array>(
      {
        cancel: async (reason) => {
          this.cancelledBodies.push(path);
          await reader.cancel(reason);
        },
        async pull(controller) {
          const part = await Promise.race([reader.read(), aborted(signal)]);
          if (part.done) controller.close();
          else controller.enqueue(part.value);
        },
      },
      { highWaterMark: 0 },
    );
  }
}

/** Rejects with the signal's reason when it fires. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const fail = () => reject(signal.reason);
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}
