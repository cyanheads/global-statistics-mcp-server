/**
 * @fileoverview Turns a dataset's column names into names SQL can use without quotes.
 * @module services/canvas/column-names
 */

import { CANVAS_IDENTIFIER_REGEX } from '@cyanheads/mcp-ts-core/canvas';

const MAX_LENGTH = 63;

/**
 * Words DuckDB 2.0 can't read as a column without quotes: every keyword `duckdb_keywords()` lists
 * as `reserved` or `type_function`. The list is needed because the canvas refuses only a few. It also
 * refuses `recursive`, which DuckDB would take.
 */
const RESERVED_WORDS: ReadonlySet<string> = new Set(
  `all analyse analyze and anti any array as asc asof asymmetric at authorization binary both by case
  cast check collate collation column concurrently constraint create cross default deferrable desc
  describe distinct do else end except false fetch for foreign freeze from full glob group having
  ilike in initially inner intersect into is isnull join lambda lateral leading left like limit
  natural not notnull null offset on only or order outer overlaps pivot pivot_longer pivot_wider
  placing positional primary qualify recursive references returning right select semi show similar some
  summarize symmetric table tablesample then to trailing true union unique unpack unpivot using
  variadic verbose when where window with`.split(/\s+/),
);

/** Names the SQL gate refuses wherever they stand, since each is a catalog or reads a setting. */
const SYSTEM_NAME = /^(?:duckdb|pg|pragma|sqlite)_|^(?:current|information)_schema$/;

/** Whether a name belongs to the engine's own catalog, which no staged table or column may use. */
export function isSystemName(name: string): boolean {
  return SYSTEM_NAME.test(name.toLowerCase());
}

/**
 * A SQL name for each dataset column, in order. A name that already works is kept. In any other,
 * the characters SQL doesn't take become `_`, and one that is too long is shortened to what tells it
 * from the others. A clash gets a number.
 *
 * @param fixed - Names the table already uses.
 */
export function sqlNamesFor(names: readonly string[], fixed: readonly string[]): readonly string[] {
  // SQL compares names without regard to case.
  const taken = new Set(fixed.map((name) => name.toLowerCase()));
  const claim = (name: string): boolean => {
    const key = name.toLowerCase();
    if (taken.has(key) || RESERVED_WORDS.has(key) || isSystemName(key)) return false;
    taken.add(key);
    return true;
  };
  // Names that work as they are go first, so that no altered one takes theirs.
  const kept = names.map((name) => CANVAS_IDENTIFIER_REGEX.test(name) && claim(name));
  const shortened = shortenLongNames(names.map((name) => name.replace(/[^A-Za-z0-9_]/gu, '_')));
  return names.map((name, index) => {
    if (kept[index]) return name;
    const base = asIdentifier(shortened[index] as string);
    let candidate = base;
    for (let number = 2; !claim(candidate); number++) {
      const suffix = `_${number}`;
      candidate = `${base.slice(0, MAX_LENGTH - suffix.length)}${suffix}`;
    }
    return candidate;
  });
}

/** A name SQL takes. It isn't a system name, so with a number after it only a clash can refuse it. */
function asIdentifier(name: string): string {
  const isUsable = /^[A-Za-z_]/.test(name) && !isSystemName(name);
  return (isUsable ? name : `_${name}`).slice(0, MAX_LENGTH);
}

/**
 * Cuts the names that are too long, between their parts. The parts that tell a name from the other
 * long ones are kept first, the last of them before the others, and then those they share, from the
 * front. The poverty chart's columns differ in one part of six, near the front in one of its views
 * and at the end in another.
 */
function shortenLongNames(names: readonly string[]): readonly string[] {
  const long = new Map(
    names.filter((name) => name.length > MAX_LENGTH).map((name) => [name, partsOf(name)]),
  );
  const carriers = new Map<string, number>();
  for (const { parts } of long.values()) {
    for (const part of new Set(parts)) carriers.set(part, (carriers.get(part) ?? 0) + 1);
  }
  return names.map((name) => {
    const split = long.get(name);
    if (!split) return name;
    const { parts, separator } = split;
    const isShared = (index: number) => carriers.get(parts[index] as string) === long.size;
    const indexes = [...parts.keys()];
    let kept: readonly number[] = [];
    const join = (chosen: readonly number[]) =>
      indexes
        .filter((index) => chosen.includes(index))
        .map((index) => parts[index])
        .join(separator);
    const keepWhileFitting = (candidates: readonly number[]) => {
      for (const index of candidates) {
        if (join([...kept, index]).length > MAX_LENGTH) return;
        kept = [...kept, index];
      }
    };
    keepWhileFitting(indexes.filter((index) => !isShared(index)).reverse());
    keepWhileFitting(indexes.filter(isShared));
    return join(kept);
  });
}

/** The parts of a long name: what the upstream puts `__` between, or else its words. */
function partsOf(name: string): { readonly parts: readonly string[]; readonly separator: string } {
  const split = (separator: RegExp) => name.split(separator).filter(Boolean);
  const parts = split(/__+/);
  if (parts.every(({ length }) => length <= MAX_LENGTH)) return { parts, separator: '__' };
  return { parts: split(/_+/).map((word) => word.slice(0, MAX_LENGTH)), separator: '_' };
}
