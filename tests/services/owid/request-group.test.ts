/**
 * @fileoverview Tests that requests serving one outcome end with it.
 * @module tests/services/owid/request-group.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwidCall } from '@/services/owid/owid-client.js';
import { RequestGroup } from '@/services/owid/request-group.js';
import { newCall } from '../../helpers/owid-site.js';
import { failOnUnhandledRejections, quiet } from '../../helpers/virtual-time.js';

/** A request that runs until its signal fires, then takes a moment to close. */
function openRequest({ signal }: OwidCall, log: string[]): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => {
      log.push('aborted');
      void quiet().then(() => {
        log.push('closed');
        reject(signal.reason);
      });
    });
  });
}

let log: string[];

beforeEach(() => {
  log = [];
});

failOnUnhandledRejections();

describe('a group of requests', () => {
  it('ends what is still running when its block returns, and waits until it has', async () => {
    const run = async () => {
      await using requests = new RequestGroup(newCall());
      requests.start(openRequest(requests.call, log));
      return 'answered';
    };
    expect(await run()).toBe('answered');
    expect(log).toEqual(['aborted', 'closed']);
  });

  it('does the same when its block throws, and lets the error through', async () => {
    const run = async () => {
      await using requests = new RequestGroup(newCall());
      requests.start(openRequest(requests.call, log));
      throw new Error('One of them failed');
    };
    await expect(run()).rejects.toThrow('One of them failed');
    expect(log).toEqual(['aborted', 'closed']);
  });

  it('hands back the request itself, with its value and its failure', async () => {
    await using requests = new RequestGroup(newCall());
    await expect(requests.start(Promise.resolve(7))).resolves.toBe(7);
    await expect(requests.start(Promise.reject(new Error('refused')))).rejects.toThrow('refused');
  });

  it('holds a failure that comes before anyone waits for it', async () => {
    await using requests = new RequestGroup(newCall());
    const request = requests.start(Promise.reject(new Error('early')));
    await quiet();
    await expect(request).rejects.toThrow('early');
  });

  it('passes on a cancelled call, without a signal of its own reaching the caller', async () => {
    const caller = new AbortController();
    const call = newCall(caller.signal);
    const cancelled = new RequestGroup(call);
    caller.abort(new Error('gone'));
    expect(cancelled.call.signal.aborted).toBe(true);
    expect(cancelled.call.signal.reason).toEqual(new Error('gone'));

    const other = newCall();
    const finished = new RequestGroup(other);
    await finished[Symbol.asyncDispose]();
    expect(finished.call.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
  });

  it("keeps the call's deadline and context", () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 22) });
    const call = newCall();
    vi.useRealTimers();
    const { context, deadlineAt } = new RequestGroup(call).call;
    expect(deadlineAt).toBe(Date.UTC(2026, 11, 22) + 45_000);
    expect(context).toBe(call.context);
  });
});
