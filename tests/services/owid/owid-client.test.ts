/**
 * @fileoverview Tests for the HTTP client against a fake `fetch`: its own retries, pacing, redirects,
 * deadlines and body reading run for real, on fake time.
 * @module tests/services/owid/owid-client.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  JsonRpcErrorCode,
  McpError,
  serializationError,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_DOWNLOAD_BYTES,
  type OwidAnswer,
  type OwidCall,
  OwidClient,
  type OwidRequest,
  openCall,
  rejectionText,
} from '@/services/owid/owid-client.js';
import {
  csv,
  FakeUpstream,
  json,
  type Reply,
  redirect,
  silence,
  status,
  unreachable,
} from '../../helpers/fake-upstream.js';
import { readFixture } from '../../helpers/owid-fixtures.js';

const SITE = 'https://ourworldindata.org';
const PATH = '/grapher/life-expectancy.csv';
const REQUEST: OwidRequest = { host: 'site', path: PATH };
const Numbered = z.object({ n: z.number() });
const NOW = Date.UTC(2026, 11, 22, 12);

let upstream: FakeUpstream;
let client: OwidClient;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  upstream = new FakeUpstream().install();
  client = new OwidClient({ version: '1.2.3' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const call = (signal?: AbortSignal): OwidCall =>
  openCall(createMockContext(signal ? { signal } : {}));

async function readText(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}

const getJson = (request = REQUEST, on = call()) => client.getJson(request, Numbered, on);
const getText = (request = REQUEST, on = call()) => client.getCsv(request, readText, on);

/** Runs the clock until the request settles, and returns its answer. */
async function answer<T>(pending: Promise<OwidAnswer<T>>): Promise<OwidAnswer<T>> {
  const settled = Promise.allSettled([pending]);
  await vi.runAllTimersAsync();
  const [outcome] = await settled;
  if (outcome.status === 'rejected') throw outcome.reason;
  return outcome.value;
}

/** Runs the clock until the request fails, and returns the error. */
async function failure(pending: Promise<unknown>): Promise<McpError> {
  const settled = Promise.allSettled([pending]);
  await vi.runAllTimersAsync();
  const [outcome] = await settled;
  if (outcome.status === 'fulfilled') throw new Error('The request should have failed');
  expect(outcome.reason).toBeInstanceOf(McpError);
  return outcome.reason as McpError;
}

/** Milliseconds between consecutive requests for a path. */
const gaps = (path = PATH): number[] =>
  upstream
    .sent(path)
    .map(({ at }) => at)
    .flatMap((at, index, all) => (index === 0 ? [] : [at - (all[index - 1] as number)]));

/** Nothing of the runtime's or the upstream's own text may reach a caller. */
function expectOwnWords(error: McpError): void {
  expect(`${error.message} ${JSON.stringify(error.data ?? {})}`).not.toMatch(
    /fetch|ECONN|terminated|secret|Zod|JSON|Unexpected|\.ts\b|\.js\b|failed after/i,
  );
}

describe('a request', () => {
  it('goes to the right host with the query and an honest User-Agent', async () => {
    upstream.on('/v1/indicators/1.metadata.json', json({ n: 7, more: 'ignored' }));
    const request: OwidRequest = {
      host: 'api',
      path: '/v1/indicators/1.metadata.json',
      query: [
        ['a', 'x y&z'],
        ['b', '1'],
      ],
    };
    const result = await answer(getJson(request));
    const href = 'https://api.ourworldindata.org/v1/indicators/1.metadata.json?a=x+y%26z&b=1';
    expect(result).toEqual({ kind: 'ok', url: new URL(href), value: { n: 7 } });
    const [sent] = upstream.requests;
    expect(sent?.url.href).toBe(href);
    expect(sent?.headers.get('user-agent')).toBe(
      'global-statistics-mcp-server/1.2.3 (+https://github.com/cyanheads/global-statistics-mcp-server)',
    );
    expect(sent?.headers.has('from')).toBe(false);
  });

  it.each([
    ['site', 'https://ourworldindata.org'],
    ['api', 'https://api.ourworldindata.org'],
    ['search', 'https://search.owid.io'],
  ] as const)('sends %s requests to %s', async (host, origin) => {
    upstream.on('/x', json({ n: 1 }));
    await answer(getJson({ host, path: '/x' }));
    expect(upstream.requests[0]?.url.origin).toBe(origin);
  });

  it('cannot be sent to another host through its path', async () => {
    upstream.on('//example.com/x', json({ n: 1 }));
    await answer(getJson({ host: 'site', path: '//example.com/x' }));
    expect(upstream.requests[0]?.url.origin).toBe(SITE);
  });

  it('puts characters back together that were cut between chunks', async () => {
    const bytes = new TextEncoder().encode('Côte d’Ivoire,日本');
    upstream.on(PATH, csv([...bytes].map((byte) => new Uint8Array([byte]))));
    expect(await answer(getText())).toMatchObject({ kind: 'ok', value: 'Côte d’Ivoire,日本' });
  });
});

describe('what a status says about the data', () => {
  it('answers missing for a 404, without a retry', async () => {
    upstream.on(
      PATH,
      json(new TextDecoder().decode(readFixture('not-found.json')), { status: 404 }),
    );
    expect(await answer(getText())).toEqual({ kind: 'missing', url: new URL(PATH, SITE) });
    expect(upstream.requests).toHaveLength(1);
  });

  const restricted = new TextDecoder().decode(readFixture('forbidden.json'));
  it.each([
    ['JSON', { 'content-type': 'application/json' }, restricted, 'json'],
    ['JSON with no content type', {}, restricted, 'json'],
    ['plain text', { 'content-type': 'text/plain' }, 'This data cannot be shared.', 'text'],
    ['HTML', { 'content-type': 'text/html; charset=UTF-8' }, '<!DOCTYPE html>', 'html'],
    ['HTML sent as text', { 'content-type': 'text/plain' }, '\n<!DOCTYPE html>', 'html'],
  ])('tells a 403 in %s apart', async (_, headers, text, body) => {
    upstream.on(PATH, status(403, headers, text));
    expect(await answer(getText())).toEqual({ body, kind: 'forbidden', url: new URL(PATH, SITE) });
    expect(upstream.requests).toHaveLength(1);
  });
});

describe('redirects', () => {
  const chart: OwidRequest = { ...REQUEST, redirectsWithin: '/grapher/' };

  it('follows a chain and reports the URL that answered', async () => {
    const target = '/grapher/electricity-mix.csv?metric=generation&source=solar';
    upstream
      .on(PATH, redirect('/grapher/second.csv?a=1'))
      .on('/grapher/second.csv', redirect(`${SITE}${target}`, 302))
      .on('/grapher/electricity-mix.csv', csv(['a,b']));
    expect(await answer(getText(chart))).toEqual({
      kind: 'ok',
      url: new URL(target, SITE),
      value: 'a,b',
    });
    expect(upstream.requests.map(({ url }) => url.pathname + url.search)).toEqual([
      PATH,
      '/grapher/second.csv?a=1',
      target,
    ]);
  });

  it('answers missing with the final URL when the target is gone', async () => {
    upstream.on(PATH, redirect('/grapher/gone.csv')).on('/grapher/gone.csv', status(404));
    expect(await answer(getText(chart))).toEqual({
      kind: 'missing',
      url: new URL('/grapher/gone.csv', SITE),
    });
  });

  it.each([
    ['an explorer', '/explorers/energy'],
    ['a path that only begins alike', '/grapher-old/life-expectancy.csv'],
    ['another of the upstream hosts', 'https://api.ourworldindata.org/grapher/x.csv'],
  ])('answers missing for a chart that now leads to %s, without going there', async (_, target) => {
    upstream.on(PATH, redirect(target));
    expect(await answer(getText(chart))).toEqual({ kind: 'missing', url: new URL(target, SITE) });
    expect(upstream.requests).toHaveLength(1);
  });

  it('moves between the upstream hosts when nothing confines it', async () => {
    upstream.on(PATH, redirect('https://api.ourworldindata.org/v1/x')).on('/v1/x', csv(['a']));
    expect(await answer(getText())).toMatchObject({
      kind: 'ok',
      url: new URL('https://api.ourworldindata.org/v1/x'),
    });
  });

  it.each([
    ['another site', 'https://example.com/grapher/x.csv'],
    ['a host that begins alike', 'https://ourworldindata.org.example.com/grapher/x.csv'],
    ['another scheme', 'http://ourworldindata.org/grapher/x.csv'],
    ['an unreadable address', 'http://[bad'],
  ])('refuses to follow one to %s', async (_, target) => {
    upstream.on(PATH, redirect(target));
    const error = await failure(getText(chart));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect(upstream.requests).toHaveLength(1);
  });

  it('gives up on a loop without starting over', async () => {
    upstream.on(PATH, redirect(PATH));
    const error = await failure(getText(chart));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect(upstream.requests).toHaveLength(6);
  });
});

describe('retries', () => {
  it('waits about 500 ms, then about a second, then gives up', async () => {
    upstream.on(PATH, status(503, {}, 'secret upstream stack'));
    const error = await failure(getText());
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.message).toContain('503');
    expect(error.data).toMatchObject({ retryable: true, url: `${SITE}${PATH}` });
    expectOwnWords(error);
    const [first, second, ...more] = gaps();
    expect(more).toEqual([]);
    expect(Math.abs((first ?? 0) - 500)).toBeLessThanOrEqual(125);
    expect(Math.abs((second ?? 0) - 1000)).toBeLessThanOrEqual(250);
  });

  it.each<[string, Reply]>([
    ['a 500', status(500)],
    ['a 502', status(502)],
    ['a 503', status(503)],
    ['a 408', status(408)],
    ['a 429', status(429)],
    ['a lost connection', unreachable],
    ['JSON cut short', json('{"n":1,"rest":[1,2')],
    ['JSON of another shape', json({ n: 'one' })],
    ['a page of HTML', status(200, { 'content-type': 'text/html' }, '<!DOCTYPE html>')],
    ['no body', () => new Response(null, { headers: { 'content-type': 'application/json' } })],
  ])('recovers after %s', async (_, reply) => {
    upstream.on(PATH, reply, json({ n: 1 }));
    expect(await answer(getJson())).toMatchObject({ kind: 'ok', value: { n: 1 } });
    expect(upstream.requests).toHaveLength(2);
  });

  it.each<[string, Reply]>([
    ['a connection that never works', unreachable],
    ['JSON of another shape', json({ n: 'one' })],
    ['a page of HTML', status(200, { 'content-type': 'text/html' }, '<!DOCTYPE html>')],
  ])('reports %s in its own words after three tries', async (_, reply) => {
    upstream.on(PATH, reply);
    const error = await failure(getJson());
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: true },
    });
    expect(error.cause).toBeDefined();
    expectOwnWords(error);
    expect(upstream.requests).toHaveLength(3);
  });

  it.each([400, 401, 410, 422])('does not repeat a request answered with %i', async (code) => {
    upstream.on(PATH, status(code));
    expect(await failure(getText())).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect(upstream.requests).toHaveLength(1);
  });
});

describe('a 400 that explains itself', () => {
  /** What the search answers for an unknown topic: a list of every valid one. */
  const explanation = new TextDecoder().decode(readFixture('unknown-topic.json'));
  const search: OwidRequest = { explains400: true, host: 'site', path: '/api/search' };
  const headers = { 'content-type': 'application/json' };

  it('keeps the whole explanation for the server and none of it in the error', async () => {
    expect(explanation.length).toBeGreaterThan(2500);
    upstream.on('/api/search', status(400, headers, explanation));
    const error = await failure(getJson(search));
    expect(rejectionText(error)).toBe(explanation);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect(JSON.stringify([error.message, error.data])).not.toContain('Available topics');
    expect(upstream.requests).toHaveLength(1);
  });

  it('has nothing to say for any other failure', async () => {
    upstream.on('/api/search', status(503, headers, explanation));
    expect(rejectionText(await failure(getJson(search)))).toBeUndefined();
    expect(rejectionText(new Error('Unrelated'))).toBeUndefined();
  });
});

describe('Retry-After', () => {
  it.each([
    ['2', 2000],
    [new Date(NOW + 3000).toUTCString(), 3000],
  ])('waits as long as %s says', async (header, waitMs) => {
    upstream.on(PATH, status(429, { 'retry-after': header }), json({ n: 1 }));
    expect(await answer(getJson())).toMatchObject({ kind: 'ok' });
    expect(gaps()).toEqual([waitMs]);
  });

  it.each([
    ['120', 120],
    [new Date(NOW + 90_000).toUTCString(), 90],
  ])('hands a wait of %s to the caller at once', async (header, retryAfter) => {
    upstream.on(PATH, status(429, { 'retry-after': header }));
    const error = await failure(getText());
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter, retryable: true },
    });
    expect(error.message).toContain(`${retryAfter} seconds`);
    expect(upstream.requests).toHaveLength(1);
  });

  it('is left out of the data when the upstream gave none, or nonsense', async () => {
    for (const headers of [{}, { 'retry-after': 'soon' }]) {
      upstream.on(PATH, status(429, headers));
      const error = await failure(getText());
      expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(error.data).not.toHaveProperty('retryAfter');
    }
  });

  it('is honored on a 503 and passed on when it is long', async () => {
    upstream.on(PATH, status(503, { 'retry-after': '4' }), json({ n: 1 }));
    await answer(getJson());
    expect(gaps()).toEqual([4000]);
    upstream.on('/slow', status(503, { 'retry-after': '300' }));
    expect(await failure(getText({ host: 'site', path: '/slow' }))).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryAfter: 300 },
    });
    expect(upstream.sent('/slow')).toHaveLength(1);
  });

  it('does not turn 400, 403, 404, or 3xx answers carrying Retry-After into connection failures', async () => {
    const explanation = new TextDecoder().decode(readFixture('unknown-topic.json'));
    upstream.on(
      '/api/search',
      status(400, { 'content-type': 'application/json', 'retry-after': '10' }, explanation),
    );
    const badRequest = await failure(
      getJson({ explains400: true, host: 'site', path: '/api/search' }),
    );
    expect(rejectionText(badRequest)).toBe(explanation);
    expect(badRequest).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false, retryAfter: 10 },
    });
    expect(badRequest.message).toContain('HTTP 400');
    expect(upstream.sent('/api/search')).toHaveLength(1);

    const restricted = new TextDecoder().decode(readFixture('forbidden.json'));
    upstream.on(
      '/grapher/private.csv',
      status(403, { 'content-type': 'application/json', 'retry-after': '10' }, restricted),
    );
    expect(await answer(getText({ host: 'site', path: '/grapher/private.csv' }))).toEqual({
      body: 'json',
      kind: 'forbidden',
      url: new URL('/grapher/private.csv', SITE),
    });
    expect(upstream.sent('/grapher/private.csv')).toHaveLength(1);

    upstream.on('/grapher/missing.csv', status(404, { 'retry-after': '10' }));
    expect(await answer(getText({ host: 'site', path: '/grapher/missing.csv' }))).toEqual({
      kind: 'missing',
      url: new URL('/grapher/missing.csv', SITE),
    });
    expect(upstream.sent('/grapher/missing.csv')).toHaveLength(1);

    upstream
      .on('/grapher/old.csv', status(301, { location: '/grapher/new.csv', 'retry-after': '10' }))
      .on('/grapher/new.csv', csv(['a,b']));
    expect(
      await answer(
        getText({ host: 'site', path: '/grapher/old.csv', redirectsWithin: '/grapher/' }),
      ),
    ).toEqual({
      kind: 'ok',
      url: new URL('/grapher/new.csv', SITE),
      value: 'a,b',
    });
    expect(upstream.sent('/grapher/old.csv')).toHaveLength(1);
    expect(upstream.sent('/grapher/new.csv')).toHaveLength(1);
  });
});

describe('deadlines', () => {
  const elapsed = () => Date.now() - NOW;

  it('gives a call 45 seconds from when it opened', () => {
    const { signal } = new AbortController();
    const opened = openCall(createMockContext({ signal }));
    expect(opened.deadlineAt).toBe(NOW + 45_000);
    expect(opened.signal).toBe(signal);
  });

  it('gives an attempt 20 seconds, then tries again', async () => {
    upstream.on(PATH, silence, json({ n: 2 }));
    expect(await answer(getJson())).toMatchObject({ kind: 'ok', value: { n: 2 } });
    const [gap = 0] = gaps();
    expect(gap).toBeGreaterThanOrEqual(20_375);
    expect(gap).toBeLessThanOrEqual(20_625);
  });

  it('counts the body in the 20 seconds', async () => {
    upstream.on(PATH, csv(['a,b\n'], 'stalls'), csv(['a,b\n']));
    expect(await answer(getText())).toMatchObject({ kind: 'ok', value: 'a,b\n' });
    expect(gaps()[0]).toBeGreaterThanOrEqual(20_375);
    expect(gaps()[0]).toBeLessThanOrEqual(20_625);
  });

  it('counts the redirects in the 20 seconds too', async () => {
    const slowRedirect: Reply = async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      return redirect('/grapher/moved.csv')(request);
    };
    upstream.on(PATH, slowRedirect, csv(['a'])).on('/grapher/moved.csv', silence);
    expect(await answer(getText())).toMatchObject({ kind: 'ok', value: 'a' });
    expect(gaps()[0]).toBeGreaterThanOrEqual(20_375);
    expect(gaps()[0]).toBeLessThanOrEqual(20_625);
  });

  it('ends the whole call at 45 seconds, whatever is still running', async () => {
    upstream.on(PATH, silence);
    const settledAt = getText().catch((error: unknown) => ({ at: elapsed(), error }));
    await vi.runAllTimersAsync();
    const outcome = await settledAt;
    expect(outcome).toMatchObject({ at: 45_000, error: { code: JsonRpcErrorCode.Timeout } });
    const { error } = outcome as { error: McpError };
    expect(error.message).toContain('45 seconds');
    expectOwnWords(error);
    expect(upstream.requests).toHaveLength(3);
    expect(upstream.requests.every(({ signal }) => signal.aborted)).toBe(true);
  });

  it('shares what is left of the call between its requests', async () => {
    const shared = call();
    await vi.advanceTimersByTimeAsync(44_000);
    upstream.on(PATH, silence);
    const error = await failure(getText(REQUEST, shared));
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(elapsed()).toBe(45_000);
    expect(upstream.requests).toHaveLength(1);
  });

  it('sends nothing for a call that is already over', async () => {
    const shared = call();
    await vi.advanceTimersByTimeAsync(45_000);
    expect((await failure(getText(REQUEST, shared))).code).toBe(JsonRpcErrorCode.Timeout);
    expect(upstream.requests).toHaveLength(0);
  });

  it('reports the failure itself when no time is left to retry it', async () => {
    const shared = call();
    await vi.advanceTimersByTimeAsync(44_800);
    upstream.on(PATH, status(503));
    const error = await failure(getText(REQUEST, shared));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.message).toContain('503');
  });

  it('sets no deadline for a call without one', async () => {
    upstream.on(PATH, silence, silence, csv(['late']));
    const endless: OwidCall = { ...call(), deadlineAt: Number.POSITIVE_INFINITY };
    expect(await answer(getText(REQUEST, endless))).toMatchObject({ value: 'late' });
  });
});

describe('cancelling', () => {
  /** Aborts at the given time and returns the error; the clock keeps running afterwards. */
  async function cancelledAfter(ms: number): Promise<McpError> {
    const controller = new AbortController();
    const pending = getText(REQUEST, call(controller.signal));
    const caught = pending.then(
      () => undefined,
      (error: unknown) => ({ at: Date.now() - NOW, error: error as McpError }),
    );
    await vi.advanceTimersByTimeAsync(ms);
    controller.abort(new Error('secret reason'));
    await vi.runAllTimersAsync();
    const outcome = await caught;
    expect(outcome?.at).toBe(ms);
    return outcome?.error as McpError;
  }

  it.each<[string, number, Reply]>([
    ['before the headers', 100, silence],
    ['in the middle of the body', 100, csv(['a,b\n'], 'stalls')],
    ['between two tries', 200, status(503)],
  ])('stops %s, at once and for good', async (_, ms, reply) => {
    upstream.on(PATH, reply);
    const error = await cancelledAfter(ms);
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expectOwnWords(error);
    expect(upstream.requests).toHaveLength(1);
  });

  it('is not mistaken for a timeout when the caller gives one as the reason', async () => {
    upstream.on(PATH, silence);
    const controller = new AbortController();
    const pending = failure(getText(REQUEST, call(controller.signal)));
    controller.abort(new DOMException('too slow', 'TimeoutError'));
    expect((await pending).code).toBe(JsonRpcErrorCode.RequestCancelled);
  });

  it('sends nothing for a caller who has left already', async () => {
    const error = await failure(getText(REQUEST, call(AbortSignal.abort())));
    expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(upstream.requests).toHaveLength(0);
  });
});

describe('pacing', () => {
  it('keeps six requests open and starts the next when a body has been read', async () => {
    const release: (() => void)[] = [];
    const held: Reply = async () => {
      await new Promise<void>((resolve) => release.push(resolve));
      return new Response('done', { headers: { 'content-type': 'text/csv' } });
    };
    const paths = Array.from({ length: 8 }, (_, index) => `/grapher/${index}.csv`);
    for (const path of paths) upstream.on(path, held);
    const pending = paths.map((path) => getText({ host: 'site', path }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(upstream.requests).toHaveLength(6);

    release[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(upstream.requests).toHaveLength(7);
    await expect(pending[0]).resolves.toMatchObject({ value: 'done' });

    for (let open = release[1], next = 2; open; open = release[next++]) {
      open();
      await vi.advanceTimersByTimeAsync(0);
    }
    await expect(Promise.all(pending)).resolves.toHaveLength(8);
  });

  it('holds the slot while a body is still arriving', async () => {
    const paths = Array.from({ length: 6 }, (_, index) => `/grapher/${index}.csv`);
    for (const path of paths) upstream.on(path, csv(['a'], 'stalls'));
    upstream.on(PATH, csv(['b']));
    const controller = new AbortController();
    const slow = paths.map((path) => getText({ host: 'site', path }, call(controller.signal)));
    const settled = Promise.allSettled(slow);
    const waiting = getText();
    await vi.advanceTimersByTimeAsync(1000);
    expect(upstream.sent(PATH)).toHaveLength(0);

    controller.abort();
    await settled;
    await vi.advanceTimersByTimeAsync(0);
    await expect(waiting).resolves.toMatchObject({ kind: 'ok', value: 'b' });
  });

  it('lets a caller leave the queue, or run out of time in it, without sending', async () => {
    const paths = Array.from({ length: 6 }, (_, index) => `/grapher/${index}.csv`);
    for (const path of paths) upstream.on(path, silence);
    const settled = Promise.allSettled(paths.map((path) => getText({ host: 'site', path })));
    const controller = new AbortController();
    const outcomes = Promise.allSettled([
      getText(REQUEST, call(controller.signal)),
      // Its time ends before any of the six gives up its slot at 20 seconds.
      getText(REQUEST, { ...call(), deadlineAt: NOW + 10_000 }),
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    await vi.advanceTimersByTimeAsync(9000);
    expect(await outcomes).toMatchObject([
      { reason: { code: JsonRpcErrorCode.RequestCancelled } },
      { reason: { code: JsonRpcErrorCode.Timeout } },
    ]);
    await vi.runAllTimersAsync();
    await settled;
    expect(upstream.sent(PATH)).toHaveLength(0);
  });
});

describe('reading a body', () => {
  it('stops a download past its limit and says what the limit was', async () => {
    const seen: number[] = [];
    upstream.on(PATH, csv(['aaaa', 'bbbb', 'cccc', 'dddd']));
    const result = await answer(
      client.getCsv(
        { ...REQUEST, maxBytes: 10 },
        async (chunks) => {
          for await (const chunk of chunks) seen.push(chunk.byteLength);
        },
        call(),
      ),
    );
    expect(result).toEqual({ kind: 'too_large', limitBytes: 10, url: new URL(PATH, SITE) });
    expect(seen).toEqual([4, 4]);
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.cancelledBodies).toEqual([PATH]);
  });

  it('takes a download of exactly the limit, which is 64 MB unless told otherwise', async () => {
    upstream.on(PATH, csv(['aaaa', 'bbbb']));
    expect(await answer(getText({ ...REQUEST, maxBytes: 8 }))).toMatchObject({ kind: 'ok' });
    expect(MAX_DOWNLOAD_BYTES).toBe(67_108_864);
    upstream.on('/big', csv([new Uint8Array(MAX_DOWNLOAD_BYTES), 'x']));
    const read = async (chunks: AsyncIterable<Uint8Array>) => {
      for await (const _ of chunks);
    };
    const request: OwidRequest = { host: 'site', path: '/big' };
    expect(await answer(client.getCsv(request, read, call()))).toMatchObject({
      kind: 'too_large',
      limitBytes: 67_108_864,
    });
  });

  it('does not let a reader hide that the limit was passed', async () => {
    upstream.on(PATH, csv(['aaaa', 'bbbb']));
    const swallow = async (chunks: AsyncIterable<Uint8Array>) => {
      try {
        for await (const _ of chunks);
      } catch {
        return 'looks fine';
      }
      return 'fine';
    };
    const result = await answer(client.getCsv({ ...REQUEST, maxBytes: 4 }, swallow, call()));
    expect(result.kind).toBe('too_large');
  });

  it('starts the reader over after a connection lost in the middle', async () => {
    const reads: string[][] = [];
    const read = async (chunks: AsyncIterable<Uint8Array>) => {
      const parts: string[] = [];
      reads.push(parts);
      for await (const chunk of chunks) parts.push(new TextDecoder().decode(chunk));
      return parts.join('');
    };
    upstream.on(PATH, csv(['one,', 'two'], 'connection_lost'), csv(['one,', 'two,', 'three']));
    expect(await answer(client.getCsv(REQUEST, read, call()))).toMatchObject({
      kind: 'ok',
      value: 'one,two,three',
    });
    expect(reads).toEqual([
      ['one,', 'two'],
      ['one,', 'two,', 'three'],
    ]);
  });

  it('does not let a reader pass off half a file as a whole one', async () => {
    upstream.on(PATH, csv(['half'], 'connection_lost'));
    const swallow = async (chunks: AsyncIterable<Uint8Array>) => {
      try {
        for await (const _ of chunks);
      } catch {
        return 'half';
      }
      return 'whole';
    };
    const error = await failure(client.getCsv(REQUEST, swallow, call()));
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expectOwnWords(error);
    expect(upstream.requests).toHaveLength(3);
  });

  it('frees the connection when the reader stops early', async () => {
    upstream.on(PATH, csv(['first', 'second'], 'stalls'));
    const first = async (chunks: AsyncIterable<Uint8Array>) => {
      for await (const chunk of chunks) return new TextDecoder().decode(chunk);
      return '';
    };
    expect(await answer(client.getCsv(REQUEST, first, call()))).toMatchObject({ value: 'first' });
    expect(upstream.cancelledBodies).toEqual([PATH]);
  });

  it("passes on a reader's own verdict on the file, without a retry", async () => {
    upstream.on(PATH, csv(['a']));
    const verdict = serializationError('Two rows for one time.', { row: 5 });
    const read = async () => {
      throw verdict;
    };
    expect(await failure(client.getCsv(REQUEST, read, call()))).toBe(verdict);
    expect(upstream.requests).toHaveLength(1);
  });

  it('retries when the reader calls the source unavailable, unless it rules that out', async () => {
    const readWith = (data: Record<string, unknown>) => async () => {
      throw serviceUnavailable('The files do not match.', data);
    };
    upstream.on(PATH, csv(['a']));
    await failure(client.getCsv(REQUEST, readWith({}), call()));
    expect(upstream.requests).toHaveLength(3);
    await failure(client.getCsv(REQUEST, readWith({ retryable: false }), call()));
    expect(upstream.requests).toHaveLength(4);
  });

  it('turns a bug in the reader into an internal error with nothing of it in the text', async () => {
    upstream.on(PATH, csv(['a']));
    const read = async () => {
      throw new TypeError('x is undefined at parser.ts');
    };
    const error = await failure(client.getCsv(REQUEST, read, call()));
    expect(error.code).toBe(JsonRpcErrorCode.InternalError);
    expectOwnWords(error);
    expect(upstream.requests).toHaveLength(1);
  });
});
