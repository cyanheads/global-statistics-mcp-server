#!/usr/bin/env bun
/**
 * @fileoverview Print the names that someone has to sort for `src/services/owid/data/country-groups.json`:
 * those on charts about countries that neither it nor the regions table has, commonest first.
 * @module scripts/review-group-names
 *
 * No source lists every group of countries that datasets have, and an ending such as "(FAO)" is on
 * fishing areas too, so the file is kept by hand. Run this after `build-regions.ts`. It asks the chart
 * search for every topic, one page at a time, which is some 300 requests in a few minutes. Datasets
 * without a chart are not seen.
 *
 * A name belongs in the file when it stands for several countries or territories together, such as
 * "Asia (excl. China)", "OECD average" or "China (FAO)", which adds Hong Kong, Macao and Taiwan.
 * Leave out, along with whatever is in doubt:
 * - remainders ("Rest of World") and aid not assigned to a country ("Africa, regional (OECD)")
 * - a stand-in for countries that had no figures of their own yet ("Belgium-Luxembourg (FAO)")
 * - a name that means something else in another dataset ("West Africa" is also a fishing region)
 *
 * Copy each name as printed, spaces included. The file is sorted by the form that names are compared
 * in, and where two share one, the one on more charts goes first.
 *
 * @example
 * // bun run scripts/review-group-names.ts
 */

import { setTimeout as pause } from 'node:timers/promises';
import { z } from '@cyanheads/mcp-ts-core';
import { findGroupName, findRegions, isAboutCountries } from '../src/services/owid/regions.js';

const SEARCH_URL = 'https://ourworldindata.org/api/search';
const PAUSE_MS = 250;
const TIMEOUT_MS = 30_000;
const TOPIC_SEPARATOR = ', ';

const PageSchema = z.object({
  nbPages: z.number(),
  results: z.array(
    z.object({
      availableEntities: z.array(z.string()).nullish(),
      /** The full list, where the first one was cut short. Empty elsewhere. */
      originalAvailableEntities: z.array(z.string()).nullish(),
      slug: z.string(),
    }),
  ),
});

/** A chart, or one view of it, with the names of its entities. */
export interface Hit {
  readonly entities: readonly string[];
  readonly slug: string;
}

/** The names nothing lists on charts about countries, each with how many charts have it. */
export function countUnlistedNames(hits: Iterable<Hit>): [name: string, charts: number][] {
  const slugs = new Map<string, Set<string>>();
  for (const { entities, slug } of hits) {
    const records = findRegions(entities.map((name) => ({ name })));
    if (!isAboutCountries(records)) continue;
    for (const [index, name] of entities.entries()) {
      if (records[index] || findGroupName(name) !== undefined) continue;
      slugs.set(name, (slugs.get(name) ?? new Set()).add(slug));
    }
  }
  return [...slugs]
    .map(([name, { size }]): [string, number] => [name, size])
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
}

async function search(topics: string, page: number): Promise<Response> {
  await pause(PAUSE_MS);
  const query = new URLSearchParams({
    type: 'charts',
    hitsPerPage: '100',
    page: `${page}`,
    topics,
  });
  const response = await fetch(`${SEARCH_URL}?${query}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.ok || response.status === 400) return response;
  throw new Error(`${response.url} answered ${response.status}.`);
}

/** Every hit in a topic, or `undefined` when the search has no such topic. */
async function readTopic(topic: string): Promise<Hit[] | undefined> {
  const hits: Hit[] = [];
  for (let page = 0, pageCount = 1; page < pageCount; page++) {
    const response = await search(topic, page);
    if (response.status === 400) return;
    const { nbPages, results } = PageSchema.parse(await response.json());
    pageCount = nbPages;
    for (const { availableEntities, originalAvailableEntities, slug } of results) {
      const entities = originalAvailableEntities?.length
        ? originalAvailableEntities
        : (availableEntities ?? []);
      hits.push({ entities, slug });
    }
  }
  return hits;
}

/** The search names its topics when it refuses one. */
async function listTopics(): Promise<string> {
  const { error } = z.object({ error: z.string() }).parse(await (await search('?', 0)).json());
  const topics = /Available topics: (.+)$/s.exec(error)?.[1];
  if (!topics) throw new Error(`The search did not list its topics: ${error}`);
  return topics;
}

/** Reads every topic. One has the list's separator in its name, so a refused part joins the next. */
async function readCharts(): Promise<Hit[]> {
  const hits: Hit[] = [];
  let refused = '';
  for (const part of (await listTopics()).split(TOPIC_SEPARATOR)) {
    const topic = refused ? `${refused}${TOPIC_SEPARATOR}${part}` : part;
    const found = await readTopic(topic);
    refused = found ? '' : topic;
    hits.push(...(found ?? []));
  }
  if (refused) throw new Error(`The search has no topic "${refused}", which it listed.`);
  return hits;
}

if (import.meta.main) {
  const hits = await readCharts();
  const names = countUnlistedNames(hits);
  for (const [name, charts] of names) console.log(`${charts}\t${JSON.stringify(name)}`);
  const chartCount = new Set(hits.map(({ slug }) => slug)).size;
  console.error(`${names.length} unlisted names, from ${chartCount} charts`);
}
