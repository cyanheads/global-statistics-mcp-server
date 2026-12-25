/**
 * @fileoverview Tests for the notice builders of globalstats_get_data: plain text in
 * `structuredContent.notice`, inline code spans for copy-back identifiers in `content[]`, and
 * exact CommonMark round-trip back to the plain text.
 * @module tests/mcp-server/tools/data-notices.test
 */

import { describe, expect, it } from 'vitest';
import {
  describeBreaks,
  describeEmptyColumns,
  describeLeftOutValues,
  describeNoRows,
  describePeriodComparison,
  describePinned,
  describeStaging,
  describeUnmeasured,
} from '@/mcp-server/tools/data-notices.js';
import type { ColumnChanges } from '@/services/owid/change.js';
import { buildTable, numberColumn } from '../../helpers/build-table.js';
import { renderNotice } from '../../helpers/render-notice.js';

describe('data-notices code spans and round-trip', () => {
  it('describeStaging puts the staged table name in a code span', () => {
    const empty = renderNotice(describeStaging(undefined));
    expect(empty.plain).toBe('No row matched, so no table was staged.');

    const single = renderNotice(
      describeStaging({
        columns: [{ column: 'entity', name: 'entity' }],
        expiresAt: '2026-12-22T13:00:00.000Z',
        name: 'df_ab12c_de34f',
        rowCount: 1,
      }),
    );
    expect(single.plain).toBe(
      'The 1 row is in table df_ab12c_de34f. Call globalstats_dataframe_describe for its columns, then globalstats_dataframe_query.',
    );
    expect(single.shown).toContain('in table `df_ab12c_de34f`.');
    expect(single.shown).not.toContain('\\_');

    const many = renderNotice(
      describeStaging({
        columns: [{ column: 'entity', name: 'entity' }],
        expiresAt: '2026-12-22T13:00:00.000Z',
        name: 'df_ab12c__99',
        rowCount: 42,
      }),
    );
    expect(many.plain).toContain('All 42 rows are in table df_ab12c__99.');
    expect(many.shown).toContain('`df_ab12c__99`');
    expect(many.shown).not.toContain('\\_');
  });

  it('describeNoRows puts column names in code spans for only_labels', () => {
    const { plain, shown } = renderNotice(
      describeNoRows({
        columns: [
          'population_projection__projected',
          'value__metric_popshare__location_type_urban_total__data_type_estimates',
        ],
        kind: 'only_labels',
      }),
    );
    expect(plain).toBe(
      'The chosen columns only label the rows, and a row needs a value. Add one of these to columns: population_projection__projected, value__metric_popshare__location_type_urban_total__data_type_estimates.',
    );
    expect(shown).toContain(
      '`population_projection__projected`, `value__metric_popshare__location_type_urban_total__data_type_estimates`.',
    );
    expect(shown).not.toContain('\\_');

    expect(renderNotice(describeNoRows({ isElsewhere: true, kind: 'named_entities' })).plain).toBe(
      'None of the named entities has a value in this period. withoutRows gives the times that have one.',
    );
    expect(renderNotice(describeNoRows({ isElsewhere: false, kind: 'named_entities' })).plain).toBe(
      'None of the named entities has a value in the chosen columns at any time.',
    );
    expect(renderNotice(describeNoRows({ kind: 'period', times: undefined })).plain).toBe(
      'The chosen columns have no values at any time.',
    );
    expect(
      renderNotice(
        describeNoRows({
          kind: 'period',
          times: { first: '1950', last: '2020', nearestAfter: '2010', nearestBefore: '2000' },
        }),
      ).plain,
    ).toBe(
      'No entity has a value in this period. Values run from 1950 to 2020. The nearest times with values are 2000 and 2010.',
    );
  });

  it('describePinned puts pinned and hidden original-time column names in code spans', () => {
    expect(describePinned([], [])).toBeUndefined();
    const col = 'gdp_growth_from_previous_year__2020_q2__in_2020';
    const orig = `${col}__original_year`;

    const hidden = renderNotice(describePinned([{ name: col, originalTime: orig }], [col]));
    expect(hidden.plain).toBe(
      `Values in ${col} can be from another time than their row and repeat across rows, so no change is given for them. To see the time each is from, add to columns: ${orig}.`,
    );
    expect(hidden.shown).toContain(`Values in \`${col}\` can be`);
    expect(hidden.shown).toContain(`add to columns: \`${orig}\`.`);
    expect(hidden.shown).not.toContain('\\_');

    const shownOrig = renderNotice(
      describePinned([{ name: col, originalTime: orig }], [col, orig]),
    );
    expect(shownOrig.plain).toBe(
      `Values in ${col} can be from another time than their row and repeat across rows, so no change is given for them.`,
    );
    expect(shownOrig.shown).toContain(`Values in \`${col}\` can be`);
    expect(shownOrig.shown).not.toContain('\\_');
  });

  it('describeUnmeasured puts projection column names in code spans', () => {
    expect(describeUnmeasured([])).toBeUndefined();
    const { plain, shown } = renderNotice(
      describeUnmeasured([
        'population_projection__projected',
        'value__metric_popshare__location_type_urban_total__data_type_projections__projected',
      ]),
    );
    expect(plain).toBe(
      'No change is given for projections unless they are named in columns: population_projection__projected, value__metric_popshare__location_type_urban_total__data_type_projections__projected.',
    );
    expect(shown).toContain(
      'columns: `population_projection__projected`, `value__metric_popshare__location_type_urban_total__data_type_projections__projected`.',
    );
    expect(shown).not.toContain('\\_');
  });

  it('describeEmptyColumns puts up to three empty column names in code spans and counts more', () => {
    expect(describeEmptyColumns([], 2)).toBeUndefined();

    const one = renderNotice(describeEmptyColumns(['headcount_ratio__consumption__9'], 4));
    expect(one.plain).toBe(
      'This column has no value for any of the named entities and was left out: headcount_ratio__consumption__9.',
    );
    expect(one.shown).toContain('left out: `headcount_ratio__consumption__9`.');
    expect(one.shown).not.toContain('\\_');

    const two = renderNotice(describeEmptyColumns(['col__a', 'col__b'], 3));
    expect(two.plain).toBe(
      'These columns have no value for any of the named entities and were left out: col__a, col__b.',
    );
    expect(two.shown).toContain('left out: `col__a`, `col__b`.');
    expect(two.shown).not.toContain('\\_');

    const many = renderNotice(describeEmptyColumns(['a', 'b', 'c', 'd'], 5));
    expect(many.plain).toBe(
      '4 of the 5 columns have no value for any of the named entities and were left out. globalstats_describe_dataset lists them.',
    );
    expect(many.shown).not.toContain('`');
  });

  it('describeLeftOutValues puts left-out column names in code spans for one row, many rows, and overflow', () => {
    expect(describeLeftOutValues([], 1)).toBeUndefined();

    const oneRow = renderNotice(
      describeLeftOutValues(
        [{ last: '2020', name: 'value__metric_popshare__estimates', rowCount: 1 }],
        1,
      ),
    );
    expect(oneRow.plain).toBe(
      'The row shows one time, so earlier values are left out: value__metric_popshare__estimates (up to 2020). Name it alone in columns to read its own latest values.',
    );
    expect(oneRow.shown).toContain('`value__metric_popshare__estimates` (up to 2020).');
    expect(oneRow.shown).not.toContain('\\_');

    const overflow = renderNotice(
      describeLeftOutValues(
        [
          { last: '2020', name: 'col__1', rowCount: 3 },
          { last: '2019', name: 'col__2', rowCount: 2 },
          { last: '2018', name: 'col__3', rowCount: 1 },
          { last: '2017', name: 'col__4', rowCount: 1 },
        ],
        5,
      ),
    );
    expect(overflow.plain).toBe(
      'Each row shows one time, so earlier values are left out: col__1 in 3 of these rows (up to 2020), col__2 in 2 of these rows (up to 2019), col__3 in 1 of these rows (up to 2018) and 1 more column. Name one of these columns alone in columns to read its own latest values.',
    );
    expect(overflow.shown).toContain(
      '`col__1` in 3 of these rows (up to 2020), `col__2` in 2 of these rows (up to 2019), `col__3` in 1 of these rows (up to 2018) and 1 more column.',
    );
    expect(overflow.shown).not.toContain('\\_');
  });

  it('describeBreaks puts up to three entity names in code spans and counts more', () => {
    expect(describeBreaks([])).toBeUndefined();

    const one = renderNotice(describeBreaks(['Region__A [note]*', 'Region__A [note]*']));
    expect(one.plain).toBe(
      'The change for Region__A [note]* crosses a break in method, so part of it can come from the new method and not from real change. annotations says when each break was.',
    );
    expect(one.shown).toContain('The change for `Region__A [note]*` crosses');
    expect(one.shown).not.toContain('\\_');

    const three = renderNotice(describeBreaks(['Chad', 'Mali', 'Peru']));
    expect(three.plain).toContain('The changes for Chad, Mali and Peru cross');
    expect(three.shown).toContain('The changes for `Chad`, `Mali` and `Peru` cross');

    const four = renderNotice(describeBreaks(['Chad', 'Fiji', 'Mali', 'Peru']));
    expect(four.plain).toContain('The changes for 4 of these entities cross');
    expect(four.shown).not.toContain('`');
  });

  it('describePeriodComparison puts entity and column identifiers in code spans across all reasons', () => {
    const table = buildTable(
      [numberColumn('col__a'), numberColumn('col__b')],
      [
        ['Entity__1', '1990', 1, 2],
        ['Entity__2', '2000', 3, 4],
      ],
    );
    const [colA, colB] = table.columns;
    const oneResult = (entity: number) => ({
      end: { time: '2000', value: 2 },
      entity,
      start: { time: '1990', value: 1 },
      times: { end: 1, start: 0 },
    });
    const oneCol: ColumnChanges[] = [{ column: colA!, results: [oneResult(0), oneResult(1)] }];
    const oneEntity: ColumnChanges[] = [
      { column: colA!, results: [oneResult(0)] },
      { column: colB!, results: [oneResult(0)] },
    ];
    const both: ColumnChanges[] = [
      { column: colA!, results: [oneResult(0), oneResult(1)] },
      { column: colB!, results: [oneResult(0), oneResult(1)] },
    ];

    expect(describePeriodComparison({ kind: 'same' }, oneCol)).toBeUndefined();

    const missing = renderNotice(
      describePeriodComparison(
        {
          kind: 'none',
          reason: {
            count: 2,
            kind: 'missing',
            series: { column: 'col__a', entity: 'Entity__1' },
          },
        },
        both,
      ),
    );
    expect(missing.plain).toContain(
      'Entity__1 has no value for col__a in the period. The same is true of 1 other pair of entity and column.',
    );
    expect(missing.shown).toContain('`Entity__1` has no value for `col__a` in the period.');
    expect(missing.shown).not.toContain('\\_');

    const apartByEntity = renderNotice(
      describePeriodComparison(
        {
          kind: 'none',
          reason: {
            earlier: { column: 'col__a', end: '1990', entity: 'Entity__1' },
            kind: 'apart',
            later: { column: 'col__a', entity: 'Entity__2', start: '2000' },
          },
        },
        oneCol,
      ),
    );
    expect(apartByEntity.plain).toContain(
      'Entity__1 ends at 1990, before Entity__2 starts at 2000.',
    );
    expect(apartByEntity.shown).toContain(
      '`Entity__1` ends at 1990, before `Entity__2` starts at 2000.',
    );
    expect(apartByEntity.shown).not.toContain('\\_');

    const apartByCol = renderNotice(
      describePeriodComparison(
        {
          kind: 'none',
          reason: {
            earlier: { column: 'col__a', end: '1990', entity: 'Entity__1' },
            kind: 'apart',
            later: { column: 'col__b', entity: 'Entity__1', start: '2000' },
          },
        },
        oneEntity,
      ),
    );
    expect(apartByCol.plain).toContain('col__a ends at 1990, before col__b starts at 2000.');
    expect(apartByCol.shown).toContain('`col__a` ends at 1990, before `col__b` starts at 2000.');
    expect(apartByCol.shown).not.toContain('\\_');

    const interleavedBoth = renderNotice(
      describePeriodComparison(
        {
          kind: 'none',
          reason: {
            kind: 'interleaved',
            other: { column: 'col__a', entity: 'Entity__1' },
            series: { column: 'col__b', entity: 'Entity__2' },
          },
        },
        both,
      ),
    );
    expect(interleavedBoth.plain).toContain(
      'col__b for Entity__2 and col__a for Entity__1 never have a value at the same time.',
    );
    expect(interleavedBoth.shown).toContain(
      '`col__b` for `Entity__2` and `col__a` for `Entity__1` never have a value at the same time.',
    );
    expect(interleavedBoth.shown).not.toContain('\\_');

    const interleavedOne = renderNotice(
      describePeriodComparison(
        {
          kind: 'none',
          reason: {
            kind: 'interleaved',
            series: { column: 'col__a', entity: 'Entity__1' },
          },
        },
        oneCol,
      ),
    );
    expect(interleavedOne.plain).toContain('Entity__1 has no value at the times the others share.');
    expect(interleavedOne.shown).toContain(
      '`Entity__1` has no value at the times the others share.',
    );
    expect(interleavedOne.shown).not.toContain('\\_');
  });
});
