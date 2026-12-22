/**
 * @fileoverview Reads the excerpts of real Our World in Data responses under `tests/fixtures/owid`.
 * @module tests/helpers/owid-fixtures
 */

import { readFileSync } from 'node:fs';
import type { ChartColumnMetadata } from '@/services/owid/chart-columns.js';

/** Charts with both a `.csv` and a `.metadata.json` excerpt. */
export type ChartFixture =
  | 'daily-covid-cases-deaths-7-day-ra'
  | 'life-expectancy-vs-gdp-per-capita'
  | 'maternal-mortality'
  | 'population-with-un-projections'
  | 'poverty'
  | 'q2-gdp-growth-vs-confirmed-deaths-due-to-covid-19-per-million-people';

/** A fixture's bytes, by file name. */
export function readFixture(file: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(readFileSync(new URL(`../fixtures/owid/${file}`, import.meta.url)));
}

/** A chart's column entries by key, in the file's order. */
export function chartColumns(chart: ChartFixture): Map<string, ChartColumnMetadata> {
  const { columns } = JSON.parse(
    new TextDecoder().decode(readFixture(`${chart}.metadata.json`)),
  ) as { columns: Record<string, ChartColumnMetadata> };
  return new Map(Object.entries(columns));
}
