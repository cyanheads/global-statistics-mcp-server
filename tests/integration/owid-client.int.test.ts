/**
 * @fileoverview The HTTP client over real sockets on loopback, for what a fake `fetch` can't show:
 * decompression, the runtime's own redirect and abort behavior, and connections being closed.
 * @module tests/integration/owid-client.int.test
 */

import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OwidClient, type OwidRequest, openCall } from '@/services/owid/owid-client.js';

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

let server: Server;
let origin: string;
let client: OwidClient;
let handlers: Map<string, Handler>;
let requested: IncomingMessage[];

beforeEach(async () => {
  handlers = new Map();
  requested = [];
  server = createServer((request, response) => {
    requested.push(request);
    const { pathname } = new URL(request.url ?? '', origin);
    const handle = handlers.get(pathname);
    if (handle) handle(request, response);
    else response.writeHead(500).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  client = new OwidClient({
    origins: { api: origin, search: origin, site: origin },
    version: '1.2.3',
  });
});

afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
});

const chart = (name: string, more: Partial<OwidRequest> = {}): OwidRequest => ({
  host: 'site',
  path: `/grapher/${name}`,
  ...more,
});
const call = (signal?: AbortSignal) => openCall(createMockContext(signal ? { signal } : {}));

async function countBytes(chunks: AsyncIterable<Uint8Array>): Promise<number> {
  let bytes = 0;
  for await (const chunk of chunks) bytes += chunk.byteLength;
  return bytes;
}

it('follows a redirect itself and sends its own User-Agent on each request', async () => {
  handlers.set('/grapher/old.metadata.json', (_, response) =>
    response.writeHead(301, { location: '/grapher/new.metadata.json?metric=generation' }).end(),
  );
  handlers.set('/grapher/new.metadata.json', (_, response) =>
    response.writeHead(200, { 'content-type': 'application/json' }).end('{"n":1}'),
  );
  const answer = await client.getJson(
    chart('old.metadata.json', { redirectsWithin: '/grapher/' }),
    z.object({ n: z.number() }),
    call(),
  );
  expect(answer).toEqual({
    kind: 'ok',
    url: new URL('/grapher/new.metadata.json?metric=generation', origin),
    value: { n: 1 },
  });
  expect(requested.map(({ headers }) => headers['user-agent'])).toEqual(
    Array(2).fill(
      'global-statistics-mcp-server/1.2.3 (+https://github.com/cyanheads/global-statistics-mcp-server)',
    ),
  );
});

it('counts the size limit in decoded bytes', async () => {
  const body = gzipSync(new Uint8Array(200_000));
  expect(body.byteLength).toBeLessThan(1000);
  handlers.set('/grapher/zeros.csv', (_, response) =>
    response.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'text/csv' }).end(body),
  );
  expect(await client.getCsv(chart('zeros.csv'), countBytes, call())).toMatchObject({
    kind: 'ok',
    value: 200_000,
  });
  const limited = chart('zeros.csv', { maxBytes: 100_000 });
  expect(await client.getCsv(limited, countBytes, call())).toMatchObject({
    kind: 'too_large',
    limitBytes: 100_000,
  });
});

/** Serves an endless CSV and resolves when its connection closes. */
function endless(name: string): Promise<unknown> {
  return new Promise((resolve) => {
    handlers.set(`/grapher/${name}`, (_, response) => {
      response.on('close', resolve);
      response.writeHead(200, { 'content-type': 'text/csv' });
      const send = () => {
        while (response.write('a'.repeat(65_536)));
      };
      response.on('drain', send);
      send();
    });
  });
}

it('closes the connection when a download passes its limit', async () => {
  const closed = endless('endless.csv');
  const answer = await client.getCsv(
    chart('endless.csv', { maxBytes: 1_000_000 }),
    countBytes,
    call(),
  );
  expect(answer.kind).toBe('too_large');
  await closed;
  expect(requested).toHaveLength(1);
});

it('closes the connection when the caller cancels in the middle of a body', async () => {
  const closed = endless('endless.csv');
  const controller = new AbortController();
  const read = async (chunks: AsyncIterable<Uint8Array>) => {
    for await (const _ of chunks) controller.abort();
  };
  await expect(
    client.getCsv(chart('endless.csv'), read, call(controller.signal)),
  ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  await closed;
  expect(requested).toHaveLength(1);
});
