/**
 * @fileoverview Reads values from one dataset, with what they mean and how they changed.
 * @module mcp-server/tools/definitions/get-data.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { toolSwitches } from '@/config/server-config.js';
import { getCanvasBridge } from '@/services/canvas/canvas-bridge.js';
import { CANVAS_RECOVERY } from '@/services/canvas/canvas-errors.js';
import { crossesBreak, type EntitySpan, scopeAnnotations } from '@/services/owid/annotations.js';
import {
  annotationsOn,
  type ColumnChanges,
  changesToCompare,
  columnsStartedIn,
  comparePeriods,
  type EntityChange,
  measureChanges,
  originalTimeColumn,
  startColumns,
} from '@/services/owid/change.js';
import { creditFor } from '@/services/owid/credit.js';
import type { DataTable, TableColumn, TableEntity } from '@/services/owid/data-table.js';
import {
  DATASET_RECOVERY,
  invalidTime,
  noEntitiesMatched,
  unknownColumn,
} from '@/services/owid/dataset-errors.js';
import { getDatasetService, type LoadedDataset } from '@/services/owid/dataset-service.js';
import { type EntityMiss, resolveEntities } from '@/services/owid/entity-resolver.js';
import { openCall } from '@/services/owid/owid-client.js';
import {
  countBegun,
  exampleTime,
  indexesInWindow,
  type Period,
  readTimeRange,
} from '@/services/owid/periods.js';
import {
  firstRowWithValue,
  hasValue,
  hasValueInAny,
  lastRowWithValue,
  pageRows,
  type RowSelection,
  rowsInRange,
  type TimeRange,
  timeLabel,
  type ValueTimes,
  valuesLeftOut,
  valueTimes,
} from '@/services/owid/row-selection.js';
import { omitBlankItems } from '../blank-as-unset.js';
import { countInput, placeListInput } from '../count-input.js';
import {
  describeBreaks,
  describeEmptyColumns,
  describeFutureRows,
  describeLatestProjections,
  describeLeftOutValues,
  describeNoRows,
  describePaging,
  describePeriodComparison,
  describePinned,
  describeProjectionsAhead,
  describeSeasons,
  describeStaging,
  describeUnmeasured,
  type NoRows,
  type PinnedColumn,
} from '../data-notices.js';
import { datasetInput, describeData } from '../dataset-fields.js';
import { describeChanges, describeRow, getDataOutput, renderGetData } from '../get-data-output.js';
import { noticeTrailer, renderChartNotice, setNotice } from '../notice.js';
import { columnText } from '../text-input.js';
import { timeInput } from '../time-input.js';

const TOOL = 'globalstats_get_data';

const { canvas, clampLimits } = toolSwitches();

const limitInput = countInput(
  { cap: 5000, default: 100, description: 'Rows to return.', field: 'limit', tool: TOOL },
  clampLimits,
);

const entitiesInput = placeListInput(
  {
    cap: 100,
    description:
      'Entities to read. Naming them adds changes, on the first page and without latest_only. Omit for all of them.',
    field: 'entities',
    itemDescription: 'A country, region or other entity: its English name, ISO code or OWID_ code.',
    scopeNote: canvas
      ? 'changes, sharedPeriod, and any staged table cover only the entities served.'
      : 'changes and sharedPeriod cover only the entities served.',
    tool: TOOL,
  },
  clampLimits,
);

const stageInput = {
  stage: z
    .boolean()
    .default(false)
    .describe(
      'Also load every row that matches, not just this page, into a table for SQL with globalstats_dataframe_query.',
    ),
};

export const getDataTool = tool(TOOL, {
  title: 'Get data',
  description:
    "Read values from one dataset, one row per entity and time, with each column's definition, unit and source. Name entities to also get each one's first and last value in the period and the change between them. Choose the period with from and to. A time with no value is reported, never replaced by a nearby one. For the change in every country at once, use globalstats_rank_entities with change_from.",
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    dataset: datasetInput,
    entities: entitiesInput.schema,
    from: timeInput(
      'First time to include, such as 1990, 2019-01, 2014-Q2, 2009-W40 or 2020-01-09. Years before 1 CE are negative. A time finer than the data, such as 2019-01 for yearly data, is refused. Omit to start at the first one. Set it to measure change from an observed value to a projection.',
    ),
    to: timeInput(
      'Last time to include, written like from. A year covers all of it, so 2020 ends on 2020-12-31 in daily data. Omit to end at the last one.',
    ),
    latest_only: z
      .boolean()
      .default(false)
      .describe(
        'Return one row per entity: its last one with an observed value in the period, or its last projection when nothing was observed then. A column that ends sooner is blank in that row, and notice names it. The times can differ between entities, and no changes are given.',
      ),
    columns: omitBlankItems(
      z
        .array(
          columnText.describe(
            'A column name, as columns in a result of this tool or of globalstats_describe_dataset gives it.',
          ),
        )
        .max(100, 'Expected at most 100 columns')
        .optional(),
    ).describe(
      'Columns to read. Omit for all of them except labels, such as the world region of each entity, and columns with no value for any named entity. Name a projection to get its change too. With from set, that change starts at the first value in the period, which can be an observed one from the column with the same title and unit.',
    ),
    limit: limitInput.schema,
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        'Rows to skip. If retrievedAt differs from the page before, the data was reloaded in between: start again at 0.',
      ),
    // Absent where SQL is off, and so refused like any unknown argument. It then reads as undefined.
    ...((canvas ? stageInput : {}) as typeof stageInput),
  }),
  output: getDataOutput,
  enrichment: {
    totalCount: z.number().describe('Rows that match, on all pages.'),
    nextOffset: z
      .number()
      .optional()
      .describe('Value of offset for the next page. Absent on the last one.'),
    notice: z.string().optional().describe('What to know about this result, or what to try next.'),
  },
  enrichmentTrailer: {
    nextOffset: { label: 'Next offset' },
    notice: noticeTrailer,
  },
  errors: [
    {
      reason: 'invalid_dataset',
      code: JsonRpcErrorCode.ValidationError,
      when: 'dataset is not a chart slug, a chart URL or an indicator ID.',
      recovery: DATASET_RECOVERY.invalid_dataset,
      thrownBy: 'service',
    },
    {
      reason: 'dataset_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No chart has this slug, or no indicator has this ID.',
      recovery: DATASET_RECOVERY.dataset_not_found,
      thrownBy: 'service',
    },
    {
      reason: 'view_required',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The chart holds several datasets and a dimension is unset.',
      recovery: DATASET_RECOVERY.view_required,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_view',
      code: JsonRpcErrorCode.NotFound,
      when: 'The chart does not publish this dimension, choice or combination.',
      recovery: DATASET_RECOVERY.unknown_view,
      thrownBy: 'service',
    },
    {
      reason: 'not_redistributable',
      code: JsonRpcErrorCode.Forbidden,
      when: 'The producer does not let Our World in Data re-share the values.',
      recovery: DATASET_RECOVERY.not_redistributable,
      thrownBy: 'service',
    },
    {
      reason: 'dataset_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The download is larger than the server reads for one dataset.',
      recovery: DATASET_RECOVERY.dataset_too_large,
      thrownBy: 'service',
    },
    {
      reason: 'unknown_column',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A name in columns is not a column of the dataset.',
      recovery: DATASET_RECOVERY.unknown_column,
      thrownBy: 'service',
    },
    {
      reason: 'invalid_time',
      code: JsonRpcErrorCode.ValidationError,
      when: 'from or to is an impossible date or finer than the dataset, or from is after to.',
      recovery: DATASET_RECOVERY.invalid_time,
      thrownBy: 'service',
    },
    {
      reason: 'no_entities_matched',
      code: JsonRpcErrorCode.NotFound,
      when: 'None of the named entities is in the dataset.',
      recovery: DATASET_RECOVERY.no_entities_matched,
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Our World in Data is limiting requests.',
      recovery: DATASET_RECOVERY.rate_limited,
      retryable: true,
      thrownBy: 'service',
    },
    ...(canvas
      ? ([
          {
            reason: 'stage_budget_exceeded',
            code: JsonRpcErrorCode.RateLimited,
            when: 'The rows do not fit beside the tables now in use.',
            recovery: CANVAS_RECOVERY.stage_budget_exceeded,
            retryable: true,
            thrownBy: 'service',
          },
          {
            reason: 'staging_failed',
            code: JsonRpcErrorCode.ServiceUnavailable,
            when: 'The table could not be created.',
            recovery: CANVAS_RECOVERY.staging_failed,
            retryable: true,
            thrownBy: 'service',
          },
        ] as const)
      : []),
  ],

  async handler(input, ctx) {
    const served = limitInput.clamp(input.limit, ctx);
    const servedEntities = entitiesInput.clamp(input.entities, ctx);
    const load = await getDatasetService().load(input.dataset, openCall(ctx));
    const { table } = load.dataset;
    const named = findNamedEntities(load.dataset, servedEntities.places);
    const chosen = chooseColumns(load.dataset, input.columns);
    const { columns, empty } =
      named && !input.columns?.length
        ? withoutEmpty(table, chosen, named.entities)
        : { columns: chosen, empty: [] };
    const selection: RowSelection = {
      // Labels are shown beside the values. They never decide which rows there are.
      columns: columns.filter(({ role }) => role !== 'label'),
      entities: named?.entities,
      latestOnly: input.latest_only,
      times: readTimes(table, input),
    };

    const { rows, total } = pageRows(table, selection, {
      limit: served.count,
      offset: input.offset,
    });
    const pageEnd = input.offset + rows.length;
    const nextOffset = rows.length > 0 && pageEnd < total ? pageEnd : undefined;
    const withoutRows = named ? findWithoutRows(table, selection, named.entities) : [];

    const pinned = findPinned(table, selection.columns);
    const measured =
      named && input.offset === 0 && !input.latest_only
        ? measureNamedChanges(table, selection, {
            entities: named.entities,
            namedColumns: input.columns ?? [],
            pinned: pinned.map(({ name }) => name),
            startsInObserved: input.from !== undefined,
          })
        : undefined;
    const changes = measured?.changes ?? [];
    const compared = changesToCompare(changes);
    const comparison = measured && comparePeriods(table, compared, selection.times);
    // The rows and the staged table keep to the columns asked for. A change can start in another.
    const startedIn = columnsStartedIn(changes);
    const described = table.columns.filter(
      (column) => columns.includes(column) || startedIn.has(column.name),
    );

    const { columns: columnNames, from, latest_only, to } = input;
    const staged =
      input.stage && total > 0
        ? await getCanvasBridge().stage(
            {
              columns,
              dataset: load.dataset,
              filters: {
                columns: columnNames,
                entities: servedEntities.places,
                from,
                latest_only,
                to,
              },
              selection,
            },
            ctx,
          )
        : undefined;

    ctx.enrich.total(total);
    if (nextOffset !== undefined) ctx.enrich({ nextOffset });
    setNotice(ctx, [
      served.notice,
      servedEntities.notice,
      ...load.notices.map(renderChartNotice),
      describePaging({
        canStage: canvas,
        nextOffset: staged ? undefined : nextOffset,
        offset: input.offset,
        total,
      }),
      input.stage ? describeStaging(staged) : undefined,
      total === 0 ? describeNoRows(explainNoRows(table, selection, withoutRows)) : undefined,
      describeEmptyColumns(empty, chosen.length),
      describePinned(
        pinned,
        columns.map(({ name }) => name),
      ),
      describeUnmeasured(measured?.leftOut ?? []),
      ...(input.latest_only
        ? [
            describeProjectedRows(selection, rows),
            describeLaterProjections(table, selection, rows),
            describeUnmarkedProjections(load.dataset, selection, rows),
            describeLeftOutValues(valuesLeftOut(table, selection, rows), rows.length),
          ]
        : []),
      comparison && describePeriodComparison(comparison, compared),
      describeSeasons(
        changes.flatMap(({ results }) =>
          results.map(({ end, start }) => ({ end: end.time, start: start.time })),
        ),
        {
          canStartAt: (time) => canAllStartAt(table, changes, time),
          input: 'from',
          kind: table.timeAxis.kind,
        },
      ),
      describeBreaks(
        changes.flatMap((item) =>
          item.results.flatMap((result) => {
            const span = changeSpan(table, result);
            return crossesBreak(annotationsOn(item, result.start), span) ? [span.entity] : [];
          }),
        ),
      ),
    ]);

    return {
      ...describeData(load, {
        annotations: scopeAnnotations(described, [
          ...rowSpans(table, rows),
          ...changes.flatMap(({ results }) => results.map((result) => changeSpan(table, result))),
        ]),
        columns: described,
        credit: creditFor(load.dataset.url, described),
        unmatched: named?.misses ?? [],
      }),
      rows: rows.map((row) => describeRow(table, columns, row)),
      withoutRows,
      ...(measured && { changes: changes.map((item) => describeChanges(table, item)) }),
      ...(comparison?.kind === 'shared' && {
        sharedPeriod: { from: comparison.from, to: comparison.to },
      }),
      ...(staged && { table: { ...staged, columns: [...staged.columns] } }),
    };
  },

  format: (result) => [{ type: 'text', text: renderGetData(result) }],
});

/** The named columns in the dataset's order, or every one that isn't a label. */
function chooseColumns(
  { dataset, table }: LoadedDataset,
  names: readonly string[] | undefined,
): readonly TableColumn[] {
  if (!names?.length) return table.columns.filter(({ role }) => role !== 'label');
  const known = table.columns.map(({ name }) => name);
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length > 0) throw unknownColumn(dataset, unknown, known);
  return table.columns.filter(({ name }) => names.includes(name));
}

/**
 * Drops the columns in which none of the entities ever has a value. A chart that gives each survey
 * its own column would otherwise document a dozen that say nothing about them. All stay when none of
 * them has a value, since the result is then about that.
 */
function withoutEmpty(
  table: DataTable,
  columns: readonly TableColumn[],
  entities: readonly number[],
): { readonly columns: readonly TableColumn[]; readonly empty: readonly string[] } {
  const isFilled = (column: TableColumn): boolean =>
    entities.some((entity) => {
      const [start, end] = [table.entityRows[entity], table.entityRows[entity + 1]];
      return firstRowWithValue([column], start as number, end as number) !== undefined;
    });
  const filled = columns.filter(isFilled);
  if (filled.length === 0) return { columns, empty: [] };
  const empty = columns.filter((column) => !filled.includes(column)).map(({ name }) => name);
  return { columns: filled, empty };
}

/** The named entities in table order, or `undefined` when none was named. */
function findNamedEntities(
  { dataset, table }: LoadedDataset,
  names: readonly string[] | undefined,
): { readonly entities: readonly number[]; readonly misses: readonly EntityMiss[] } | undefined {
  if (!names?.length) return;
  const { matches, misses } = resolveEntities(names, table.entities);
  if (matches.length === 0) throw noEntitiesMatched(dataset, misses);
  return { entities: matches.map(({ entityIndex }) => entityIndex).sort((a, b) => a - b), misses };
}

function readTimes(
  { timeAxis }: DataTable,
  range: { readonly from?: string | undefined; readonly to?: string | undefined },
): TimeRange {
  const read = readTimeRange(range, timeAxis.kind);
  if (read.ok) return indexesInWindow(timeAxis, read.window);
  throw invalidTime(read.problem, exampleTime(timeAxis));
}

/** The named entities with no row, each with the times that have a value. */
function findWithoutRows(
  table: DataTable,
  selection: RowSelection,
  entities: readonly number[],
): (Partial<ValueTimes> & { entity: string })[] {
  const { columns, times } = selection;
  if (columns.length === 0) return [];
  return entities.flatMap((entity) => {
    const { end, start } = rowsInRange(table, entity, times);
    if (firstRowWithValue(columns, start, end) !== undefined) return [];
    const { name } = table.entities[entity] as TableEntity;
    return [{ entity: name, ...valueTimes(table, { columns, entities: [entity], times }) }];
  });
}

function explainNoRows(
  table: DataTable,
  selection: RowSelection,
  withoutRows: readonly Partial<ValueTimes>[],
): NoRows {
  if (selection.columns.length === 0) {
    const columns = table.columns.filter(({ role }) => role !== 'label').map(({ name }) => name);
    return { columns, kind: 'only_labels' };
  }
  return selection.entities
    ? { isElsewhere: withoutRows.some(({ first }) => first), kind: 'named_entities' }
    : { kind: 'period', times: valueTimes(table, selection) };
}

function findPinned(table: DataTable, columns: readonly TableColumn[]): readonly PinnedColumn[] {
  return columns.flatMap((column) => {
    const original = originalTimeColumn(column, table.columns);
    return original ? [{ name: column.name, originalTime: original.name }] : [];
  });
}

/**
 * Measures change in the columns where it means something. A pinned column repeats one value, so it
 * would show no change where nothing is known. A projection is measured only when asked for, and from
 * an observed value only when the caller chose where the period starts: how a projection runs is
 * otherwise a question about its own values.
 *
 * @returns The changes, and the names of the projections left out.
 */
function measureNamedChanges(
  table: DataTable,
  { columns, times }: RowSelection,
  options: {
    readonly entities: readonly number[];
    readonly namedColumns: readonly string[];
    readonly pinned: readonly string[];
    readonly startsInObserved: boolean;
  },
): { readonly changes: readonly ColumnChanges[]; readonly leftOut: readonly string[] } {
  const { entities, namedColumns, pinned, startsInObserved } = options;
  const comparable = columns.filter(({ name }) => !pinned.includes(name));
  const isWanted = ({ name, role }: TableColumn): boolean =>
    role !== 'projection' || namedColumns.includes(name);
  return {
    changes: measureChanges(table, comparable.filter(isWanted), entities, times, {
      startsInObserved,
    }),
    leftOut: comparable.filter((column) => !isWanted(column)).map(({ name }) => name),
  };
}

/** Speaks up when an entity had no observation in the period, so its row is a projection. */
function describeProjectedRows(
  { columns }: RowSelection,
  rows: readonly number[],
): string | undefined {
  const observed = columns.filter(({ role }) => role === 'observation');
  const isProjected = (row: number): boolean => !observed.some((column) => hasValue(column, row));
  if (observed.length === 0 || !rows.some(isProjected)) return;
  return describeLatestProjections();
}

/** Says that the period goes on after these observed values, in projections. */
function describeLaterProjections(
  table: DataTable,
  { columns, times }: RowSelection,
  rows: readonly number[],
): string | undefined {
  const projections = columns.filter(({ role }) => role === 'projection');
  const later = rows.flatMap((row) => {
    const { end } = rowsInRange(table, table.rowEntity[row] as number, times);
    const last = lastRowWithValue(projections, row + 1, end);
    return last === undefined ? [] : [table.rowTime[last] as number];
  });
  if (later.length === 0) return;
  return describeProjectionsAhead(
    timeLabel(
      table,
      later.reduce((a, b) => Math.max(a, b)),
    ),
  );
}

/** Speaks up when an observed column has values for times that had not begun when it was read. */
function describeUnmarkedProjections(
  { retrievedAt, table }: LoadedDataset,
  { columns, entities }: RowSelection,
  rows: readonly number[],
): string | undefined {
  const observed = columns.filter(({ role }) => role === 'observation');
  const begun = countBegun(table.timeAxis, retrievedAt);
  const future = rows
    .filter((row) => (table.rowTime[row] as number) >= begun && hasValueInAny(observed, row))
    .map((row) => table.rowTime[row] as number);
  if (future.length === 0) return;
  const last = future.reduce((a, b) => Math.max(a, b));
  const ahead = { end: table.timeAxis.periods.length, start: begun };
  return describeFutureRows(
    { last: timeLabel(table, last), rowCount: future.length },
    rows.length,
    valueTimes(table, { columns, entities, times: ahead })?.nearestBefore,
  );
}

/** Whether every one of some changes has a value to start at, at a time. */
function canAllStartAt(
  table: DataTable,
  changes: readonly ColumnChanges[],
  label: string,
): boolean {
  const time = table.timeAxis.periods.findIndex((period) => period.label === label);
  if (time < 0) return false;
  return changes.every((item) =>
    item.results.every(({ entity }) => {
      const { end, start } = rowsInRange(table, entity, { end: time + 1, start: time });
      return firstRowWithValue(startColumns(item), start, end) !== undefined;
    }),
  );
}

/** The first and last time that the rows show for each entity. */
function rowSpans(table: DataTable, rows: readonly number[]): readonly EntitySpan[] {
  // Rows come in time order, so an entity's first one here is its earliest.
  const listed = new Map<number, { end: number; start: number }>();
  for (const row of rows) {
    const entity = table.rowEntity[row] as number;
    const time = table.rowTime[row] as number;
    listed.set(entity, { end: time, start: listed.get(entity)?.start ?? time });
  }
  return [...listed].map(([entity, times]) => ({
    ...spanOf(table, entity, times),
    isChange: false,
  }));
}

/** The two times of a change. */
function changeSpan(table: DataTable, { entity, times }: EntityChange): EntitySpan {
  return { ...spanOf(table, entity, times), isChange: true };
}

function spanOf(
  { entities, timeAxis: { periods } }: DataTable,
  entity: number,
  { end, start }: { readonly end: number; readonly start: number },
): Omit<EntitySpan, 'isChange'> {
  return {
    entity: (entities[entity] as TableEntity).name,
    first: periods[start] as Period,
    last: periods[end] as Period,
  };
}
