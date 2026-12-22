/**
 * @fileoverview Says what is wrong with a caller's SQL in this server's own words, from the engine's
 * message. Nothing of that message is repeated except names the caller's SQL holds and the names of
 * SQL types.
 * @module services/canvas/sql-problems
 */

import type { SqlProblem, TableColumns } from './canvas-errors.js';

/** A sentence, and the parts of it to show as code. */
type Description = Extract<SqlProblem, { kind: 'other' }>;

/** A kind of message, and what to say about it. */
interface Rule {
  readonly describe: (name: string, types: string) => string;
  /** Its first group is a name to quote, if it has one, and its second a list of SQL types. */
  readonly pattern: RegExp;
}

/** A type list as the engine writes one, such as `INTEGER, DECIMAL(10,2)`. */
const TYPES = '[A-Z][A-Z0-9_ ,()[\\]]*';

const UNKNOWN_COLUMN =
  /^Binder Error: (?:Referenced column "(.+?)" (?:was )?not found|Table ".+?" does not have a column named "(.+?)"|Column "(.+?)" (?:in \w+ list not found|does not exist on (?:left|right) side))/s;

/** How a `SELECT` that parses can fail before it reads a row, most frequent first. */
const PREPARE_RULES: readonly Rule[] = [
  {
    pattern: /^Binder Error: column "(.+?)" must appear in the GROUP BY clause/is,
    describe: (name) =>
      `The column ${name} must be in GROUP BY, or inside an aggregate such as any_value().`,
  },
  {
    pattern: /^Binder Error: Ambiguous reference to column name "(.+?)"/s,
    describe: (name) =>
      `The column ${name} is in more than one table. Write its table or alias before it.`,
  },
  {
    pattern: /^Binder Error: Ambiguous reference to table "(.+?)"/s,
    describe: (name) => `The name ${name} stands for more than one table. Give each its own alias.`,
  },
  {
    pattern: /^Binder Error: Referenced table "(.+?)" not found/s,
    describe: (name) => `${name} is not a table or alias in the FROM clause.`,
  },
  {
    pattern: /^Catalog Error: [\w ]*Function with name "?(.+?)"? does not exist/s,
    describe: (name) => `There is no function ${name}.`,
  },
  {
    pattern: /^Catalog Error: Type with name "?(.+?)"? does not exist/s,
    describe: (name) => `There is no type ${name}.`,
  },
  {
    pattern: new RegExp(
      `^Binder Error: (?:No function matches the given name and argument types '|Could not choose a best candidate function for the function call ")(.+?)\\((${TYPES})\\)['"]`,
      's',
    ),
    describe: (name, types) => `${name} does not take values of these types: ${types}. Add a cast.`,
  },
  {
    pattern: new RegExp(`^Binder Error: Cannot compare values of type ()(${TYPES}?) and `, 's'),
    describe: (_, types) => `A value of type ${types} is compared with another type. Add a cast.`,
  },
  {
    pattern: /^Binder Error: WHERE clause cannot contain/,
    describe: () =>
      'WHERE cannot hold an aggregate or a window function. Use HAVING for the first and QUALIFY for the second.',
  },
  {
    pattern: /^Binder Error: aggregate function calls cannot be nested/,
    describe: () => 'An aggregate cannot be inside another. Compute the inner one in a subquery.',
  },
  {
    pattern: /^Binder Error: Window functions are not supported here/,
    describe: () => 'A window function needs an OVER clause, and belongs in the SELECT list.',
  },
  {
    pattern: /^Binder Error: Set operations can only apply/,
    describe: () => 'Both sides of a UNION, INTERSECT or EXCEPT need the same number of columns.',
  },
  {
    pattern: /^Binder Error: Subquery returns \d+ columns/,
    describe: () => 'A subquery used as a value must return one column.',
  },
  {
    pattern: /^Binder Error: ORDER term out of range/,
    describe: () => 'ORDER BY has the number of a column that the SELECT list does not have.',
  },
  {
    pattern: /^Binder Error: LIMIT\/OFFSET cannot be negative/,
    describe: () => 'LIMIT and OFFSET cannot be below 0.',
  },
  {
    pattern: /^Binder Error: Circular reference to CTE "(.+?)"/s,
    describe: (name) => `${name} refers to itself. That takes WITH RECURSIVE.`,
  },
  {
    pattern: /^(?:Conversion|Invalid Input) Error/,
    describe: () =>
      'A function rejected a constant in the SQL, such as a date part, a pattern or a format.',
  },
];

/** How a valid `SELECT` can fail on the values it reads. */
const EXECUTION_RULES: readonly Rule[] = [
  {
    pattern: /^Conversion Error: .* when casting from source column (\w+)/s,
    describe: (name) =>
      `A value in the column ${name} could not be converted to the type asked for.`,
  },
  {
    pattern: /^Conversion Error/,
    describe: () => 'A value could not be converted to the type asked for.',
  },
  {
    pattern: /^Out of Range Error/,
    describe: () =>
      'A calculation went past the range of its number type. Cast its input to DOUBLE or HUGEINT first.',
  },
  {
    pattern: /^Invalid Input Error: More than one row returned by a subquery/,
    describe: () =>
      'A subquery used as a value returned more than one row. Add an aggregate or LIMIT 1 to it.',
  },
];

/** The engine's error for SQL that isn't grammatical. */
export function describeParserError(message: string, sql: string): SqlProblem {
  const near = quotable(/at or near "(.+)"$/s.exec(message.trim())?.[1], sql);
  return near === undefined
    ? other('The SQL has a syntax error, such as a quote or a parenthesis left open.')
    : other(`The SQL has a syntax error at or near ${near}.`, near);
}

/** @param tables - The staged tables the SQL reads, whose columns are listed for an unknown one. */
export function describePrepareError(
  message: string,
  sql: string,
  tables: readonly TableColumns[],
): SqlProblem {
  const unknown = UNKNOWN_COLUMN.exec(message);
  const column = quotable(unknown?.[1] ?? unknown?.[2] ?? unknown?.[3], sql);
  if (column !== undefined) return { column, kind: 'unknown_column', tables };
  return (
    applyRules(PREPARE_RULES, message, sql) ??
    other('The SELECT is not valid in DuckDB. Remove parts of it to find the one that fails.')
  );
}

/** The engine's error for a value a valid `SELECT` met. */
export function describeExecutionError(message: string, sql: string): Description {
  return (
    applyRules(EXECUTION_RULES, message, sql) ??
    other('A function rejected one of its arguments or a value in the data.')
  );
}

function applyRules(rules: readonly Rule[], message: string, sql: string): Description | undefined {
  for (const { describe, pattern } of rules) {
    const match = pattern.exec(message);
    if (!match) continue;
    const [, name, types = ''] = match;
    const quoted = quotable(name, sql);
    // A name the caller didn't write is the engine's own, so the general sentence has to do.
    if (name && quoted === undefined) continue;
    return other(describe(quoted ?? '', types), quoted);
  }
  return;
}

/** A name from an engine message, if the caller's SQL holds it. */
function quotable(name: string | undefined, sql: string): string | undefined {
  return name && sql.toLowerCase().includes(name.toLowerCase()) ? name : undefined;
}

function other(sentence: string, literal?: string): Description {
  return { kind: 'other', literals: literal === undefined ? [] : [literal], sentence };
}
