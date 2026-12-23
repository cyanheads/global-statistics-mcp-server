/**
 * @fileoverview Serves a made-up chart with a handful of rows, for tests whose expected values are
 * read off the CSV by eye.
 * @module tests/helpers/small-chart
 */

import { serveChart } from './dataset-tool.js';
import { csv, type FakeUpstream, json } from './fake-upstream.js';

/** The `dataset` value of the chart. */
export const COWS = 'cows';

/** The columns of {@link serveHerds}: cows counted so far, and the projection that goes on from it. */
export const COUNTED = 'cows_counted';
export const EXPECTED = 'cows_expected__projected';

/** What a test can say about a column. Anything else is as a chart of cows would have it. */
export interface SmallColumn {
  readonly annotations?: readonly object[];
  readonly citationLong?: string;
  readonly descriptionShort?: string;
  readonly shortUnit?: string;
  readonly timespan?: string;
  readonly titleShort?: string;
  readonly type?: string;
  readonly unit?: string;
}

/**
 * Puts the chart in place.
 *
 * @param rows - Lines of CSV: entity, code, time, then one cell for each column. Order doesn't matter.
 * @param options.columns - By their name in the CSV. One called `cows` when left out.
 * @param options.kind - The header of the time column.
 */
export function serveCows(
  upstream: FakeUpstream,
  rows: readonly string[],
  {
    chart = {},
    columns = { cows: {} },
    kind = 'year',
  }: {
    readonly chart?: object;
    readonly columns?: Readonly<Record<string, SmallColumn>>;
    readonly kind?: string;
  } = {},
): void {
  const names = Object.keys(columns);
  const metadata = {
    activeFilters: {},
    chart: { title: 'Cows', ...chart },
    // A column that says when another's values are from has no entry of its own.
    columns: Object.fromEntries(
      names
        .filter((name) => !name.includes('__original_'))
        .map((name, index) => [
          name.replace(/__projected$|__in_\d+$/, ''),
          {
            citationLong: `Farm census ${index + 1} (2025) – processed by Our World in Data. “X” [dataset].`,
            descriptionShort: `Counted as ${name}.`,
            lastUpdated: '2026-01-05',
            owidVariableId: 101 + index,
            timespan: '1950-2025',
            titleShort: `Title of ${name}`,
            type: 'Numeric',
            unit: 'cows',
            ...columns[name],
          },
        ]),
    ),
  };
  const file = [['entity', 'code', kind, ...names].join(','), ...rows].join('\n');
  serveChart(upstream, COWS, { csv: csv([file]), metadata: json(metadata) });
}

/**
 * Puts a chart in place whose projection continues its observed column: they share a title and a unit.
 *
 * @param rows - Lines of CSV: entity, code, time, cows counted, cows expected.
 * @param columns - What either column has besides.
 */
export function serveHerds(
  upstream: FakeUpstream,
  rows: readonly string[],
  columns: Readonly<Record<string, SmallColumn>> = {},
  kind = 'year',
): void {
  const pair = [COUNTED, EXPECTED].map((name) => [name, { titleShort: 'Cows', ...columns[name] }]);
  serveCows(upstream, rows, { columns: Object.fromEntries(pair), kind });
}
