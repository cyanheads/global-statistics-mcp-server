/**
 * @fileoverview Runs work under Vitest's fake timers. The clock moves only while nothing else can
 * happen and stops when the work settles, so waits, retries and deadlines come in their real order
 * and `Date.now()` afterwards says how long the work would have taken.
 * @module tests/helpers/virtual-time
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, expect, vi } from 'vitest';

/** Taken before a test replaces it with a fake one. */
const nextTurn = globalThis.setImmediate;

/** More turns than any chain of streams and promises in these tests needs. */
const TURNS = 8;

/** Lets everything that waits for no timer run to its end, without moving the clock. */
export async function quiet(): Promise<void> {
  for (let turn = 0; turn < TURNS; turn++) await new Promise((resolve) => nextTurn(resolve));
}

/** Moves the clock until the work settles. Fails at once when nothing is left that could settle it. */
export async function settle<T>(pending: Promise<T>): Promise<PromiseSettledResult<T>> {
  let outcome: PromiseSettledResult<T> | undefined;
  void Promise.allSettled([pending]).then(([settled]) => {
    outcome = settled;
  });
  while (true) {
    await quiet();
    if (outcome) return outcome;
    if (vi.getTimerCount() === 0) throw new Error('The work waits for something that never comes');
    await vi.advanceTimersToNextTimerAsync();
  }
}

/** The value of work that must succeed. */
export async function done<T>(pending: Promise<T>): Promise<T> {
  const outcome = await settle(pending);
  if (outcome.status === 'rejected') throw outcome.reason;
  return outcome.value;
}

/** The error of work that must fail. */
export async function failed(pending: Promise<unknown>): Promise<McpError> {
  const outcome = await settle(pending);
  if (outcome.status === 'fulfilled') throw new Error('The work should have failed');
  expect(outcome.reason).toBeInstanceOf(McpError);
  return outcome.reason as McpError;
}

/** Fails each test of the file that leaves a rejection no one handles, which would end a server. */
export function failOnUnhandledRejections(): void {
  let unhandled: unknown[];
  const note = (reason: unknown) => unhandled.push(reason);
  beforeEach(() => {
    unhandled = [];
    process.on('unhandledRejection', note);
  });
  afterEach(async () => {
    await quiet();
    process.off('unhandledRejection', note);
    expect(unhandled).toEqual([]);
  });
}
