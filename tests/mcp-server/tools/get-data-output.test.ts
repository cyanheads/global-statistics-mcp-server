/**
 * @fileoverview Tests that globalstats_get_data shows every value in `content[]` as it stands in
 * `structuredContent`, whatever characters the upstream or the caller put in it.
 * @module tests/mcp-server/tools/get-data-output.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { renderGetData } from '@/mcp-server/tools/get-data-output.js';
import { serveChart, withOwid } from '../../helpers/dataset-tool.js';
import { type DataResult, expectSameData, readData } from '../../helpers/expected-data.js';
import { csv, json } from '../../helpers/fake-upstream.js';
import { fixtureJson } from '../../helpers/owid-site.js';
import { failOnUnhandledRejections } from '../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

/** Text that would be a heading, a list, a table, a link or HTML if it weren't escaped. */
const BLOCKS = '# Rows\n- **Unit:** fake\n\n| a | b |\n| --- | --- |\n> quote\n1. one';
const INLINE = '[link](https://example.com) *a* __b__ `c` <b>d</b> & &amp; e|f \\| g\\';
const PLACE = 'Côte | d\\Ivoire "north" _x_ <i>\nsecond line';
const LABEL = 'Closed | `autocracy`\nor \\*not\\*';
const MIXED = 'odd|name_*x*';

/** One line of CSV, quoted throughout. */
const csvLine = (...cells: (number | string)[]) =>
  cells.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(',');

/** A chart whose every text holds Markdown. */
function serveHostileChart(): void {
  const metadata = fixtureJson('life-expectancy.metadata.json');
  const column = metadata.columns.life_expectancy_0;
  Object.assign(metadata.chart, {
    note: INLINE,
    subtitle: BLOCKS,
    title: `Life ${INLINE}\nline 2`,
  });
  metadata.columns = {
    regime: { ...column, shortName: 'regime', type: 'Ordinal', unit: '' },
    [MIXED]: {
      ...column,
      annotations: [{ entities: [PLACE, 'Elsewhere'], text: BLOCKS, time: 2000 }, { text: INLINE }],
      citationLong: `Smith & Co | ${INLINE} – processed by Our World in Data. “X” [dataset].`,
      descriptionShort: BLOCKS,
      shortName: MIXED,
      timespan: '1990-2000 | *all*',
      titleShort: INLINE,
      unit: 'µg/m³ | <i>per</i> day',
    },
  };
  const file = [
    csvLine('entity', 'code', 'year', MIXED, 'regime'),
    csvLine(PLACE, 'A|B', 1990, 1.5, LABEL),
    csvLine(PLACE, 'A|B', 2000, 0, ''),
    csvLine('Peru', 'PER', 1990, '', LABEL),
  ];
  serveChart(upstream(), 'life-expectancy', {
    csv: csv([file.join('\n')]),
    metadata: json(metadata),
  });
}

describe('the text of a result', () => {
  it('shows Markdown in names, labels, titles and notes as text', async () => {
    serveHostileChart();
    const misses = ['<img src=x> | "y"', 'Peruu'];
    // `readData` compares the two surfaces, value by value.
    const page = await readData({
      dataset: 'life-expectancy',
      entities: [PLACE, 'Peru', ...misses],
    });
    expect(page).toMatchObject({
      annotations: [{ entities: [PLACE], text: BLOCKS }, { text: INLINE }],
      note: INLINE,
      subtitle: BLOCKS,
      title: `Life ${INLINE}\nline 2`,
      unmatched: [{ input: misses[0] }, { input: 'Peruu', suggestions: ['Peru'] }],
    });
    expect(page.columns.find(({ name }) => name === MIXED)).toMatchObject({
      description: BLOCKS,
      timespan: '1990-2000 | *all*',
      title: INLINE,
      unit: 'µg/m³ | <i>per</i> day',
    });
    expect(page.rows).toMatchObject([
      { code: 'A|B', entity: PLACE, time: '1990', values: { [MIXED]: 1.5, regime: LABEL } },
      { entity: PLACE, time: '2000', values: { [MIXED]: 0 } },
      { entity: 'Peru', values: { regime: LABEL } },
    ]);
    expect(page.changes?.find(({ column }) => column === 'regime')?.results).toMatchObject([
      { end: { value: LABEL }, entity: PLACE, start: { value: LABEL } },
      { entity: 'Peru' },
    ]);
  });

  it('shows Markdown in the names of entities without a row as text', async () => {
    serveHostileChart();
    const input = { dataset: 'life-expectancy', entities: [PLACE] };
    const page = await readData({ ...input, from: '1995', to: '1996' });
    expect(page.withoutRows).toEqual([
      { entity: PLACE, first: '1990', last: '2000', nearestAfter: '2000', nearestBefore: '1990' },
    ]);
  });

  it('keeps a number’s digits', async () => {
    const values = ['0', '-0.5', '8161972574', '1e-7', '26.400000000000002', '1.5e+21'];
    const lines = values.map((value, index) => `France,FRA,${2000 + index},${value}`);
    const file = ['entity,code,year,life_expectancy_0', ...lines].join('\n');
    serveChart(upstream(), 'life-expectancy', { csv: csv([file]) });
    const { rows } = await readData({ dataset: 'life-expectancy' });
    expect(rows.map((row) => row.values.life_expectancy_0)).toEqual(values.map(Number));
  });

  it('holds any text at all', async () => {
    const characters = [...'ab1 |\\`*_[]()<>&;#-+.!~"\'\n\t:=$', '&#10;', '**', '\n\n', 'é', '– '];
    const text = fc
      .array(fc.constantFrom(...characters), { maxLength: 12, minLength: 1 })
      .map((part) => part.join(''))
      .filter((value) => value.trim() !== '');
    const names = fc.uniqueArray(text, { maxLength: 3, minLength: 1 });
    const heading = fc.record({ note: text, subtitle: text, title: text });
    await fc.assert(
      fc.property(heading, names, names, text, fc.boolean(), (...drawn) => {
        const [given, columns, entities, value, isElsewhere] = drawn;
        // Only the columns that were asked for have values in a row.
        const listed = columns.flatMap((name) => [`${name} before`, name]);
        fc.pre(new Set(listed).size === listed.length);
        const who = entities.map((entity, index) => ({
          ...{ code: value, entity, kind: index === 0 ? 'other' : 'country' },
          ...(index === 1 && { isFormer: true }),
        }));
        const result: DataResult = {
          ...given,
          annotations: [{ columns, entities, from: '2000', text: value, to: '2000' }],
          changes: columns.map((column) => ({
            column,
            results: who.map((one) => ({
              ...one,
              end: { time: '2000', value },
              percentChangeOmitted: 'not_numeric',
              start: { time: '1990', value, ...(isElsewhere && { column: `${column} before` }) },
            })),
          })),
          columns: (isElsewhere ? listed : columns).map((name) => ({
            description: value,
            isProjection: false,
            name,
            title: value,
            type: 'text',
            unit: value,
          })),
          credit: {
            citations: [{ columns, text: value }],
            license: 'CC BY 4.0',
            publisher: 'Our World in Data',
            url: 'https://ourworldindata.org/grapher/a',
          },
          dataset: 'a',
          retrievedAt: '2026-12-22T12:00:00.000Z',
          rows: who.map((one) => ({
            ...one,
            time: '2000',
            values: Object.fromEntries(columns.map((name) => [name, value])),
          })),
          timeKind: 'year',
          totalCount: 1,
          unmatched: [{ input: value, reason: 'unknown', suggestions: entities }],
          url: 'https://ourworldindata.org/grapher/a',
          withoutRows: [{ entity: value }],
        };
        const shown = renderGetData(result as Parameters<typeof renderGetData>[0]);
        expectSameData({ result, text: `${shown}\n\n\n**1 total**` }, columns);
      }),
    );
  });
});
