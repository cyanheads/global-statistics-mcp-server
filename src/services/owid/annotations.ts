/**
 * @fileoverview Notes on where a series stops being comparable, and which of them a result needs.
 * @module services/owid/annotations
 */

import { coveredPeriods, type Period, parsePeriod, type TimeKind } from './periods.js';

/** A note as the upstream writes it: a year for yearly data, a `YYYY-MM-DD` date for finer data. */
export interface AnnotationRecord {
  readonly entities?: readonly string[] | undefined;
  readonly text: string;
  readonly time?: number | string | undefined;
  readonly timeEnd?: number | string | undefined;
}

/** When a note applies. */
export type AnnotationTiming =
  | { readonly kind: 'always' }
  /** One moment, such as a new survey. A coarse time on finer data still spans several periods. */
  | { readonly from: Period; readonly kind: 'break'; readonly to: Period }
  | { readonly from: Period; readonly kind: 'range'; readonly to: Period }
  /** Times that make no sense together or can't be read. The note is kept, and shown as written. */
  | { readonly from?: string; readonly kind: 'unreadable'; readonly to?: string };

/** One column's note, read against a time unit. */
export interface ColumnAnnotation {
  /** Absent when the note covers every entity. */
  readonly entities?: readonly string[];
  readonly text: string;
  readonly timing: AnnotationTiming;
}

/** A note as results and descriptions show it. One without `entities` or a time covers them all. */
export interface Annotation {
  readonly columns: readonly string[];
  readonly entities?: readonly string[];
  readonly from?: string;
  readonly text: string;
  readonly to?: string;
}

/** The times a result shows for one entity. A result can hold several of one entity. */
export interface EntitySpan {
  readonly entity: string;
  readonly first: Period;
  /** The two times are compared with each other. Otherwise the values between them are listed. */
  readonly isChange: boolean;
  readonly last: Period;
}

/** The part of a table column that notes are read from. */
interface AnnotatedColumn {
  readonly annotations: readonly ColumnAnnotation[];
  readonly name: string;
}

/**
 * Read a column's notes, converting their times to the dataset's own spelling. Leave `kind` out
 * when only metadata was loaded and the dataset's unit isn't known; times then keep the unit they
 * are written in.
 */
export function readAnnotations(
  records: readonly AnnotationRecord[],
  kind?: TimeKind,
): readonly ColumnAnnotation[] {
  return records.map(({ entities, text, time, timeEnd }) => ({
    ...(entities && entities.length > 0 && { entities }),
    text,
    timing: readTiming(time, timeEnd, kind),
  }));
}

/**
 * The notes in an older indicator's `display.entityAnnotationsMap`: one `Entity: text` line each,
 * covering every time. Chart metadata already carries them as ordinary notes.
 */
export function parseEntityAnnotationsMap(text: string): readonly AnnotationRecord[] {
  const textByEntity = new Map<string, string>();
  for (const line of text.split('\n')) {
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    // The upstream lets an entity's last line win.
    textByEntity.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  return [...textByEntity]
    .filter(([entity, note]) => entity && note)
    .map(([entity, note]) => ({ entities: [entity], text: note }));
}

/** Every note on the given columns, with the ones that several columns share listed once. */
export function mergeAnnotations(columns: readonly AnnotatedColumn[]): readonly Annotation[] {
  const merged = new Map<string, Annotation & { columns: string[] }>();
  for (const { annotations, name } of columns) {
    for (const annotation of annotations) {
      const shown = render(annotation);
      const key = JSON.stringify([shown.text, shown.entities, shown.from, shown.to]);
      const existing = merged.get(key);
      if (!existing) merged.set(key, { columns: [name], ...shown });
      else if (!existing.columns.includes(name)) existing.columns.push(name);
    }
  }
  return [...merged.values()];
}

/**
 * The notes that bear on a result: those that cover an entity in it at a time between the first and
 * last it shows for that entity, with their entity lists cut to match.
 *
 * A break dated at the first time of a change is left out, since both of its values come after it.
 */
export function scopeAnnotations(
  columns: readonly AnnotatedColumn[],
  spans: readonly EntitySpan[],
): readonly Annotation[] {
  return mergeAnnotations(
    columns.map(({ annotations, name }) => ({
      annotations: annotations.flatMap((annotation): ColumnAnnotation[] => {
        const { entities, timing } = annotation;
        const covered = new Set(
          spans.filter((span) => overlaps(timing, span)).map(({ entity }) => entity),
        );
        if (!entities) return covered.size > 0 ? [annotation] : [];
        const shown = entities.filter((entity) => covered.has(entity));
        return shown.length > 0 ? [{ ...annotation, entities: shown }] : [];
      }),
      name,
    })),
  );
}

/**
 * Whether a change compares values from both sides of a break in method, crosses a dated note's
 * period, or compares one value from inside a dated note with one from outside it.
 */
export function crossesBreak(
  annotations: readonly ColumnAnnotation[],
  change: EntitySpan,
): boolean {
  // With older values let in, both can turn out to be one observation.
  if (change.first.startDay === change.last.startDay) return false;
  return annotations.some(({ entities, timing }) => {
    if (entities && !entities.includes(change.entity)) return false;
    if (timing.kind === 'break') return overlaps(timing, change);
    if (timing.kind !== 'range') return false;
    const covers = ({ endDay, startDay }: Period): boolean =>
      timing.from.startDay <= endDay && startDay <= timing.to.endDay;
    return overlaps(timing, change) && !(covers(change.first) && covers(change.last));
  });
}

function overlaps(timing: AnnotationTiming, span: EntitySpan): boolean {
  if (timing.kind === 'always' || timing.kind === 'unreadable') return true;
  const { first, isChange, last } = span;
  if (timing.to.endDay < first.startDay || timing.from.startDay > last.endDay) return false;
  const isBeforeBothValues = timing.kind === 'break' && timing.to.endDay <= first.endDay;
  return !(isChange && isBeforeBothValues && first.startDay < last.startDay);
}

function readTiming(
  time: number | string | undefined,
  timeEnd: number | string | undefined,
  kind: TimeKind | undefined,
): AnnotationTiming {
  if (time === undefined && timeEnd === undefined) return { kind: 'always' };
  const start = time === undefined ? undefined : readBound(time, kind);
  const end = timeEnd === undefined ? start : readBound(timeEnd, kind);
  if (start && end && start.from.startDay <= end.to.startDay) {
    const isBreak = timeEnd === undefined || time === timeEnd;
    return { from: start.from, kind: isBreak ? 'break' : 'range', to: end.to };
  }
  return {
    ...(time !== undefined && { from: String(time) }),
    kind: 'unreadable',
    ...(timeEnd !== undefined && { to: String(timeEnd) }),
  };
}

function readBound(
  time: number | string,
  kind: TimeKind | undefined,
): { from: Period; to: Period } | undefined {
  const period = parsePeriod(String(time));
  return period && coveredPeriods(period, kind ?? period.kind);
}

function render({ entities, text, timing }: ColumnAnnotation): Omit<Annotation, 'columns'> {
  const times =
    timing.kind === 'break' || timing.kind === 'range'
      ? { from: timing.from.label, to: timing.to.label }
      : timing.kind === 'unreadable'
        ? {
            ...(timing.from !== undefined && { from: timing.from }),
            ...(timing.to !== undefined && { to: timing.to }),
          }
        : {};
  return { ...(entities && { entities }), text, ...times };
}
