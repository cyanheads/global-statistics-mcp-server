/**
 * @fileoverview Time in the spellings Our World in Data uses, as whole days.
 * @module services/owid/periods
 *
 * Every period is a range of day numbers counted from 1970-01-01 in the proleptic Gregorian
 * calendar. Datasets reach back past year -10000, where `Date` parsing and formatting change shape,
 * so the calendar arithmetic is done here on integers.
 */

/** The unit of a dataset's time column. */
export type TimeKind = 'day' | 'decade' | 'month' | 'quarter' | 'week' | 'year';

/** One period, with inclusive day bounds. */
export interface Period {
  /**
   * The day that decides which longer period this one belongs to: a week's Thursday, as ISO 8601
   * has it, and otherwise the first day.
   */
  readonly anchorDay: number;
  readonly endDay: number;
  /** The upstream's own spelling, unchanged. */
  readonly label: string;
  readonly startDay: number;
}

/** A period together with the unit its spelling implies. A bare year reads as `year`. */
export interface ParsedPeriod extends Period {
  readonly kind: Exclude<TimeKind, 'decade'>;
}

/** A dataset's distinct periods in chronological order. */
export interface TimeAxis {
  readonly kind: TimeKind;
  readonly periods: readonly Period[];
}

/** Inclusive day bounds, infinite on an open side. */
export interface TimeWindow {
  readonly endDay: number;
  readonly startDay: number;
}

/** Why a caller's time can't be used. `input` and `from`/`to` repeat the caller's text. */
export type TimeProblem =
  | { readonly input: string; readonly kind: 'impossible_date' }
  | { readonly input: string; readonly inputKind: TimeKind; readonly kind: 'finer_than_dataset' }
  | { readonly input: string; readonly kind: 'malformed' }
  | { readonly from: string; readonly kind: 'reversed'; readonly to: string };

/** Outcome of reading one time against a dataset's time axis. */
export type PeriodResult =
  | { readonly ok: false; readonly problem: TimeProblem }
  | { readonly ok: true; readonly period: ParsedPeriod };

/** Outcome of reading a `from`/`to` pair against a dataset's time axis. */
export type WindowResult =
  | { readonly ok: false; readonly problem: TimeProblem }
  | { readonly ok: true; readonly window: TimeWindow };

/** The spellings a caller may write a time in; the source of the tools' input pattern. */
export const TIME_PATTERN = /^-?\d{1,6}(-(\d{2}(-\d{2})?|Q[1-4]|W\d{2}))?$/;

const PARTS =
  /^(?<year>-?\d{1,6})(?:-(?:(?<month>\d{2})(?:-(?<day>\d{2}))?|Q(?<quarter>[1-4])|W(?<week>\d{2})))?$/;

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Decades are spelled as a year, so a year is never too fine for them. */
const FINENESS: Readonly<Record<TimeKind, number>> = {
  decade: 0,
  year: 0,
  quarter: 1,
  month: 2,
  week: 3,
  day: 4,
};

const TIME_KINDS: ReadonlySet<string> = new Set(Object.keys(FINENESS));

/** The unit a CSV's time header names, or `undefined` for a header this server doesn't know. */
export function timeKindFromHeader(header: string): TimeKind | undefined {
  const kind = header.trim().toLowerCase();
  return TIME_KINDS.has(kind) ? (kind as TimeKind) : undefined;
}

/** Whether a unit is a year or longer. Its times are written as years. */
export function isYearly(kind: TimeKind): boolean {
  return FINENESS[kind] === FINENESS.year;
}

/** A time as the dataset writes it. One without rows still has a spelling to show. */
export function exampleTime({ kind, periods }: TimeAxis): string {
  return (periods.at(-1) ?? periodOfDay(0, kind)).label;
}

/**
 * Read a period in any of the accepted spellings. `undefined` means the text has another shape or
 * names a date that doesn't exist, such as `2023-02-30` or `2021-W53`.
 */
export function parsePeriod(text: string): ParsedPeriod | undefined {
  const parts = PARTS.exec(text)?.groups;
  if (!parts) return;
  const year = Number(parts.year);
  if (parts.week !== undefined) return weekPeriod(text, year, Number(parts.week));
  if (parts.quarter !== undefined) {
    const firstMonth = Number(parts.quarter) * 3 - 2;
    return monthsPeriod('quarter', text, year, firstMonth, 3);
  }
  if (parts.month === undefined) return monthsPeriod('year', text, year, 1, 12);
  const month = Number(parts.month);
  if (month < 1 || month > 12) return;
  if (parts.day === undefined) return monthsPeriod('month', text, year, month, 1);
  const day = Number(parts.day);
  if (day < 1 || day > daysInMonth(year, month)) return;
  const startDay = dayNumber(year, month, day);
  return { anchorDay: startDay, endDay: startDay, kind: 'day', label: text, startDay };
}

/**
 * Read a value of a dataset's own time column. `undefined` when it isn't spelled the way `kind` is,
 * so a month under a `year` header is caught instead of being filed with the years.
 */
export function readAxisLabel(label: string, kind: TimeKind): Period | undefined {
  const period = parsePeriod(label);
  if (!period) return;
  if (kind !== 'decade') return period.kind === kind ? period : undefined;
  return period.kind === 'year' ? decadePeriod(label, Number(label)) : undefined;
}

/** The period of the given unit that holds a day, spelled as the upstream's CSV spells it. */
export function periodOfDay(day: number, kind: TimeKind): Period {
  const { year, month } = civilDate(day);
  switch (kind) {
    case 'year':
      return monthsPeriod('year', String(year), year, 1, 12);
    case 'decade': {
      const decade = Math.floor(year / 10) * 10;
      return decadePeriod(String(decade), decade);
    }
    case 'quarter': {
      const quarter = Math.ceil(month / 3);
      return monthsPeriod('quarter', `${padYear(year)}-Q${quarter}`, year, quarter * 3 - 2, 3);
    }
    case 'month':
      return monthsPeriod('month', `${padYear(year)}-${pad(month)}`, year, month, 1);
    case 'week': {
      const monday = mondayOf(day);
      const isoYear = civilDate(monday + 3).year;
      const week = (monday - firstMonday(isoYear)) / 7 + 1;
      const label = `${padYear(isoYear)}-W${pad(week)}`;
      return { anchorDay: monday + 3, endDay: monday + 6, label, startDay: monday };
    }
    case 'day':
      return { anchorDay: day, endDay: day, label: formatDay(day), startDay: day };
  }
}

/** The first and last period of the given unit that a period of any unit covers. */
export function coveredPeriods(period: ParsedPeriod, kind: TimeKind): { from: Period; to: Period } {
  // A week belongs to the longer period that holds its Thursday, so step in from both ends.
  const margin = kind === 'week' && FINENESS[period.kind] < FINENESS.week ? 3 : 0;
  return {
    from: periodOfDay(period.startDay + margin, kind),
    to: periodOfDay(period.endDay - margin, kind),
  };
}

/** Day number of a `YYYY-MM-DD` date, or `undefined` when the text isn't one. */
export function parseDay(text: string): number | undefined {
  const period = parsePeriod(text);
  return period?.kind === 'day' ? period.startDay : undefined;
}

/** `YYYY-MM-DD` for a day number. */
export function formatDay(day: number): string {
  const { year, month, day: dayOfMonth } = civilDate(day);
  return `${padYear(year)}-${pad(month)}-${pad(dayOfMonth)}`;
}

/** The same date some years earlier. 29 February becomes the 28th in a year that has none. */
export function yearsBefore(day: number, years: number): number {
  const date = civilDate(day);
  const year = date.year - years;
  return dayNumber(year, date.month, Math.min(date.day, daysInMonth(year, date.month)));
}

/**
 * The part of a time's spelling after its year: `-11` for `2026-11`, and nothing for a year. Two
 * times with one part are at the same point of their years.
 */
export function partOfYear(label: string): string {
  return label.replace(/^-?\d+/, '');
}

/**
 * The time in the year of one label and at the point of the year of another, such as `2000-11` for
 * `2000-01` and `2026-11`. `undefined` when that year has none, as with week 53.
 */
export function atSamePartOfYear(label: string, other: string): string | undefined {
  const text = `${label.slice(0, label.length - partOfYear(label).length)}${partOfYear(other)}`;
  return parsePeriod(text)?.label;
}

/** Read one caller-supplied time for a dataset whose times are of the given unit. */
export function readTime(input: string, kind: TimeKind): PeriodResult {
  const period = parsePeriod(input);
  if (!period) {
    const problem = TIME_PATTERN.test(input) ? 'impossible_date' : 'malformed';
    return { ok: false, problem: { input, kind: problem } };
  }
  if (FINENESS[period.kind] > FINENESS[kind]) {
    return { ok: false, problem: { input, inputKind: period.kind, kind: 'finer_than_dataset' } };
  }
  return { ok: true, period };
}

/**
 * Read a caller's `from` and `to` as a window. A coarser value covers its whole period, so `to` of
 * `2020` runs through the last day of 2020. A side left out is open.
 */
export function readTimeRange(
  range: { readonly from?: string | undefined; readonly to?: string | undefined },
  kind: TimeKind,
): WindowResult {
  const from = range.from === undefined ? undefined : readTime(range.from, kind);
  if (from?.ok === false) return from;
  const to = range.to === undefined ? undefined : readTime(range.to, kind);
  if (to?.ok === false) return to;
  if (from && to && from.period.startDay > to.period.endDay) {
    return {
      ok: false,
      problem: { from: from.period.label, kind: 'reversed', to: to.period.label },
    };
  }
  return {
    ok: true,
    window: {
      endDay: to?.period.endDay ?? Number.POSITIVE_INFINITY,
      startDay: from?.period.startDay ?? Number.NEGATIVE_INFINITY,
    },
  };
}

/**
 * The time indexes inside a window, as a half-open range. Rows of an entity are in time order, so
 * the same two bounds select its rows. An empty range has `start === end`, and the periods on either
 * side of it are the nearest ones.
 */
export function indexesInWindow(
  axis: TimeAxis,
  window: TimeWindow,
): { readonly end: number; readonly start: number } {
  const firstAfter = (isBefore: (period: Period) => boolean): number => {
    let low = 0;
    let high = axis.periods.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (isBefore(axis.periods[middle] as Period)) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return {
    end: firstAfter((period) => period.anchorDay <= window.endDay),
    start: firstAfter((period) => period.anchorDay < window.startDay),
  };
}

/** The length of one day number. */
export const MS_PER_DAY = 86_400_000;

/**
 * How many of an axis's periods have begun at an instant, such as when a dataset was read. Those after
 * them are still to come, whatever the dataset calls its values.
 */
export function countBegun({ periods }: TimeAxis, instant: string): number {
  const day = Math.floor(Date.parse(instant) / MS_PER_DAY);
  const next = periods.findIndex(({ startDay }) => startDay > day);
  return next < 0 ? periods.length : next;
}

function monthsPeriod(
  kind: 'month' | 'quarter' | 'year',
  label: string,
  year: number,
  firstMonth: number,
  count: number,
): ParsedPeriod {
  const startDay = dayNumber(year, firstMonth, 1);
  const lastMonth = firstMonth + count - 1;
  const endDay = dayNumber(year, lastMonth, daysInMonth(year, lastMonth));
  return { anchorDay: startDay, endDay, kind, label, startDay };
}

function weekPeriod(label: string, year: number, week: number): ParsedPeriod | undefined {
  const startDay = firstMonday(year) + (week - 1) * 7;
  if (week < 1 || startDay >= firstMonday(year + 1)) return;
  return { anchorDay: startDay + 3, endDay: startDay + 6, kind: 'week', label, startDay };
}

function decadePeriod(label: string, year: number): Period {
  const startDay = dayNumber(year, 1, 1);
  return { anchorDay: startDay, endDay: dayNumber(year + 10, 1, 1) - 1, label, startDay };
}

/** Monday of ISO week 1, the week that holds 4 January. */
function firstMonday(isoYear: number): number {
  return mondayOf(dayNumber(isoYear, 1, 4));
}

/** Day 0 was a Thursday. */
function mondayOf(day: number): number {
  return day - ((((day + 3) % 7) + 7) % 7);
}

function daysInMonth(year: number, month: number): number {
  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month === 2 && isLeapYear ? 29 : (MONTH_DAYS[month - 1] as number);
}

/** The Gregorian calendar repeats every 400 years, which is this many days. */
const ERA_DAYS = 146_097;
/** Days from 1 March of year 0 to 1970-01-01. */
const EPOCH_OFFSET = 719_468;

/**
 * Days since 1970-01-01. Years are counted from March, so that the leap day is a year's last day
 * and the month lengths before it follow one formula.
 */
function dayNumber(year: number, month: number, day: number): number {
  const marchYear = month <= 2 ? year - 1 : year;
  const era = Math.floor(marchYear / 400);
  const yearOfEra = marchYear - era * 400;
  const dayOfYear = Math.floor((153 * ((month + 9) % 12) + 2) / 5) + day - 1;
  const leapDays = Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100);
  return era * ERA_DAYS + yearOfEra * 365 + leapDays + dayOfYear - EPOCH_OFFSET;
}

/** Inverse of {@link dayNumber}. */
function civilDate(dayNumber: number): { day: number; month: number; year: number } {
  const shifted = dayNumber + EPOCH_OFFSET;
  const era = Math.floor(shifted / ERA_DAYS);
  const dayOfEra = shifted - era * ERA_DAYS;
  const leapDays =
    Math.floor(dayOfEra / 1460) - Math.floor(dayOfEra / 36_524) + Math.floor(dayOfEra / 146_096);
  const yearOfEra = Math.floor((dayOfEra - leapDays) / 365);
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const marchMonth = Math.floor((5 * dayOfYear + 2) / 153);
  const month = marchMonth < 10 ? marchMonth + 3 : marchMonth - 9;
  return {
    day: dayOfYear - Math.floor((153 * marchMonth + 2) / 5) + 1,
    month,
    year: yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
  };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** Dates and sub-year periods spell the year with at least four digits; plain years don't. */
function padYear(year: number): string {
  return `${year < 0 ? '-' : ''}${String(Math.abs(year)).padStart(4, '0')}`;
}
