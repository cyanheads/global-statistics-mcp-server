/**
 * @fileoverview Runs a tool that reads a dataset the way a client does: every service is real, and
 * only `fetch` is replaced.
 * @module tests/helpers/dataset-tool
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { initChartService } from '@/services/owid/chart-service.js';
import { initDatasetService } from '@/services/owid/dataset-service.js';
import { initIndicatorService } from '@/services/owid/indicator-service.js';
import { OwidClient } from '@/services/owid/owid-client.js';
import type { ErrorResult } from './error-result.js';
import { FakeUpstream, type Reply } from './fake-upstream.js';
import { readText, textOf } from './markdown-reader.js';
import type { ChartFixture } from './owid-fixtures.js';
import {
  configPath,
  csvFixture,
  csvPath,
  jsonFixture,
  lookupPath,
  metadataPath,
  noDimensions,
  serveOwid,
} from './owid-site.js';
import { done } from './virtual-time.js';

/** The tool definition's type, whatever its schemas are. */
type AnyTool = Parameters<typeof runToolContract>[0];

/** A call's arguments, as a client sends them. */
export type ToolInput = Record<string, unknown>;

/** A result that succeeded: what `structuredContent` holds, and `content[]` as one text. */
export interface Answer<T> {
  readonly result: T;
  readonly text: string;
}

/** Puts Our World in Data in place for each test of the file, with nothing cached yet. */
export function withOwid(): () => FakeUpstream {
  let upstream: FakeUpstream;
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12) });
    upstream = serveOwid(new FakeUpstream().install());
    const client = new OwidClient({ version: '1.2.3' });
    initDatasetService(initChartService(client), initIndicatorService(client));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  return () => upstream;
}

/** Puts a chart with one view in place, from its two fixtures unless others are given. */
export function serveChart(
  upstream: FakeUpstream,
  slug: ChartFixture | (string & {}),
  {
    csv = csvFixture(`${slug}.csv`),
    metadata = jsonFixture(`${slug}.metadata.json`),
  }: { readonly csv?: Reply; readonly metadata?: Reply } = {},
): void {
  upstream
    .on(metadataPath(slug), metadata)
    .on(csvPath(slug), csv)
    .on(configPath(slug), jsonFixture('maternal-mortality.config.json'))
    .on(lookupPath(slug), noDimensions);
}

async function run(tool: AnyTool, input: ToolInput, signal?: AbortSignal) {
  const result = await done(runToolContract(tool, input, signal && { context: { signal } }));
  // As a client receives it, where a field that is undefined is absent.
  return { ...JSON.parse(JSON.stringify(result)), text: textOf(result.content) };
}

/** Runs a call that must succeed. */
export async function answer<T>(tool: AnyTool, input: ToolInput): Promise<Answer<T>> {
  const { isError, structuredContent, text } = await run(tool, input);
  expect(isError, text).toBeFalsy();
  return { result: structuredContent as T, text };
}

/** Runs a call that must fail. */
export async function refusal(
  tool: AnyTool,
  input: ToolInput,
  signal?: AbortSignal,
): Promise<ErrorResult> {
  const { isError, structuredContent, text } = await run(tool, input, signal);
  expect(isError, text).toBe(true);
  return { ...(structuredContent as Pick<ErrorResult, 'error'>), text };
}

/** The notice, once it is known to be on both surfaces. */
export function noticeOf({
  result,
  text,
}: Answer<{ readonly notice?: string }>): string | undefined {
  const { notice } = result;
  // It comes after the result, set off by two blank lines.
  const [, trailer = ''] = text.split('\n\n\n');
  if (notice === undefined) expect(trailer).not.toMatch(/^> /m);
  else expect(readText(trailer)).toContain(`> ${notice.replaceAll('\n', '\n> ')}`);
  return notice;
}
