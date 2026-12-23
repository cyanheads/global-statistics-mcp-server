/**
 * @fileoverview Tests that a column named with any word of SQL can still be read without quotes.
 * @module tests/integration/column-names.int.test
 */

import { assertValidIdentifier } from '@cyanheads/mcp-ts-core/canvas';
import { DuckDBInstance } from '@duckdb/node-api';
import { describe, expect, it } from 'vitest';
import { sqlNamesFor } from '@/services/canvas/column-names.js';
import { buildTable, numberColumn } from '../helpers/build-table.js';
import { openCanvas } from '../helpers/sql-canvas.js';

const FIXED = ['entity', 'code', 'kind', 'is_former', 'time', 'year', 'period_start'];

const nameFor = (name: string) => sqlNamesFor([name], FIXED)[0];

describe('a word that means something in SQL', () => {
  /** Every keyword of the engine that is installed. */
  async function readKeywords(): Promise<string[]> {
    const engine = await DuckDBInstance.create(':memory:');
    const connection = await engine.connect();
    const reader = await connection.runAndReadAll('SELECT keyword_name FROM duckdb_keywords()');
    const keywords = reader.getRows().map(([name]) => String(name));
    connection.closeSync();
    engine.closeSync();
    return [...new Set(keywords)];
  }

  /** Whether the canvas takes a column of this name at all. */
  function isTaken(name: string): boolean {
    try {
      assertValidIdentifier(name, 'column');
      return true;
    } catch {
      return false;
    }
  }

  it('never makes a column the canvas refuses', async () => {
    const keywords = await readKeywords();
    expect(keywords).toEqual(expect.arrayContaining(['order', 'recursive', 'right', 'select']));
    const refused = sqlNamesFor(keywords, FIXED).filter((name) => !isTaken(name));
    expect(refused).toEqual([]);
  });

  it('makes a column the engine reads without quotes', async () => {
    const names = [...(await readKeywords()), '2020', 'GDP per capita', 'pg_class', 'Year'];
    const usable = names.filter((name) => isTaken(nameFor(name) ?? ''));
    expect(usable.length).toBeGreaterThan(400);
    const caller = openCanvas().caller();
    const staged = await caller.stage(
      buildTable(
        usable.map((name) => numberColumn(name)),
        [['France', '2000', ...usable.keys()]],
      ),
    );
    const columns = staged.columns.map(({ column }) => column);
    const [row] = await caller.rows(`SELECT ${columns.join(', ')} FROM ${staged.name}`);
    expect(row).toEqual(Object.fromEntries(columns.map((column, index) => [column, index])));
  });
});
