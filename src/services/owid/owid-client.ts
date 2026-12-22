/**
 * @fileoverview All outbound HTTP. One client sends every request to Our World in Data, with its
 * pacing, retries, deadline, redirects and error mapping, so the services see only typed answers.
 * @module services/owid/owid-client
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { internalError, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  fetchWithTimeout,
  type RequestContext,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import { callCancelled, rateLimited, sourceUnavailable, timedOut } from './dataset-errors.js';

/** Under the 60 seconds many clients allow a tool call. */
const CALL_TIMEOUT_MS = 45_000;
const ATTEMPT_TIMEOUT_MS = 20_000;
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500;
/** The upstream was never seen to redirect more than once. */
const MAX_REDIRECTS = 5;
/**
 * A slot is held until the body is read. A dataset load keeps its CSV waiting on its own metadata,
 * so this has to stay above the number of loads running at once, or a retried metadata request
 * could queue behind the CSVs that wait for it.
 */
const MAX_CONCURRENT_REQUESTS = 6;

/** The most one download may be, decoded. More than twice the largest dataset seen. */
export const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

/** The upstream's own hosts. A redirect to any other is refused. */
const ORIGINS = {
  api: 'https://api.ourworldindata.org',
  search: 'https://search.owid.io',
  site: 'https://ourworldindata.org',
} as const;

/** Room for the longest known 400, a list of 141 topics in 2.6 KB. */
const EXPLANATION_BYTES = 16 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Which of the upstream's hosts a request goes to. */
export type OwidHost = keyof typeof ORIGINS;

/** What one tool call passes to every service: how it is cancelled, logged, and when it must end. */
export interface OwidCall {
  /** For the server's log. */
  readonly context: RequestContext;
  /** Epoch milliseconds shared by all the call's requests, retries and queueing. `Infinity` for none. */
  readonly deadlineAt: number;
  readonly signal: AbortSignal;
}

/** One GET. */
export interface OwidRequest {
  /**
   * The endpoint's 400 says what to correct, as the search does for an unknown topic. Its body is
   * then kept whole for {@link rejectionText}, and the log doesn't record it as a fault.
   */
  readonly explains400?: boolean;
  readonly host: OwidHost;
  /** Decoded bytes after which the download stops as `too_large`. Default {@link MAX_DOWNLOAD_BYTES}. */
  readonly maxBytes?: number;
  readonly path: string;
  readonly query?: Iterable<readonly [string, string]>;
  /**
   * Path prefix a redirect must stay under, on the same host. One that leaves it answers `missing`:
   * a chart slug that now leads to an explorer or an article is no longer a chart.
   */
  readonly redirectsWithin?: string;
}

/**
 * What the upstream said. `url` is the one that answered, after any redirects, so a canonical slug
 * and view can be read off it.
 */
export type OwidAnswer<T> =
  | { readonly kind: 'ok'; readonly url: URL; readonly value: T }
  /** A 404, or a redirect out of `redirectsWithin`, whose target `url` then is. */
  | { readonly kind: 'missing'; readonly url: URL }
  /**
   * A 403. JSON or plain text is the producer's restriction on this data; `html` is an edge block
   * on the request, which says nothing about the data.
   */
  | { readonly kind: 'forbidden'; readonly url: URL; readonly body: 'html' | 'json' | 'text' }
  | { readonly kind: 'too_large'; readonly url: URL; readonly limitBytes: number };

/**
 * Reads a body as it arrives. A retry calls it again from the start, so it must keep no state
 * between calls. It may wait for something else first, such as the metadata, as long as that shares
 * the call's signal and deadline: the request keeps its slot meanwhile.
 */
export type BodyReader<T> = (chunks: AsyncIterable<Uint8Array>, url: URL) => Promise<T>;

/** How the client is set up. */
export interface OwidClientOptions {
  /** Replaces the upstream's origins, for a test against a local server. */
  readonly origins?: Readonly<Record<OwidHost, string>>;
  /** This server's version, for the User-Agent. */
  readonly version: string;
}

/** Starts a tool call's clock. Pass the result to every service the call uses. */
export function openCall(ctx: Context): OwidCall {
  return { context: ctx, deadlineAt: Date.now() + CALL_TIMEOUT_MS, signal: ctx.signal };
}

/** The error for a call that ran past its {@link OwidCall.deadlineAt}. */
export function callTimedOut(cause?: unknown): McpError {
  return timedOut(CALL_TIMEOUT_MS / 1000, cause);
}

/**
 * What the upstream said about a request it refused as malformed: the body of the 400 behind an
 * error this client threw. Whole only when the request set {@link OwidRequest.explains400}.
 */
export function rejectionText(error: unknown): string | undefined {
  const failed = error instanceof McpError ? failedResponse(error.cause) : undefined;
  return failed?.status === 400 ? failed.body : undefined;
}

/**
 * Sends every request to Our World in Data. Create one per process: the pacing is per instance.
 *
 * Both methods resolve to a typed answer for the statuses that say something about the data, and
 * throw this server's own errors for the rest: `RateLimited`, `Timeout`, `ServiceUnavailable` and
 * `RequestCancelled`.
 */
export class OwidClient {
  readonly #headers: Readonly<Record<string, string>>;
  readonly #origins: Readonly<Record<OwidHost, string>>;
  readonly #pacer = createPacer({ name: 'owid', maxConcurrent: MAX_CONCURRENT_REQUESTS });

  constructor({ origins = ORIGINS, version }: OwidClientOptions) {
    this.#origins = origins;
    this.#headers = {
      'User-Agent': `global-statistics-mcp-server/${version} (+https://github.com/cyanheads/global-statistics-mcp-server)`,
    };
  }

  /** Fetches JSON and checks it. A body that isn't JSON or fails `schema` is retried, then thrown. */
  getJson<T>(request: OwidRequest, schema: z.ZodType<T>, call: OwidCall): Promise<OwidAnswer<T>> {
    return this.#get(request, /[/+]json\b/, call, async (chunks, url) => {
      const decoder = new TextDecoder();
      let text = '';
      for await (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
      text += decoder.decode();
      try {
        return schema.parse(JSON.parse(text));
      } catch (error) {
        throw unreadable(url, error);
      }
    });
  }

  /**
   * Fetches CSV and hands it to `read` while it downloads. What `read` throws decides the retry: a
   * `ServiceUnavailable` is retried unless its `data.retryable` is false, and any other error ends
   * the request.
   */
  getCsv<T>(request: OwidRequest, read: BodyReader<T>, call: OwidCall): Promise<OwidAnswer<T>> {
    return this.#get(request, /\/csv\b/, call, read);
  }

  async #get<T>(
    request: OwidRequest,
    mediaType: RegExp,
    call: OwidCall,
    read: BodyReader<T>,
  ): Promise<OwidAnswer<T>> {
    const remainingMs = call.deadlineAt - Date.now();
    if (remainingMs <= 0) throw callTimedOut();
    const url = new URL(this.#origins[request.host]);
    url.pathname = request.path;
    url.search = new URLSearchParams([...(request.query ?? [])].map(([k, v]) => [k, v])).toString();

    /** The retry loop rewrites the message of the error it gives up on, so the original is kept. */
    let failure: McpError | undefined;
    try {
      return await withRetry(
        async ({ signal }) => {
          try {
            return await this.#pacer.run(
              () => this.#attempt(url, request, mediaType, { call, signal }, read),
              { signal },
            );
          } catch (error) {
            failure = ownError(error, url, { call, signal });
            throw failure;
          }
        },
        {
          operation: `GET ${url.pathname}`,
          context: call.context,
          signal: call.signal,
          maxRetries: MAX_RETRIES,
          baseDelayMs: RETRY_BASE_DELAY_MS,
          ...(Number.isFinite(remainingMs) && { deadlineMs: remainingMs }),
        },
      );
    } catch (error) {
      throw call.signal.aborted ? callCancelled(error) : (failure ?? error);
    }
  }

  async #attempt<T>(
    start: URL,
    { explains400 = false, maxBytes = MAX_DOWNLOAD_BYTES, redirectsWithin }: OwidRequest,
    mediaType: RegExp,
    { call, signal }: AttemptScope,
    read: BodyReader<T>,
  ): Promise<OwidAnswer<T>> {
    const endsAt = Date.now() + ATTEMPT_TIMEOUT_MS;
    let url = start;
    for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
      const timeoutMs = Math.max(1, endsAt - Date.now());
      const exchange = await this.#exchange(url, timeoutMs, { call, signal }, explains400);
      if (exchange.kind === 'redirect') {
        const target = this.#redirectTarget(url, exchange.location);
        if (
          redirectsWithin !== undefined &&
          (target.origin !== start.origin || !target.pathname.startsWith(redirectsWithin))
        ) {
          return { kind: 'missing', url: target };
        }
        url = target;
        continue;
      }
      if (exchange.kind !== 'response') return exchange;

      const { response } = exchange;
      const contentType = response.headers.get('content-type');
      if (response.body === null || (contentType !== null && !mediaType.test(contentType))) {
        await response.body?.cancel();
        throw unreadable(url, new Error(`Unexpected content type ${contentType}`));
      }
      const body = await readBody(response.body, maxBytes, (chunks) => read(chunks, url));
      return body.complete
        ? { kind: 'ok', url, value: body.value }
        : { kind: 'too_large', url, limitBytes: maxBytes };
    }
    const problem = 'Our World in Data redirected the request too many times.';
    throw sourceUnavailable(problem, start.href, { retryable: false });
  }

  /** One request and the headers of its response. */
  async #exchange(
    url: URL,
    timeoutMs: number,
    { call, signal }: AttemptScope,
    explains400: boolean,
  ) {
    try {
      const response = await fetchWithTimeout(url, timeoutMs, call.context, {
        headers: this.#headers,
        // Followed here instead, because the framework doesn't report the final URL of a failure.
        redirect: 'manual',
        signal,
        errorHeaders: ['content-type', 'location'],
        expectedStatuses: [...REDIRECT_STATUSES, 403, 404, ...(explains400 ? [400] : [])],
        ...(explains400 && { errorBodyLimit: EXPLANATION_BYTES }),
      });
      return { kind: 'response', response } as const;
    } catch (error) {
      const failed = failedResponse(error);
      if (failed === undefined) throw new TransportFailure(error);
      const { status, location } = failed;
      if (REDIRECT_STATUSES.has(status) && location !== undefined) {
        return { kind: 'redirect', location } as const;
      }
      if (status === 404) return { kind: 'missing', url } as const;
      if (status === 403) return { kind: 'forbidden', url, body: bodyKind(failed) } as const;
      const retryAfter = retryAfterSeconds(failed.retryAfter);
      if (status === 429) throw rateLimited(retryAfter, error);
      throw sourceUnavailable(`Our World in Data answered with HTTP ${status}.`, url.href, {
        cause: error,
        retryable: status === 408 || status >= 500,
        ...(retryAfter !== undefined && { retryAfterSeconds: retryAfter }),
      });
    }
  }

  #redirectTarget(from: URL, location: string): URL {
    const target = URL.parse(location, from);
    if (target === null || !Object.values(this.#origins).includes(target.origin)) {
      const problem = 'Our World in Data redirected the request to another site.';
      throw sourceUnavailable(problem, from.href, { retryable: false });
    }
    return target;
  }
}

/** The call an attempt belongs to, and the signal that also fires at the call's deadline. */
interface AttemptScope {
  readonly call: OwidCall;
  readonly signal: AbortSignal;
}

/** Marks a failure of the connection itself, which carries the runtime's text, until it is mapped. */
class TransportFailure extends Error {
  constructor(cause: unknown) {
    super('Transport failure', { cause });
  }
}

const FailedResponseSchema = z.object({
  body: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  retryAfter: z.string().optional(),
  status: z.number(),
});

/** The response behind an error the framework threw for its status; undefined when none arrived. */
function failedResponse(error: unknown) {
  if (!(error instanceof McpError)) return;
  const { data } = FailedResponseSchema.safeParse(error.data);
  return (
    data && {
      body: data.body ?? '',
      contentType: data.headers?.['content-type'] ?? '',
      location: data.headers?.location,
      retryAfter: data.retryAfter,
      status: data.status,
    }
  );
}

function bodyKind({ body, contentType }: { body: string; contentType: string }) {
  const start = body.trimStart();
  if (contentType.includes('html') || start.startsWith('<')) return 'html';
  return contentType.includes('json') || start.startsWith('{') ? 'json' : 'text';
}

/** Whole seconds from either form of the header: a number of seconds, or an HTTP date. */
function retryAfterSeconds(header: string | undefined): number | undefined {
  const value = header?.trim();
  if (!value) return;
  if (/^\d+$/.test(value)) return Number(value);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

function unreadable(url: URL, cause: unknown): McpError {
  return sourceUnavailable(
    'Our World in Data sent an answer in a form this server does not recognize.',
    url.href,
    { cause },
  );
}

/** Maps whatever ended an attempt to an error whose message and data are this server's own. */
function ownError(error: unknown, url: URL, { call, signal }: AttemptScope): McpError {
  if (call.signal.aborted) return callCancelled(error);
  if (signal.aborted) return callTimedOut(error);
  if (error instanceof TransportFailure) {
    const { cause } = error;
    return cause instanceof McpError && cause.code === JsonRpcErrorCode.Timeout
      ? timedOut(ATTEMPT_TIMEOUT_MS / 1000, cause)
      : sourceUnavailable('The connection to Our World in Data failed.', url.href, { cause });
  }
  if (error instanceof McpError) return error;
  return internalError('The answer from Our World in Data could not be processed.', undefined, {
    cause: error,
  });
}

/**
 * Runs `read` over a body, counting bytes as they arrive. How the body ended outranks what `read`
 * made of it, so a reader that wraps or swallows an interrupted download can't hide it.
 */
async function readBody<T>(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  read: (chunks: AsyncIterable<Uint8Array>) => Promise<T>,
): Promise<{ readonly complete: false } | { readonly complete: true; readonly value: T }> {
  const reader = body.getReader();
  const state: { ended: boolean; failure?: TransportFailure; oversized: boolean } = {
    ended: false,
    oversized: false,
  };

  async function* chunks(): AsyncGenerator<Uint8Array> {
    let received = 0;
    while (true) {
      const part = await reader.read().catch((error: unknown) => {
        state.ended = true;
        state.failure = new TransportFailure(error);
        throw state.failure;
      });
      if (part.done) {
        state.ended = true;
        return;
      }
      received += part.value.byteLength;
      if (received > maxBytes) {
        state.oversized = true;
        throw new Error('The download passed its size limit.');
      }
      yield part.value;
    }
  }

  try {
    const value = await read(chunks());
    if (state.failure) throw state.failure;
    return state.oversized ? { complete: false } : { complete: true, value };
  } catch (error) {
    if (state.oversized) return { complete: false };
    throw state.failure ?? error;
  } finally {
    // Frees the connection when the reader stopped early.
    if (!state.ended) await reader.cancel();
  }
}
