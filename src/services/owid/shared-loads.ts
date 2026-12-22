/**
 * @fileoverview Lets concurrent calls for the same thing share one download.
 * @module services/owid/shared-loads
 */

import { callCancelled } from './dataset-errors.js';
import { callTimedOut, type OwidCall } from './owid-client.js';

interface SharedLoad<T> {
  readonly abort: () => void;
  readonly result: Promise<T>;
  settled: boolean;
  waiters: number;
}

/**
 * Runs one load per key at a time and gives its outcome to every caller waiting on that key.
 *
 * Each caller keeps its own cancellation and deadline: one that leaves gets its own error and the
 * others keep waiting. When the last leaves, the load is aborted. Nothing is kept once a load
 * settles, so `load` itself stores a value worth caching; a caller that arrives afterwards then
 * finds it there.
 */
export class SharedLoads<T> {
  readonly #loads = new Map<string, SharedLoad<T>>();

  /**
   * Waits for the load under `key`, starting it when none is running.
   *
   * @param load - Called with a call of its own, whose signal fires when every waiter has gone and
   *   which has no deadline, since callers with different deadlines may be waiting. Pass it on to
   *   the requests in place of `call`.
   * @throws {McpError} `RequestCancelled` or `Timeout` when this caller's own signal or deadline
   *   ends the wait; otherwise whatever `load` threw.
   */
  async run(key: string, call: OwidCall, load: (call: OwidCall) => Promise<T>): Promise<T> {
    if (call.signal.aborted) throw callCancelled(call.signal.reason);
    if (call.deadlineAt <= Date.now()) throw callTimedOut();
    const shared = this.#loads.get(key) ?? this.#start(key, call, load);
    shared.waiters += 1;
    try {
      return await waitWithin(shared.result, call);
    } finally {
      shared.waiters -= 1;
      if (shared.waiters === 0 && !shared.settled) {
        // Removed before the abort, so a caller arriving now starts afresh instead of joining it.
        this.#loads.delete(key);
        shared.abort();
      }
    }
  }

  #start(key: string, { context }: OwidCall, load: (call: OwidCall) => Promise<T>): SharedLoad<T> {
    const controller = new AbortController();
    const shared: SharedLoad<T> = {
      abort: () => controller.abort(),
      result: load({ context, deadlineAt: Number.POSITIVE_INFINITY, signal: controller.signal }),
      settled: false,
      waiters: 0,
    };
    this.#loads.set(key, shared);
    const settle = () => {
      shared.settled = true;
      // An abandoned load can settle after a new one took its key.
      if (this.#loads.get(key) === shared) this.#loads.delete(key);
    };
    // Handles the rejection too: an abandoned load fails with no waiter left to receive it.
    shared.result.then(settle, settle);
    return shared;
  }
}

/** Settles as `result` does, or rejects first when the caller cancels or its deadline passes. */
function waitWithin<T>(result: Promise<T>, call: OwidCall): Promise<T> {
  const { promise, reject, resolve } = Promise.withResolvers<T>();
  const cancel = () => reject(callCancelled(call.signal.reason));
  call.signal.addEventListener('abort', cancel, { once: true });
  // A load nested in another one has no deadline, and a timer can't be set for infinity.
  const timer = Number.isFinite(call.deadlineAt)
    ? setTimeout(() => reject(callTimedOut()), call.deadlineAt - Date.now())
    : undefined;
  result.then(resolve, reject);
  return promise.finally(() => {
    clearTimeout(timer);
    call.signal.removeEventListener('abort', cancel);
  });
}
