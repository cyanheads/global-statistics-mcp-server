#!/usr/bin/env bun
/**
 * @fileoverview Generate `src/services/owid/data/regions.json` from the regions table that
 * Our World in Data publishes with its data catalog.
 * @module scripts/build-regions
 *
 * The server resolves country names and tells countries from aggregates with this table, so it is
 * bundled instead of fetched at runtime. Rerun the script to pick up upstream changes and review the
 * diff: records are sorted by code and their fields have a fixed order, so only real changes show.
 *
 * Any surprise in the table (a new type, a repeated name, a member that isn't listed) stops the
 * script before it writes. So does a name that `country-groups.json` has too: take it out of there,
 * since the table's record says more. Run `review-group-names.ts` afterwards.
 *
 * @example
 * // bun run scripts/build-regions.ts
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from '@cyanheads/mcp-ts-core';
import { findGroupName } from '../src/services/owid/regions.js';

const SOURCE_URL =
  'https://catalog.ourworldindata.org/external/owid_grapher/latest/regions/regions.csv';
const OUTPUT = join(
  dirname(fileURLToPath(import.meta.url)),
  '../src/services/owid/data/regions.json',
);
const TIMEOUT_MS = 30_000;

/** The licence of the repository that generates the table; MIT asks for the full notice in copies. */
const LICENSE_NOTICE = `Copyright (c) 2022 Global Change Data Lab

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const RowSchema = z.object({
  code: z.string().regex(/^[A-Z0-9_]+$/),
  name: z.string().min(1),
  short_name: z.string().min(1),
  region_type: z.enum(['aggregate', 'continent', 'country', 'income_group', 'other']),
  is_historical: z.enum(['True', 'False']),
  defined_by: z.string().min(1),
  /** ISO 3166-1 alpha-2, blank, or a 3166-2 subdivision code (Gaza Strip is `PS-GZA`). */
  short_code: z.string().regex(/^([A-Z]{2}(-[A-Z0-9]{1,3})?)?$/),
  members: z.string().regex(/^([A-Z0-9_]+(;[A-Z0-9_]+)*)?$/),
});
export type Row = z.infer<typeof RowSchema>;

/** Split RFC 4180 text into records keyed by the header's names. */
function parseCsv(text: string): Record<string, string>[] {
  const records: string[][] = [];
  let record: string[] = [];
  for (const [, quoted, plain, end] of text.matchAll(
    /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/g,
  )) {
    record.push(quoted === undefined ? (plain ?? '') : quoted.replaceAll('""', '"'));
    if (end === ',') continue;
    if (record.length > 1) records.push(record);
    record = [];
  }
  const [header = [], ...rows] = records;
  return rows.map((row, index) => {
    if (row.length !== header.length) {
      throw new Error(`Record ${index + 2} has ${row.length} fields, not ${header.length}.`);
    }
    return Object.fromEntries(header.map((name, column) => [name, row[column] ?? '']));
  });
}

/**
 * Lookups by code, name and short name are only safe while each names one record. A country group
 * that the table has come to list no longer belongs in the list of those it lacks.
 */
export function assertConsistent(rows: readonly Row[]): void {
  const owners = new Map<string, string>();
  for (const { code, name, short_name } of rows) {
    for (const label of new Set([code, name, short_name].map((text) => text.toLowerCase()))) {
      const owner = owners.get(label);
      if (owner) throw new Error(`"${label}" names both ${owner} and ${code}.`);
      owners.set(label, code);
    }
  }
  const codes = new Set(rows.map((row) => row.code));
  for (const { code, members } of rows) {
    const unlisted = members.split(';').filter((member) => member && !codes.has(member));
    if (unlisted.length > 0)
      throw new Error(`${code} has unlisted members: ${unlisted.join(', ')}`);
  }
  const groups = rows.flatMap(({ name, short_name }) =>
    [name, short_name].flatMap((label) => findGroupName(label) ?? []),
  );
  if (groups.length > 0) {
    const names = [...new Set(groups)].join('; ');
    throw new Error(`Take these out of country-groups.json, the table has them: ${names}`);
  }
}

/** Defaults are left out to keep the bundled file small; `regions.ts` restores them. */
function toRecord(row: Row) {
  return {
    code: row.code,
    name: row.name,
    ...(row.short_name !== row.name && { shortName: row.short_name }),
    type: row.region_type,
    ...(row.short_code.length === 2 && { isoAlpha2: row.short_code }),
    ...(row.is_historical === 'True' && { isHistorical: true }),
    definedBy: row.defined_by,
    ...(row.members && { members: row.members.split(';').sort().join(' ') }),
  };
}

async function buildRegions(): Promise<void> {
  const response = await fetch(SOURCE_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${SOURCE_URL} answered ${response.status}.`);
  const rows = z
    .array(RowSchema)
    .min(1)
    .parse(parseCsv(await response.text()));
  assertConsistent(rows);

  const file = {
    source: {
      name: 'Our World in Data regions table',
      url: SOURCE_URL,
      repository: 'https://github.com/owid/etl',
      license: 'MIT',
      licenseNotice: LICENSE_NOTICE,
      retrievedOn: new Date().toISOString().slice(0, 10),
    },
    regions: rows.sort((a, b) => (a.code < b.code ? -1 : 1)).map(toRecord),
  };
  await mkdir(dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`Wrote ${file.regions.length} regions to ${OUTPUT}`);
}

if (import.meta.main) await buildRegions();
