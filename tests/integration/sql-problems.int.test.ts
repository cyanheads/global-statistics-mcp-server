/**
 * @fileoverview Tests for what a caller is told about SQL that fails: the declared reason, the part
 * to fix, and nothing the engine wrote.
 * @module tests/integration/sql-problems.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CANVAS_RECOVERY, type CanvasErrorReason } from '@/services/canvas/canvas-errors.js';
import { buildTable, numberColumn, textColumn } from '../helpers/build-table.js';
import { expectOwnSqlError, failureOf, openCanvas } from '../helpers/sql-canvas.js';
import { failOnUnhandledRejections } from '../helpers/virtual-time.js';

failOnUnhandledRejections();

// Nothing here changes a table, so the tests share these two.
const caller = openCanvas({}, afterAll).caller();
let life: string;
let gdp: string;

const LIFE_COLUMNS = 'entity, code, kind, is_former, time, year, life, source';
const GDP_COLUMNS = 'entity, code, kind, is_former, time, year, gdp';

beforeAll(async () => {
  const lifeTable = buildTable(
    [numberColumn('life'), textColumn('source')],
    [
      ['France', '2000', 79, 'secret survey'],
      ['Kenya', '2000', 52, '12'],
    ],
  );
  life = (await caller.stage(lifeTable)).name;
  gdp = (await caller.stage(buildTable([numberColumn('gdp')], [['France', '2000', 1]]))).name;
});

const withNames = (sql: string): string => sql.replaceAll('{life}', life).replaceAll('{gdp}', gdp);

/** The error of a query that must fail, once it is known to be this server's own. */
async function refusal(sql: string, reason: CanvasErrorReason) {
  const error = await failureOf(caller.query(withNames(sql)));
  expect(error.data).toMatchObject({ reason, recovery: { hint: CANVAS_RECOVERY[reason] } });
  // The engine quotes the values it stops at.
  expect(`${error.message} ${JSON.stringify(error.data)}`).not.toContain('secret');
  expectOwnSqlError(error);
  return error;
}

describe('a column that is not there', () => {
  it.each([
    ['SELECT lief FROM {life}', 'lief'],
    ['SELECT l.lief FROM {life} l', 'lief'],
    ['SELECT * EXCLUDE (lief) FROM {life}', 'lief'],
    ['SELECT "GDP per capita" FROM {life}', 'GDP per capita'],
    ['SELECT entity FROM {life} WHERE Lief > 1', 'Lief'],
    ['SELECT entity FROM {life} ORDER BY lief', 'lief'],
    ['SELECT sum(lief) FROM {life}', 'lief'],
  ])('is named, with those there are: %s', async (sql, column) => {
    const error = await refusal(sql, 'invalid_sql');
    expect(error.message).toBe(`There is no column ${column}. ${life} has ${LIFE_COLUMNS}.`);
    expect(error.data).toMatchObject({
      column,
      tables: [{ columns: LIFE_COLUMNS.split(', '), table: life }],
    });
  });

  it('is named with the columns of every table the SQL reads', async () => {
    const error = await refusal('SELECT * FROM {life} JOIN {gdp} USING (iso)', 'invalid_sql');
    expect(error.message).toContain('There is no column iso.');
    expect(error.message).toContain(`${life} has ${LIFE_COLUMNS}.`);
    expect(error.message).toContain(`${gdp} has ${GDP_COLUMNS}.`);
  });

  it('is named when there is no table either', async () => {
    const error = await refusal('SELECT life', 'invalid_sql');
    expect(error.message).toBe('There is no column life. The SQL reads no staged table.');
  });
});

describe('SQL that is not valid', () => {
  it.each([
    // Syntax
    ['SELEC 1', 'at or near SELEC'],
    ['SELECT year, FROM WHERE', 'at or near'],
    ["SELECT 'abc", 'a quote or a parenthesis left open'],
    ['SELECT (1', 'syntax error'],
    ['SELECT ?', 'Placeholders'],
    ['SELECT $1, entity FROM {life}', 'Placeholders'],
    ['SELECT 1 \0', 'null character'],
    // Names
    ['SELECT averag(life) FROM {life}', 'averag'],
    ['SELECT life::NUMBR FROM {life}', 'NUMBR'],
    ['SELECT x.life FROM {life} y', 'x is not a table or alias'],
    ['SELECT year FROM {life}, {gdp}', 'year is in more than one table'],
    ['SELECT 1 AS "a:1", 2 AS a, 3 AS a', 'a:1'],
    // Grouping and windows
    ['SELECT entity, max(life) FROM {life}', 'entity must be in GROUP BY'],
    ['SELECT entity FROM {life} WHERE max(life) > 1', 'HAVING'],
    ['SELECT max(sum(life)) FROM {life}', 'inside another'],
    ['SELECT rank() FROM {life}', 'OVER'],
    ['SELECT entity FROM {life} WHERE row_number() OVER () = 1', 'QUALIFY'],
    // Types
    ['SELECT sum(entity) FROM {life}', 'VARCHAR'],
    ['SELECT entity + life FROM {life}', 'VARCHAR, DOUBLE'],
    ['SELECT * FROM {life} WHERE entity > 5', 'VARCHAR'],
    ["SELECT date_trunc('fortnight', DATE '2020-01-01')", 'constant'],
    // Shape
    ['SELECT 1 UNION SELECT 1, 2', 'same number of columns'],
    ['SELECT (SELECT 1, 2)', 'one column'],
    ['SELECT year FROM {life} ORDER BY 9', 'ORDER BY'],
    ['SELECT * FROM {life} LIMIT -1', 'below 0'],
    ['SELECT * FROM {life} l JOIN {gdp} l USING (code)', 'its own alias'],
  ])('is explained: %s', async (sql, words) => {
    const error = await refusal(sql, 'invalid_sql');
    expect(error.message).toContain(words);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
  });

  it('is refused in general words when the engine’s are of a kind not known', async () => {
    const error = await refusal('SELECT life[1:2:3:4] FROM {life}', 'invalid_sql');
    expect(error.message).toMatch(/^The S(?:ELECT is not valid|QL has a syntax error)/);
  });
});

describe('a name the caller did not write', () => {
  it('is not repeated from the engine', async () => {
    // The engine calls LIKE by a name of its own.
    const error = await refusal('SELECT entity LIKE life FROM {life}', 'invalid_sql');
    expect(error.message).not.toContain('~~');
    expect(error.message).toBe(
      'The SELECT is not valid in DuckDB. Remove parts of it to find the one that fails.',
    );
  });
});

describe('SQL that fails on the data', () => {
  it.each([
    ['SELECT source::INTEGER FROM {life}', 'column source'],
    ['SELECT (life * 1000000000)::INTEGER FROM {life}', 'type asked for'],
    ['SELECT year * 2147483647 FROM {life}', 'range of its number type'],
    ['SELECT (SELECT life FROM {life})', 'more than one row'],
    ["SELECT strptime(entity, '%Y') FROM {life}", 'a value in the data'],
  ])('says what failed and not on which value: %s', async (sql, words) => {
    const error = await refusal(sql, 'sql_execution_error');
    expect(error.message).toContain(words);
    expect(error.message).not.toMatch(/France|Kenya/);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
  });

  it('works once the recovery is followed', async () => {
    const sql = 'SELECT entity, TRY_CAST(source AS INTEGER) n FROM {life} ORDER BY entity';
    expect(await caller.rows(withNames(sql))).toEqual([
      { entity: 'France', n: null },
      { entity: 'Kenya', n: 12 },
    ]);
  });
});

describe('a table that is not there', () => {
  it.each([
    ['SELECT * FROM df_AAAAA_BBBBB', ['df_AAAAA_BBBBB']],
    ['SELECT * FROM {life}, df_AAAAA_BBBBB', ['df_AAAAA_BBBBB']],
    ['SELECT * FROM población JOIN "two words" USING (code)', ['población', 'two words']],
    ['SELECT * FROM {life} WHERE code IN (SELECT code FROM gdp)', ['gdp']],
    ['WITH x AS (SELECT 1) SELECT * FROM y', ['y']],
  ])('is named: %s', async (sql, tables) => {
    const error = await refusal(sql, 'missing_table');
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.message).toContain(`No table named ${tables.join(', ')} is staged.`);
    expect(error.data).toMatchObject({ tables });
  });

  it('is told apart from there being none at all', async () => {
    const error = await failureOf(openCanvas().caller().query('SELECT * FROM life'));
    expect(error.data).toMatchObject({ reason: 'missing_table', tables: [] });
    expect(error.message).toMatch(/^No table is staged\./);
  });
});

describe('a query that needs too much memory', () => {
  it('fails as such, and the next one runs', async () => {
    const small = openCanvas({ memoryLimitMb: 40 }).caller();
    const { name } = await small.stage(buildTable([numberColumn('n')], [['France', '2000', 7]]));
    const error = await failureOf(
      small.query(`SELECT list(range ORDER BY hash(range)) FROM range(20000000), ${name}`),
    );
    expect(error.data).toEqual({
      reason: 'query_out_of_memory',
      recovery: { hint: CANVAS_RECOVERY.query_out_of_memory },
    });
    expect(error.code).toBe(JsonRpcErrorCode.DatabaseError);
    expectOwnSqlError(error);
    expect(await small.rows(`SELECT n FROM ${name}`)).toEqual([{ n: 7 }]);
  });
});
