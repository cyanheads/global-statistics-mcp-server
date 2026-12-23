/**
 * @fileoverview Tests for the errors only a ranking ends in: what the caller reads, that names in
 * the message can be copied, and that the message carries what the recovery refers to.
 * @module tests/services/owid/ranking-errors.test
 */

import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  changeFromRequired,
  columnNotNumeric,
  columnRequired,
  unknownRegion,
} from '@/services/owid/ranking-errors.js';
import { numberColumn } from '../../helpers/build-table.js';
import { errorResult } from '../../helpers/error-result.js';
import { readText } from '../../helpers/markdown-reader.js';

const GDP = numberColumn('gdp_*per*_capita', { title: 'GDP | per capita' });
const PEOPLE = numberColumn('people__projected', { role: 'projection', title: 'People' });

/** The error as its caller gets it, once the message is known to read the same on both surfaces. */
async function shown(error: McpError) {
  const { error: structured, text } = await errorResult(error);
  expect(readText(text)).toContain(structured.message);
  return { ...structured, text };
}

/** `data` without the parts that every declared error has. */
const fields = ({ data = {} }: { data?: Record<string, unknown> }) => {
  const { reason: _, recovery: __, ...rest } = data;
  return rest;
};

it('changeFromRequired names the ranking that was asked for', async () => {
  const error = await shown(changeFromRequired('percent_change'));
  expect(error).toMatchObject({
    code: JsonRpcErrorCode.ValidationError,
    data: {
      reason: 'change_from_required',
      recovery: {
        hint: 'Pass change_from with the earlier time to measure from, or set rank_by to value.',
      },
    },
    message:
      'rank_by percent_change needs an earlier time to measure change from, and change_from is not set.',
  });
  expect(fields(error)).toEqual({ rankBy: 'percent_change' });
});

it('columnRequired lists each column with its title, and says which are projected', async () => {
  const error = await shown(columnRequired('some-chart', [GDP, PEOPLE]));
  expect(error).toMatchObject({
    code: JsonRpcErrorCode.ValidationError,
    data: {
      reason: 'column_required',
      recovery: { hint: 'Pass one of the column names in this message as column.' },
    },
    message:
      'some-chart has several numeric columns: gdp_*per*_capita (GDP | per capita), people__projected (People, projected).',
  });
  expect(fields(error)).toEqual({
    columns: ['gdp_*per*_capita', 'people__projected'],
    dataset: 'some-chart',
  });
});

describe('columnNotNumeric', () => {
  it('names the text column and the numeric ones there are', async () => {
    const error = await shown(columnNotNumeric('some-chart', 'regime', [GDP]));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'column_not_numeric',
        recovery: {
          hint: 'Choose a numeric column, or read the categories with globalstats_get_data. A category that only labels each entity, such as its region, needs a column with values beside it in columns.',
        },
      },
      message:
        'The column regime of some-chart holds text, which has no order to rank by. Its numeric columns: gdp_*per*_capita (GDP | per capita).',
    });
    expect(fields(error)).toEqual({
      column: 'regime',
      columns: ['gdp_*per*_capita'],
      dataset: 'some-chart',
    });
  });

  it('says so when the dataset has no numeric column to choose', async () => {
    const error = await shown(columnNotNumeric('some-chart', undefined, []));
    expect(error.message).toBe(
      'some-chart holds text categories, which have no order to rank by. The dataset has no numeric column.',
    );
    expect(fields(error)).toEqual({ columns: [], dataset: 'some-chart' });
  });
});

describe('unknownRegion', () => {
  const suggestionsFor = async (input: string) => {
    const error = await shown(unknownRegion(input));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: {
        input,
        reason: 'unknown_region',
        recovery: {
          hint: 'Use a region name suggested in this message, such as Africa, European Union (27) or High-income countries. For a group that is not a listed region, such as the G7, leave within out and name its members in entities: positions gives the value and rank of each.',
        },
      },
    });
    const suggestions = error.data?.suggestions as string[];
    expect(error.message).toContain(`: ${suggestions.join(', ')}.`);
    return { message: error.message, suggestions };
  };

  it('suggests regions spelled like the input', async () => {
    const { message, suggestions } = await suggestionsFor('Afrika');
    expect(message).toBe('"Afrika" is not the full name of a region. Similar regions: Africa.');
    expect(suggestions).toEqual(['Africa']);
  });

  it('suggests every definition of one that only lacks who defined it', async () => {
    const { message, suggestions } = await suggestionsFor('sub-saharan africa');
    expect(message).toContain('is not the full name of a region. By who defined it: ');
    // Maddison’s is spelled without the first hyphen, so it is another name.
    expect([...suggestions].sort()).toEqual([
      'Sub-Saharan Africa (FAO)',
      'Sub-Saharan Africa (IHME GBD)',
      'Sub-Saharan Africa (ILO)',
      'Sub-Saharan Africa (Pew)',
      'Sub-Saharan Africa (UN M49)',
      'Sub-Saharan Africa (UN SDG)',
      'Sub-Saharan Africa (WB)',
      'Sub-Saharan Africa (WID)',
    ]);
  });

  it('says that a country is no region', async () => {
    const { message } = await suggestionsFor('FRA');
    expect(message).toMatch(/^France is not a region with countries in it\. /);
  });

  it('suggests continents and income groups when nothing is like the input', async () => {
    const { message, suggestions } = await suggestionsFor('qqqqq');
    expect(message).toContain('"qqqqq" is not the full name of a region. Some regions: ');
    expect([...suggestions].sort()).toEqual([
      ...['Africa', 'Asia', 'Europe', 'High-income countries', 'Low-income countries'],
      ...['Lower-middle-income countries', 'North America', 'Oceania', 'South America'],
      'Upper-middle-income countries',
    ]);
  });
});
