/**
 * @fileoverview Runs the configuration under Node in a folder with an `.env` file, since only a
 * process of its own shows whether the file is read before the switches are.
 * @module tests/integration/server-config.int.test
 */

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';

const MODULE = new URL('../../src/config/server-config.ts', import.meta.url).href;
const SCRIPT = `
  import { toolSwitches } from ${JSON.stringify(MODULE)};
  process.stdout.write(JSON.stringify(toolSwitches()));
`;

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'globalstats-config-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true });
});

/** The switches as Node reads them in `folder`, with only the given variables set. */
async function switchesUnderNode(env: Record<string, string> = {}) {
  const { stdout } = await promisify(execFile)('node', ['--input-type=module', '--eval', SCRIPT], {
    cwd: folder,
    env: { PATH: process.env.PATH, ...env },
  });
  return JSON.parse(stdout);
}

it('takes CANVAS_PROVIDER_TYPE=none from .env', async () => {
  await writeFile(
    join(folder, '.env'),
    'CANVAS_PROVIDER_TYPE=none\nGLOBALSTATS_CLAMP_LIMITS=false\n',
  );
  expect(await switchesUnderNode()).toEqual({
    canvas: false,
    canvasUnset: false,
    clampLimits: false,
    dataframeDrop: false,
  });
});

it('prefers a variable that is set over the one in .env', async () => {
  await writeFile(join(folder, '.env'), 'CANVAS_PROVIDER_TYPE=none\n');
  expect(await switchesUnderNode({ CANVAS_PROVIDER_TYPE: 'duckdb' })).toMatchObject({
    canvas: true,
    canvasUnset: false,
  });
});

it('has the defaults with no .env', async () => {
  expect(await switchesUnderNode()).toMatchObject({ canvas: true, canvasUnset: true });
});
