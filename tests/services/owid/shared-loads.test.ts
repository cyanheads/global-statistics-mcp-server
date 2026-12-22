/**
 * @fileoverview Tests for one download shared by several callers: who gets what when one of them
 * leaves, when all do, and when the download fails.
 * @module tests/services/owid/shared-loads.test
 */

import { JsonRpcErrorCode, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type OwidCall, OwidClient, openCall } from '@/services/owid/owid-client.js';
import { SharedLoads } from '@/services/owid/shared-loads.js';
import { csv, FakeUpstream } from '../../helpers/fake-upstream.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A tool call that can be cancelled, with its own time limit. */
function caller(timeLimitMs = 45_000) {
  const controller = new AbortController();
  const call: OwidCall = {
    ...openCall(createMockContext({ signal: controller.signal })),
    deadlineAt: Date.now() + timeLimitMs,
  };
  return { call, leave: () => controller.abort(new Error('secret reason')) };
}

/** A load the test finishes by hand. It keeps every call it was started with. */
function manualLoad<T>() {
  const runs: { call: OwidCall; reject: (error: unknown) => void; resolve: (value: T) => void }[] =
    [];
  const load = (call: OwidCall): Promise<T> => {
    const { promise, reject, resolve } = Promise.withResolvers<T>();
    runs.push({ call, reject, resolve });
    return promise;
  };
  return { load, runs };
}

const cancelled = { code: JsonRpcErrorCode.RequestCancelled };

/** Attaches a handler now, so that a rejection before the assertion isn't unhandled. */
const settle = async (...pending: Promise<unknown>[]) => {
  const outcomes = Promise.allSettled(pending);
  await vi.advanceTimersByTimeAsync(0);
  return outcomes;
};

describe('sharing', () => {
  it('runs one load for every caller of a key, and gives them all its value', async () => {
    const loads = new SharedLoads<object>();
    const { load, runs } = manualLoad<object>();
    const table = {};
    const first = loads.run('a', caller().call, load);
    const second = loads.run('a', caller().call, load);
    await vi.advanceTimersByTimeAsync(1000);
    const late = loads.run('a', caller().call, load);
    expect(runs).toHaveLength(1);

    runs[0]?.resolve(table);
    for (const value of await Promise.all([first, second, late])) expect(value).toBe(table);
  });

  it('runs keys side by side', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const a = loads.run('a', caller().call, load);
    const b = loads.run('b', caller().call, load);
    expect(runs).toHaveLength(2);
    runs[1]?.resolve('B');
    await expect(b).resolves.toBe('B');
    runs[0]?.resolve('A');
    await expect(a).resolves.toBe('A');
  });

  it('keeps nothing once a load is done', async () => {
    const loads = new SharedLoads<string>();
    await expect(loads.run('a', caller().call, async () => 'one')).resolves.toBe('one');
    await expect(loads.run('a', caller().call, async () => 'two')).resolves.toBe('two');
  });

  it('gives a failure to every caller and starts afresh for the next', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const pending = [caller(), caller()].map(({ call }) => loads.run('a', call, load));
    const error = serviceUnavailable('It is down.');
    runs[0]?.reject(error);
    const outcomes = await settle(...pending);
    expect(outcomes).toEqual([
      { reason: error, status: 'rejected' },
      { reason: error, status: 'rejected' },
    ]);
    await expect(loads.run('a', caller().call, async () => 'back')).resolves.toBe('back');
  });

  it('gives the load a call of its own, with no deadline', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const { call } = caller();
    const pending = loads.run('a', call, load);
    expect(runs[0]?.call.deadlineAt).toBe(Number.POSITIVE_INFINITY);
    expect(runs[0]?.call.signal).not.toBe(call.signal);
    expect(runs[0]?.call.context).toBe(call.context);
    runs[0]?.resolve('A');
    await pending;
  });
});

describe('leaving', () => {
  it('ends only the wait of the caller who left', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const [leaving, staying] = [caller(), caller()];
    const left = loads.run('a', leaving.call, load);
    const kept = loads.run('a', staying.call, load);

    leaving.leave();
    expect(await settle(left)).toMatchObject([{ reason: cancelled }]);
    expect(runs[0]?.call.signal.aborted).toBe(false);

    runs[0]?.resolve('A');
    await expect(kept).resolves.toBe('A');
    expect(runs).toHaveLength(1);
  });

  it('stops the load when the last caller leaves', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const callers = [caller(), caller()];
    const pending = callers.map(({ call }) => loads.run('a', call, load));
    for (const { leave } of callers) leave();
    expect(await settle(...pending)).toMatchObject([{ reason: cancelled }, { reason: cancelled }]);
    expect(runs[0]?.call.signal.aborted).toBe(true);
  });

  it('does not put a new caller on a load that was abandoned', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const gone = caller();
    const abandoned = loads.run('a', gone.call, load);
    gone.leave();
    await settle(abandoned);

    const fresh = loads.run('a', caller().call, load);
    expect(runs).toHaveLength(2);
    // The abandoned load ends late. It must not take the new one's place with it.
    runs[0]?.reject(new Error('aborted'));
    await vi.advanceTimersByTimeAsync(0);
    const joined = loads.run('a', caller().call, load);
    expect(runs).toHaveLength(2);
    runs[1]?.resolve('fresh');
    await expect(Promise.all([fresh, joined])).resolves.toEqual(['fresh', 'fresh']);
  });

  it('starts nothing for a caller who has left or whose time is up', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const gone = caller();
    gone.leave();
    const outcomes = await settle(
      loads.run('a', gone.call, load),
      loads.run('a', caller(0).call, load),
    );
    expect(outcomes).toMatchObject([
      { reason: cancelled },
      { reason: { code: JsonRpcErrorCode.Timeout } },
    ]);
    expect(runs).toHaveLength(0);
  });

  it('does not abort a load that has finished', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const pending = loads.run('a', caller().call, load);
    runs[0]?.resolve('A');
    await pending;
    expect(runs[0]?.call.signal.aborted).toBe(false);
  });
});

describe('deadlines', () => {
  it('ends each wait at its own time, and the load at the last of them', async () => {
    const loads = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const start = Date.now();
    const endedAt = [1000, 5000].map((limit) =>
      loads.run('a', caller(limit).call, load).catch((error: unknown) => ({
        after: Date.now() - start,
        error,
      })),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(await endedAt[0]).toMatchObject({
      after: 1000,
      error: { code: JsonRpcErrorCode.Timeout },
    });
    expect(runs[0]?.call.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await endedAt[1]).toMatchObject({
      after: 5000,
      error: { code: JsonRpcErrorCode.Timeout },
    });
    expect(runs[0]?.call.signal.aborted).toBe(true);
  });

  it('leaves no timer behind when a wait is over', async () => {
    const loads = new SharedLoads<string>();
    await loads.run('a', caller().call, async () => 'A');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits without a limit inside another load', async () => {
    const outer = new SharedLoads<string>();
    const inner = new SharedLoads<string>();
    const { load, runs } = manualLoad<string>();
    const pending = outer.run('a', caller(100_000).call, (call) => inner.run('b', call, load));
    await vi.advanceTimersByTimeAsync(90_000);
    runs[0]?.resolve('late');
    await expect(pending).resolves.toBe('late');
  });
});

describe('over the client', () => {
  const PATH = '/grapher/life-expectancy.csv';

  function download(ending: 'complete' | 'stalls') {
    const upstream = new FakeUpstream().install().on(PATH, csv(['a,b\n', '1,2\n'], ending));
    const client = new OwidClient({ version: '1.2.3' });
    const loads = new SharedLoads<number>();
    const run = (call: OwidCall) =>
      loads.run(PATH, call, async (shared) => {
        const answer = await client.getCsv(
          { host: 'site', path: PATH },
          async (chunks) => {
            let bytes = 0;
            for await (const chunk of chunks) bytes += chunk.byteLength;
            return bytes;
          },
          shared,
        );
        return answer.kind === 'ok' ? answer.value : -1;
      });
    return { run, upstream };
  }

  it('downloads once for two callers, one of whom leaves', async () => {
    const { run, upstream } = download('complete');
    const [leaving, staying] = [caller(), caller()];
    const pending = [run(leaving.call), run(staying.call)];
    leaving.leave();
    expect(await settle(...pending)).toMatchObject([
      { reason: cancelled },
      { status: 'fulfilled', value: 8 },
    ]);
    expect(upstream.requests).toHaveLength(1);
  });

  it('closes the connection when both leave, and does not try again', async () => {
    const { run, upstream } = download('stalls');
    const callers = [caller(), caller()];
    const pending = callers.map(({ call }) => run(call));
    const outcomes = Promise.allSettled(pending);
    await vi.advanceTimersByTimeAsync(100);
    for (const { leave } of callers) leave();
    expect(await outcomes).toMatchObject([{ reason: cancelled }, { reason: cancelled }]);
    await vi.runAllTimersAsync();
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.requests[0]?.signal.aborted).toBe(true);
  });
});
