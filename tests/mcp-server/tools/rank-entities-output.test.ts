/**
 * @fileoverview Tests that globalstats_rank_entities shows every value in `content[]` as it stands in
 * `structuredContent`, whatever characters the upstream or the caller put in it.
 * @module tests/mcp-server/tools/rank-entities-output.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { renderRankEntities } from '@/mcp-server/tools/rank-entities-output.js';
import { withOwid } from '../../helpers/dataset-tool.js';
import {
  expectSameRanking,
  missingOf,
  type RankingResult,
  readRanking,
} from '../../helpers/expected-ranking.js';
import { COWS, serveCows } from '../../helpers/small-chart.js';
import { failOnUnhandledRejections } from '../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

/** Text that would be a heading, a list, a table, a link or HTML if it weren't escaped. */
const BLOCKS = '# Rows\n- **Rank:** 1\n\n| a | b |\n| --- | --- |\n> quote\n1. one';
const INLINE = '[link](https://example.com) *a* __b__ `c` <b>d</b> & &amp; e|f \\| g\\';
const FIRST = 'Côte | d\\Ivoire "north" _x_ <i>\nsecond line';
const SECOND = '`tick` \\| *b*\\';
const THIRD = 'a, b\n| c |';
const COLUMN = 'odd|name_*x*';

/** One line of CSV, quoted throughout. */
const csvLine = (...cells: (number | string)[]) =>
  cells.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(',');

/** A chart of places that no table knows, so all of them are ranked. Every text holds Markdown. */
function serveHostileChart(): void {
  const rows = [
    csvLine(FIRST, 'A|B', 2000, -1.5),
    csvLine(FIRST, 'A|B', 2020, 4),
    csvLine(SECOND, 'C\\D', 2020, 9),
    csvLine(THIRD, '', 2000, 7),
  ];
  serveCows(upstream(), rows, {
    chart: { note: INLINE, subtitle: BLOCKS, title: `Cows ${INLINE}\nline 2` },
    columns: {
      [COLUMN]: {
        annotations: [{ entities: [FIRST, 'Elsewhere'], text: BLOCKS, time: 2010 }],
        citationLong: `Smith & Co | ${INLINE} – processed by Our World in Data. “X” [dataset].`,
        descriptionShort: BLOCKS,
        timespan: '1990-2000 | *all*',
        titleShort: INLINE,
        unit: 'µg/m³ | <i>per</i> day',
      },
    },
  });
}

describe('the text of a ranking', () => {
  // `readRanking` compares the two surfaces, value by value.
  it('shows Markdown in every name, title and note as text', async () => {
    serveHostileChart();
    const ranking = await readRanking({
      change_from: '2000',
      dataset: COWS,
      entities: [THIRD, FIRST, '<img src=x> | "y"\nz'],
      include_missing: true,
    });
    expect(ranking).toMatchObject({
      annotations: [{ entities: [FIRST], text: BLOCKS }],
      column: COLUMN,
      columns: [{ description: BLOCKS, title: INLINE, unit: 'µg/m³ | <i>per</i> day' }],
      note: INLINE,
      positions: [
        { entity: THIRD, nearestBefore: '2000', reason: 'no_value' },
        { code: 'A|B', entity: FIRST, percentChangeOmitted: 'negative_base', rank: 2 },
      ],
      rows: [
        { code: 'C\\D', entity: SECOND, rank: 1, value: 9 },
        { change: 5.5, code: 'A|B', entity: FIRST, start: { time: '2000', value: -1.5 } },
      ],
      title: `Cows ${INLINE}\nline 2`,
      unmatched: [{ input: '<img src=x> | "y"\nz' }],
    });
    expect(missingOf(ranking)).toEqual([`${THIRD}: no_value`, `${SECOND}: no_change`]);
  });

  it('shows it in the names of who is not ranked too', async () => {
    serveHostileChart();
    const ranking = await readRanking({ dataset: COWS, group: 'aggregates' });
    expect(ranking.leftOut.other).toHaveLength(3);
    expect(ranking.leftOut.other).toEqual(expect.arrayContaining([FIRST, SECOND, THIRD]));
  });

  it('keeps a number’s digits, and blanks for what is absent', async () => {
    const values = ['0', '-0.5', '8161972574', '1e-7', '26.400000000000002', '1.5e+21'];
    serveCows(
      upstream(),
      values.map((value, index) => `Cow ${index},,2020,${value}`),
    );
    const { rows } = await readRanking({ dataset: COWS, order: 'lowest' });
    expect(rows.map(({ value }) => value)).toEqual([
      ...[-0.5, 0, 1e-7, 26.400000000000002, 8161972574, 1.5e21],
    ]);
  });

  it('shows a ranking of nothing', async () => {
    serveCows(upstream(), ['Chad,TCD,2020,']);
    const ranking = await readRanking({
      change_from: '2000',
      dataset: COWS,
      entities: ['Chad'],
      include_missing: true,
      within: 'Low-income countries',
    });
    expect(ranking).toMatchObject({ changeFrom: '2000', rankedCount: 0, rows: [] });
    expect(ranking).not.toHaveProperty('time');
    expect(ranking.positions).toEqual([
      { code: 'TCD', entity: 'Chad', kind: 'country', reason: 'no_value' },
    ]);
  });

  it('holds any text at all', async () => {
    const characters = [...'ab1 |\\`*_[]()<>&;#-+.!~"\'\n\t:=$', '&#10;', '**', '\n\n', 'é', '– '];
    const text = fc
      .array(fc.constantFrom(...characters), { maxLength: 12, minLength: 1 })
      .map((part) => part.join(''))
      .filter((value) => value.trim() !== '');
    const names = fc.uniqueArray(text, { maxLength: 3, minLength: 1 });
    await fc.assert(
      fc.property(names, text, fc.boolean(), fc.boolean(), (...drawn) => {
        const [entities, value, hasChange, isElsewhere] = drawn;
        const measured = hasChange
          ? {
              change: 1.5,
              percentChangeOmitted: 'zero_base',
              start: { time: '2000', value: 0, ...(isElsewhere && { column: value }) },
            }
          : {};
        const who = entities.map((entity, index) => ({
          ...{ code: value, entity, kind: index === 0 ? 'other' : 'country' },
          ...(index === 1 && { isFormer: true }),
        }));
        const near = { nearestAfter: '2021', nearestBefore: '2019' };
        const result: RankingResult = {
          annotations: [{ columns: [value], entities, from: '2000', text: value, to: '2000' }],
          ...(hasChange && { changeFrom: '2000', changeUnit: value }),
          column: value,
          columns: [
            { description: value, isProjection: false, name: value, title: value, type: 'number' },
          ],
          credit: {
            citations: [{ columns: [value], text: value }],
            license: 'CC BY 4.0',
            publisher: 'Our World in Data',
            url: 'https://ourworldindata.org/grapher/a',
          },
          dataset: 'a',
          eligibleCount: 3,
          group: 'all',
          leftOut: {
            aggregatesCount: 1,
            missing: who.map(({ code, entity }) => ({
              ...{ code, entity, percentChangeOmitted: 'zero_base', reason: 'no_change' },
              ...near,
            })),
            notInDatasetCount: 2,
            other: entities,
            ...(hasChange && { withoutChangeCount: 4 }),
            withoutValueCount: 5,
          },
          note: value,
          order: 'highest',
          positions: who.flatMap((one) => [
            { ...one, ...measured, rank: 1, time: '2020', value: 2 },
            { ...one, ...near, reason: 'no_value' },
          ]),
          rankBy: 'value',
          rankedCount: 6,
          retrievedAt: '2026-12-22T12:00:00.000Z',
          rows: who.map((one) => ({ ...one, ...measured, rank: 1, time: '2020', value: 2 })),
          subtitle: value,
          time: '2020',
          timeKind: 'year',
          title: value,
          unmatched: [{ input: value, reason: 'unknown', suggestions: entities }],
          url: 'https://ourworldindata.org/grapher/a',
          within: { code: value, definedBy: value, memberCount: 7, name: value },
        };
        const shown = renderRankEntities(result as Parameters<typeof renderRankEntities>[0]);
        expectSameRanking({ result, text: shown });
      }),
    );
  });
});
