/**
 * @fileoverview Ranks a table's entities by one column: who can be ranked, at which time, in what
 * order, and who is left without a rank.
 * @module services/owid/ranking
 *
 * A ranking is read as a statement about every country, so what it leaves out is part of the result.
 * Everything here works on entity and time indexes; names are the caller's to look up.
 */

import { type Change, measureChange, originalTimeColumn } from './change.js';
import {
  type DataTable,
  type NumberColumn,
  readCell,
  TableBuilder,
  type TableEntity,
} from './data-table.js';
import {
  indexesInWindow,
  type Period,
  periodOfDay,
  readTime,
  type TimeAxis,
  type TimeProblem,
  timeKindFromHeader,
  yearsBefore,
} from './periods.js';
import { currentCountries, findRegion, memberCountries, type Region } from './regions.js';
import {
  firstRowWithValue,
  hasValue,
  lastRowWithValue,
  rowsInRange,
  type TimeRange,
  timeLabel,
  type ValueTimes,
  valueTimes,
} from './row-selection.js';

/** Which entities a ranking is of. */
export type GroupName = 'aggregates' | 'all' | 'countries';

/** Why a ranking is of another group than the one asked for. */
export type GroupChange =
  /** A region was given, and only its countries can be ranked within it. */
  | 'within'
  /** The dataset has no countries at all. */
  | 'no_countries'
  /** It has some, but more places and things that aren't, as a chart of US states does. */
  | 'few_countries';

/** The entities that can be ranked. */
export interface RankingGroup {
  readonly changedBecause?: GroupChange;
  /** Indexes into the table's entities, ascending, former states included. */
  readonly entities: readonly number[];
  /**
   * The members that no longer exist. They are ranked at a time they have a value for, and are not
   * missed at any other.
   */
  readonly formerStates: ReadonlySet<number>;
  readonly name: GroupName;
  /**
   * Current countries and territories that belong in the group and that the dataset never mentions,
   * by name. Absent when the ranking isn't of countries, since nothing says who should be in it.
   */
  readonly notInDataset?: readonly Region[];
  readonly within?: { readonly memberCount: number; readonly region: Region };
}

/** A column together with the table its rows are in. */
export interface RankedColumn {
  readonly column: NumberColumn;
  readonly table: DataTable;
}

/** A caller's time, placed among a table's own. */
export interface AskedTime {
  /** The day that older values are counted back from. */
  readonly day: number;
  /** False for a longer period than the dataset's own, such as a year of daily data. */
  readonly isExact: boolean;
  /** As the dataset would write it, or as the caller did when it is a longer period. */
  readonly label: string;
  /** The table's periods inside it. */
  readonly range: TimeRange;
}

/** Outcome of {@link readAskedTime}. */
export type AskedTimeResult =
  | { readonly asked: AskedTime; readonly ok: true }
  | { readonly ok: false; readonly problem: TimeProblem };

/** How well the time that was picked is covered, and what was passed over for it. */
export interface TimeCoverage {
  /** Members with a value to rank at that time. */
  readonly count: number;
  /** False when no time had values for half of the members, and the best one was taken. */
  readonly isHalf: boolean;
  /** The newest time with any value, when it is newer than the one picked. */
  readonly newer?: { readonly count: number; readonly label: string };
  /** Members that have a value at some time. */
  readonly of: number;
}

/** The time that values are ranked at, or that change is measured from. */
export interface RankingTime {
  /** Given when the time was picked and not named by the caller. */
  readonly coverage?: TimeCoverage;
  readonly day: number;
  readonly label: string;
  /** The periods whose values count, as indexes: the time itself and any older ones let in. */
  readonly span: TimeRange;
}

/** A number and when it is from. */
export interface DatedNumber {
  readonly time: string;
  /** Index into the table's periods. */
  readonly timeIndex: number;
  readonly value: number;
}

/** What one entity has at the times of a ranking. */
export interface Standing {
  /** Given when both `value` and `start` are. */
  readonly change?: Change;
  /** Index into the table's entities. */
  readonly entity: number;
  readonly start?: DatedNumber;
  readonly value?: DatedNumber;
}

/** An entity with a rank. Equal ones share it. */
export interface RankedStanding extends Standing {
  readonly rank: number;
  readonly value: DatedNumber;
}

/** Why an entity has no rank. */
export type UnrankedReason = 'no_change' | 'no_value' | 'not_in_group';

/** What to rank by, and at which times. */
export interface RankingRequest {
  /** Absent when no change was asked for. */
  readonly changeFrom?: RankingTime | undefined;
  readonly group: RankingGroup;
  readonly order: 'highest' | 'lowest';
  /** A change can only be ranked with `changeFrom`. */
  readonly rankBy: 'change' | 'percent_change' | 'value';
  /** Absent when no member ever has a value, so there is no time to rank at. */
  readonly time?: RankingTime | undefined;
}

/** A finished ranking. Former states appear only in `ranked`. */
export interface Ranking {
  /** Members ranked, and members left unranked for want of a value or of the change ranked by. */
  readonly eligibleCount: number;
  /** In order, and by name where the rank is shared. */
  readonly ranked: readonly RankedStanding[];
  /**
   * Members with a value and without the change asked for, by name. They are ranked all the same
   * when the ranking is by value. Absent when no change was asked for.
   */
  readonly withoutChange?: readonly Standing[];
  /** Members with no value at the time, by name. */
  readonly withoutValue: readonly Standing[];
}

/**
 * Settles who is ranked. A dataset that isn't about countries has everything in it ranked when
 * countries are asked for, since a ranking of the few it has would pass for the whole.
 *
 * @param within - A region with members. Its countries are ranked whatever `wanted` is.
 */
export function chooseGroup(table: DataTable, wanted: GroupName, within?: Region): RankingGroup {
  const regions = table.entities.map(({ code, name }) => findRegion(name, code));
  const present = new Set(regions.map((region) => region?.code));
  const isAbsent = ({ code }: Region): boolean => !present.has(code);
  const pick = (isMember: (entity: TableEntity, index: number) => boolean) => {
    const entities = [...table.entities.keys()].filter((index) =>
      isMember(table.entities[index] as TableEntity, index),
    );
    const formerStates = new Set(entities.filter((index) => regions[index]?.isHistorical));
    return { entities, formerStates };
  };

  if (within) {
    const members = memberCountries(within);
    const codes = new Set<string | undefined>(members.map(({ code }) => code));
    const current = members.filter(({ isHistorical }) => !isHistorical);
    return {
      ...pick((_, index) => codes.has(regions[index]?.code)),
      ...(wanted !== 'countries' && { changedBecause: 'within' }),
      name: 'countries',
      notInDataset: byName(current.filter(isAbsent)),
      within: { memberCount: current.length, region: within },
    };
  }
  if (wanted === 'aggregates') {
    return { ...pick(({ kind }) => kind === 'aggregate'), name: 'aggregates' };
  }

  const countOf = (kind: TableEntity['kind']): number =>
    table.entities.filter((entity) => entity.kind === kind).length;
  const countryCount = countOf('country');
  const isAboutCountries = countryCount > 0 && countryCount >= countOf('other');
  const notInDataset = byName(currentCountries.filter(isAbsent));
  if (wanted === 'countries' && isAboutCountries) {
    return { ...pick(({ kind }) => kind === 'country'), name: 'countries', notInDataset };
  }
  return {
    ...pick(() => true),
    ...(wanted === 'countries' && {
      changedBecause: countryCount === 0 ? 'no_countries' : 'few_countries',
    }),
    name: 'all',
    ...(isAboutCountries && { notInDataset }),
  };
}

/**
 * A column as it can be ranked. One that a chart pins to a time repeats a single value on every row
 * of an entity, so a rank at a row's time would date the value wrongly. Such a column comes back in a
 * table of its own, with each value once, at the time it is really from. Entity indexes stay the same.
 *
 * @returns `undefined` when the times its values are from can't be read.
 */
export function atOwnTimes(table: DataTable, column: NumberColumn): RankedColumn | undefined {
  const original = originalTimeColumn(column, table.columns);
  if (!original) return { column, table };
  const kind = timeKindFromHeader(original.name.slice(`${column.name}__original_`.length));
  if (!kind) return;

  const { values, ...spec } = column;
  const builder = new TableBuilder(kind, [spec]);
  for (const [entity, { code, name }] of table.entities.entries()) {
    const index = builder.entityIndex(name, code);
    const seen = new Set<number>();
    const { end, start } = rowsInRange(table, entity, allTimes(table));
    for (let row = start; row < end; row++) {
      if (!hasValue(column, row)) continue;
      const label = readCell(original, row) ?? ownLabel(table, row, kind);
      if (label === undefined) continue;
      const time = builder.timeIndex(String(label));
      if (time === undefined) return;
      if (seen.has(time)) continue;
      seen.add(time);
      builder.startRow(index, time);
      builder.setNumber(0, values[row] as number);
    }
  }
  const result = builder.finish();
  if (!result.ok) return;
  return { column: result.table.columns[0] as NumberColumn, table: result.table };
}

/** Reads a caller's time against a table's own. */
export function readAskedTime(input: string, axis: TimeAxis): AskedTimeResult {
  const read = readTime(input, axis.kind);
  if (!read.ok) return read;
  const { period } = read;
  // Decades are spelled as years, so 1995 is as exact as 1990 there and names no decade.
  const isExact = period.kind === axis.kind || axis.kind === 'decade';
  return {
    asked: {
      day: isExact ? period.anchorDay : period.startDay,
      isExact,
      label: isExact ? periodOfDay(period.anchorDay, period.kind).label : input,
      range: indexesInWindow(axis, period),
    },
    ok: true,
  };
}

/**
 * Settles the time to rank at. One of the dataset's own kind is used as given, even when nothing has
 * a value then. Otherwise it is the latest time, in the period asked for if there is one, at which at
 * least half of the group's members have a value to rank, or the best covered when none reaches half.
 * Members are those that ever have a value, former states aside.
 *
 * @param options.before - Only pick a time before this day.
 * @param options.maxAgeYears - How much older than the time a value may be. It counts as covering
 *   every time it can still be used at, but a time is only picked when some member has a value of its
 *   own then.
 * @returns `undefined` when no time was asked for and no member has a value to pick one by.
 */
export function chooseTime(
  { column, table }: RankedColumn,
  group: RankingGroup,
  options: {
    readonly asked?: AskedTime | undefined;
    readonly before?: number | undefined;
    readonly maxAgeYears: number;
  },
): RankingTime | undefined {
  const { asked, before = Number.POSITIVE_INFINITY, maxAgeYears } = options;
  const { timeAxis } = table;
  const at = (day: number, end: number, label: string): RankingTime => {
    const reach = { endDay: Number.POSITIVE_INFINITY, startDay: yearsBefore(day, maxAgeYears) };
    return { day, label, span: { end, start: indexesInWindow(timeAxis, reach).start } };
  };
  if (asked?.isExact) return at(asked.day, asked.range.end, asked.label);

  const range = asked?.range ?? allTimes(table);
  const earlier = indexesInWindow(timeAxis, {
    endDay: before - 1,
    startDay: Number.NEGATIVE_INFINITY,
  });
  const candidates = { end: Math.min(range.end, earlier.end), start: range.start };
  const picked = pickTime({ column, table }, group, candidates, maxAgeYears);
  if (picked) {
    const period = timeAxis.periods[picked.time] as Period;
    return {
      ...at(period.anchorDay, picked.time + 1, period.label),
      coverage: picked.coverage,
    };
  }
  return asked && at(asked.day, Math.max(candidates.end, candidates.start), asked.label);
}

/** Ranks a group and says who in it has no rank. */
export function rankEntities(
  { column, table }: RankedColumn,
  { changeFrom, group, order, rankBy, time }: RankingRequest,
): Ranking {
  const standings = group.entities.map((entity) =>
    measureStanding({ column, table }, entity, { changeFrom, time }),
  );
  const valued = standings.filter(hasNumber);
  const isMissed = ({ entity }: Standing): boolean => !group.formerStates.has(entity);
  const withoutValue = standings.filter((standing) => !standing.value).filter(isMissed);
  const withoutChange = valued
    .filter(
      (standing) => rankingKey(standing, rankBy === 'value' ? 'change' : rankBy) === undefined,
    )
    .filter(isMissed);

  const direction = order === 'highest' ? -1 : 1;
  const sorted = valued
    .flatMap((standing) => {
      const key = rankingKey(standing, rankBy);
      return key === undefined ? [] : [{ key, standing }];
    })
    // Entity indexes follow the names, so equal keys come out by name, the same on every page.
    .sort((a, b) => direction * (a.key - b.key) || a.standing.entity - b.standing.entity);
  let rank = 0;
  const ranked = sorted.map(({ key, standing }, position) => {
    if (position === 0 || key !== sorted[position - 1]?.key) rank = position + 1;
    return { ...standing, rank };
  });

  const unrankedCount = withoutValue.length + (rankBy === 'value' ? 0 : withoutChange.length);
  return {
    eligibleCount: ranked.length + unrankedCount,
    ranked,
    ...(changeFrom && { withoutChange }),
    withoutValue,
  };
}

/** Reads one entity's value, start and change, whether it is in the group or not. */
export function measureStanding(
  { column, table }: RankedColumn,
  entity: number,
  { changeFrom, time }: Pick<RankingRequest, 'changeFrom' | 'time'>,
): Standing {
  const readAt = (at: RankingTime | undefined): DatedNumber | undefined => {
    if (!at) return;
    const { end, start } = rowsInRange(table, entity, at.span);
    const row = lastRowWithValue([column], start, end);
    if (row === undefined) return;
    const timeIndex = table.rowTime[row] as number;
    return { time: timeLabel(table, timeIndex), timeIndex, value: column.values[row] as number };
  };
  const value = readAt(time);
  const start = readAt(changeFrom);
  return {
    entity,
    ...(start && { start }),
    ...(value && { value }),
    ...(start && value && { change: measureChange(column, start, value) }),
  };
}

/** Why a standing outside a ranking has no rank. */
export function whyUnranked(standing: Standing, group: RankingGroup): UnrankedReason {
  if (!group.entities.includes(standing.entity)) return 'not_in_group';
  return standing.value ? 'no_change' : 'no_value';
}

/**
 * The times with a value on either side of the one an entity lacks: the time ranked at, or the time
 * change is measured from when only that is missing. Empty when it lacks neither.
 */
export function nearestTimes(
  { column, table }: RankedColumn,
  { entity, start, value }: Standing,
  { changeFrom, time }: Pick<RankingRequest, 'changeFrom' | 'time'>,
): Pick<ValueTimes, 'nearestAfter' | 'nearestBefore'> {
  const lacking = value ? (start ? undefined : changeFrom) : time;
  if (!lacking) return {};
  const times = valueTimes(table, { columns: [column], entities: [entity], times: lacking.span });
  return {
    ...(times?.nearestBefore !== undefined && { nearestBefore: times.nearestBefore }),
    ...(times?.nearestAfter !== undefined && { nearestAfter: times.nearestAfter }),
  };
}

/** Entities outside a group that have a value in the column at some time, and aren't countries. */
export function findOutsiders(
  { column, table }: RankedColumn,
  group: RankingGroup,
): { readonly aggregates: readonly number[]; readonly others: readonly number[] } {
  const members = new Set(group.entities);
  const outside = (kind: TableEntity['kind']): number[] =>
    [...table.entities.keys()].filter(
      (index) =>
        !members.has(index) &&
        table.entities[index]?.kind === kind &&
        hasAnyValue({ column, table }, index, allTimes(table)),
    );
  return { aggregates: outside('aggregate'), others: outside('other') };
}

/** Whether an entity has a value in a column at any of some times. */
export function hasAnyValue(
  { column, table }: RankedColumn,
  entity: number,
  times: TimeRange,
): boolean {
  const { end, start } = rowsInRange(table, entity, times);
  return firstRowWithValue([column], start, end) !== undefined;
}

function allTimes({ timeAxis }: DataTable): TimeRange {
  return { end: timeAxis.periods.length, start: 0 };
}

function byName(regions: readonly Region[]): readonly Region[] {
  return [...regions].sort((a, b) => (a.name < b.name ? -1 : 1));
}

function hasNumber(standing: Standing): standing is Standing & { readonly value: DatedNumber } {
  return standing.value !== undefined;
}

function rankingKey(
  { change, value }: Standing,
  rankBy: RankingRequest['rankBy'],
): number | undefined {
  switch (rankBy) {
    case 'value':
      return value?.value;
    case 'change':
      return change?.change;
    case 'percent_change':
      return change?.percentChange;
  }
}

/**
 * The time of a pinned value whose original time is blank. The upstream blanks one that equals the
 * row's own, but it compares bare numbers. On daily data it so blanks the year 2020 at the row of
 * 2025-08-02, which is day 2020 of its count. Only times of one kind can really be equal.
 */
function ownLabel(table: DataTable, row: number, kind: TimeAxis['kind']): string | undefined {
  if (table.timeAxis.kind !== kind) return;
  return timeLabel(table, table.rowTime[row] as number);
}

/** The best time in a range to rank at, or `undefined` when no member has a value in it. */
function pickTime(
  ranked: RankedColumn,
  group: RankingGroup,
  { end, start }: TimeRange,
  maxAgeYears: number,
): { readonly coverage: TimeCoverage; readonly time: number } | undefined {
  const current = group.entities.filter((entity) => !group.formerStates.has(entity));
  let covered = measureCoverage(ranked, current, maxAgeYears);
  // A dataset about former states alone still has a time to rank them at.
  if (covered.of === 0) covered = measureCoverage(ranked, group.entities, maxAgeYears);
  const { counts, isObserved, of } = covered;

  let newest: number | undefined;
  let best: number | undefined;
  for (let time = end - 1; time >= start; time--) {
    if (!isObserved[time]) continue;
    newest ??= time;
    if (best === undefined || (counts[time] as number) > (counts[best] as number)) best = time;
    if ((counts[time] as number) * 2 >= of) break;
  }
  if (best === undefined || newest === undefined) return;
  const count = counts[best] as number;
  return {
    coverage: {
      count,
      isHalf: count * 2 >= of,
      ...(newest > best && {
        newer: { count: counts[newest] as number, label: timeLabel(ranked.table, newest) },
      }),
      of,
    },
    time: best,
  };
}

/** For each of a table's periods, how many of some entities have a value that can be used then. */
function measureCoverage(
  { column, table }: RankedColumn,
  entities: readonly number[],
  maxAgeYears: number,
): {
  readonly counts: Int32Array;
  /** Whether one of them has a value from that period itself. */
  readonly isObserved: Uint8Array;
  /** How many have a value at any time. */
  readonly of: number;
} {
  const { periods } = table.timeAxis;
  // A value is usable from its own period up to, not including, this one.
  let end = 0;
  const usableUntil = periods.map(({ anchorDay }) => {
    while (end < periods.length && yearsBefore(dayAt(periods, end), maxAgeYears) <= anchorDay) {
      end++;
    }
    return end;
  });

  // Each stretch of covered periods adds one where it begins and takes it off where it ends.
  const counts = new Int32Array(periods.length + 1);
  const isObserved = new Uint8Array(periods.length);
  let of = 0;
  for (const entity of entities) {
    const rows = rowsInRange(table, entity, allTimes(table));
    let coveredUntil = -1;
    for (let row = rows.start; row < rows.end; row++) {
      if (!hasValue(column, row)) continue;
      const time = table.rowTime[row] as number;
      if (coveredUntil < 0) of++;
      isObserved[time] = 1;
      const from = Math.max(time, coveredUntil);
      const until = usableUntil[time] as number;
      counts[from] = (counts[from] as number) + 1;
      counts[until] = (counts[until] as number) - 1;
      coveredUntil = until;
    }
  }
  for (let time = 1; time < counts.length; time++) {
    counts[time] = (counts[time] as number) + (counts[time - 1] as number);
  }
  return { counts, isObserved, of };
}

function dayAt(periods: readonly Period[], index: number): number {
  return (periods[index] as Period).anchorDay;
}
