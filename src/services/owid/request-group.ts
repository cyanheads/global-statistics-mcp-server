/**
 * @fileoverview Requests that serve one outcome: they start together and end together.
 * @module services/owid/request-group
 */

import type { OwidCall } from './owid-client.js';

/**
 * Holds the requests behind one result. Declare it with `await using`: leaving the block, by a
 * return or a throw, aborts what is still running and waits for it to settle.
 */
export class RequestGroup implements AsyncDisposable {
  /** Pass this to the group's requests in place of the caller's own call. */
  readonly call: OwidCall;
  readonly #controller = new AbortController();
  readonly #settled: Promise<unknown>[] = [];

  constructor(call: OwidCall) {
    this.call = { ...call, signal: AbortSignal.any([call.signal, this.#controller.signal]) };
  }

  /**
   * Adds a request that has just begun and returns it. Its failure counts as handled from here on,
   * since one that comes before anything awaits it would otherwise end the process.
   */
  start<T>(request: Promise<T>): Promise<T> {
    this.#settled.push(Promise.allSettled([request]));
    return request;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#controller.abort();
    await Promise.all(this.#settled);
  }
}
