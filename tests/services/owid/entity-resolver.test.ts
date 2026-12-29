/**
 * @fileoverview Tests for matching the places a caller names to a dataset's entities, and for what a
 * miss suggests.
 * @module tests/services/owid/entity-resolver.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import regionsFile from '@/services/owid/data/regions.json' with { type: 'json' };
import { type ColumnSpec, TableBuilder } from '@/services/owid/data-table.js';
import {
  type NamedEntity,
  resolveEntities,
  suggestNames,
} from '@/services/owid/entity-resolver.js';

/** Entities as a chart's CSV has them, with its blank codes left out. */
const ENTITIES: readonly NamedEntity[] = [
  { name: 'Africa (EI)' },
  { code: 'COD', name: 'Democratic Republic of Congo' },
  { code: 'CIV', name: "Cote d'Ivoire" },
  { code: 'CZE', name: 'Czechia' },
  { code: 'FRA', name: 'France' },
  { name: 'Less developed regions, excluding China' },
  { code: 'FSM', name: 'Micronesia (country)' },
  { name: 'Micronesia (UN M49)' },
  { code: 'NGA', name: 'Nigeria' },
  { code: 'GBR', name: 'United Kingdom' },
  { code: 'USA', name: 'United States' },
  { code: 'MADDISON_WO', name: 'Western offshoots (Maddison)' },
  { code: 'OWID_WRL', name: 'World' },
];

it('suggests a name with two letters swapped and one missing', () => {
  expect(suggestNames('Untied Sates', ['United States', 'United Kingdom', 'France'])).toEqual([
    'United States',
  ]);
});

const named = (...names: string[]): NamedEntity[] => names.map((name) => ({ name }));

/** The one entity an input resolves to, by name. */
function match(input: string, entities = ENTITIES): string | undefined {
  const { matches } = resolveEntities([input], entities);
  return matches.length === 1 ? entities[matches[0]?.entityIndex ?? -1]?.name : undefined;
}

function miss(input: string, entities = ENTITIES) {
  const { matches, misses } = resolveEntities([input], entities);
  expect(matches).toEqual([]);
  return misses[0];
}

describe('matching', () => {
  it.each([
    ['France', 'France'],
    ['  france ', 'France'],
    ['UNITED   STATES', 'United States'],
    ['Côte d’Ivoire', "Cote d'Ivoire"],
    ['less developed regions, excluding china', 'Less developed regions, excluding China'],
    ['Africa (EI)', 'Africa (EI)'],
    ['Fr\u00adance', 'France'],
  ])('by name: %j', (input, name) => {
    expect(match(input)).toBe(name);
  });

  it('by name whichever side has the unusual dash or an invisible character', () => {
    const entities = named('Guinea-Bissau', '1.5x/year between 1950\u20132010', 'Swe\u200bden');
    expect(match('Guinea\u2013Bissau', entities)).toBe('Guinea-Bissau');
    expect(match('1.5x/year between 1950-2010', entities)).toBe('1.5x/year between 1950\u20132010');
    expect(match('Sweden', entities)).toBe('Swe\u200bden');
  });

  it('by the exact name of two that only the kind of dash tells apart', () => {
    const entities = named('1950-2010', '1950\u20132010');
    expect(match('1950-2010', entities)).toBe('1950-2010');
    expect(match('1950\u20132010', entities)).toBe('1950\u20132010');
    expect(miss('1950\u20142010', entities)).toMatchObject({
      reason: 'unknown',
      suggestions: ['1950-2010', '1950\u20132010'],
    });
  });

  it.each([
    ['FRA', 'France'],
    ['fra', 'France'],
    ['OWID_WRL', 'World'],
    ['MADDISON_WO', 'Western offshoots (Maddison)'],
    // The CSV leaves this code blank and the regions table has it.
    ['EI_AFR', 'Africa (EI)'],
  ])('by code: %s', (input, name) => {
    expect(match(input)).toBe(name);
  });

  it.each([
    ['FR', 'France'],
    ['gb', 'United Kingdom'],
    ['UK', 'United Kingdom'],
    ['Ivory Coast', "Cote d'Ivoire"],
    ['Czech Republic', 'Czechia'],
    ['DR Congo', 'Democratic Republic of Congo'],
    ['Congo (the Democratic Republic of the)', 'Democratic Republic of Congo'],
    ['Congo, The Democratic Republic of the', 'Democratic Republic of Congo'],
    ['United Kingdom of Great Britain and Northern Ireland (the)', 'United Kingdom'],
    ['United States of America (the)', 'United States'],
    ['Micronesia, Federated States of', 'Micronesia (country)'],
  ])('through the regions table: %s', (input, name) => {
    expect(match(input)).toBe(name);
  });

  it('matches promoted alias entities by current name or code and keeps colliding datasets unambiguous', () => {
    const col: ColumnSpec = {
      annotations: [],
      name: 'v',
      role: 'observation',
      title: 'v',
      valueType: 'number',
    };
    const food = new TableBuilder('year', [col]);
    food.entityIndex('Swaziland', '');
    food.entityIndex('Timor-Leste', '');
    const foodResult = food.finish();
    if (!foodResult.ok) throw new Error('expected ok');
    expect(match('Eswatini', foodResult.table.entities)).toBe('Swaziland');
    expect(match('SWZ', foodResult.table.entities)).toBe('Swaziland');
    expect(match('East Timor', foodResult.table.entities)).toBe('Timor-Leste');
    expect(match('TLS', foodResult.table.entities)).toBe('Timor-Leste');

    const colliding = new TableBuilder('year', [col]);
    colliding.entityIndex('Macedonia', '');
    colliding.entityIndex('North Macedonia', 'MKD');
    const collidingResult = colliding.finish();
    if (!collidingResult.ok) throw new Error('expected ok');
    expect(match('MKD', collidingResult.table.entities)).toBe('North Macedonia');
    expect(match('North Macedonia', collidingResult.table.entities)).toBe('North Macedonia');
    expect(match('Macedonia', collidingResult.table.entities)).toBe('Macedonia');
  });

  it('prefers a name written exactly over one that differs in case', () => {
    const entities = named('Total', 'total');
    expect(match('total', entities)).toBe('total');
    expect(match('Total', entities)).toBe('Total');
  });

  it('prefers a name over a code', () => {
    const entities = [
      { code: 'CHN', name: 'China' },
      { code: 'X', name: 'CHN' },
    ];
    expect(match('chn', entities)).toBe('CHN');
  });

  it('returns each entity once, for its first input, in input order', () => {
    const inputs = ['World', 'France', 'FRA', 'fr', 'world'];
    expect(resolveEntities(inputs, ENTITIES)).toEqual({
      matches: [
        { entityIndex: 12, input: 'World', kind: 'match' },
        { entityIndex: 4, input: 'France', kind: 'match' },
      ],
      misses: [],
    });
  });

  it.each(['name', 'code', 'shortName', 'isoAlpha2'])(
    'finds every place in the regions table by its %s',
    (field) => {
      const regions: readonly (NamedEntity & Record<string, unknown>)[] = regionsFile.regions;
      expect(regions).toHaveLength(493);
      const holders = regions.flatMap((region, entityIndex) => {
        const input = region[field];
        return typeof input === 'string' ? [{ entityIndex, input }] : [];
      });
      expect(holders.length).toBeGreaterThan(0);
      const { matches, misses } = resolveEntities(
        holders.map(({ input }) => input),
        regions,
      );
      expect(misses).toEqual([]);
      expect(matches.map(({ entityIndex, input }) => ({ entityIndex, input }))).toEqual(holders);
    },
  );

  it.each(['Frence', 'Nigeri', 'Niger', 'Unite States', 'Wor1d', 'Czechi', 'Congo'])(
    'never matches %s, which is only close',
    (input) => {
      expect(resolveEntities([input], ENTITIES).matches).toEqual([]);
    },
  );
});

describe('misses', () => {
  it('says when the table knows the place and the dataset lacks it', () => {
    expect(miss('Kosovo')).toEqual({
      input: 'Kosovo',
      kind: 'miss',
      reason: 'not_in_dataset',
      suggestions: [],
    });
    expect(miss('DE')).toMatchObject({ reason: 'not_in_dataset' });
  });

  it('suggests Nigeria for Niger without choosing it', () => {
    expect(miss('Niger')).toEqual({
      input: 'Niger',
      kind: 'miss',
      reason: 'not_in_dataset',
      suggestions: ['Nigeria'],
    });
  });

  it('suggests both entities behind a name that lacks its qualifier', () => {
    const missed = miss('Micronesia');
    expect(missed?.reason).toBe('unknown');
    expect([...(missed?.suggestions ?? [])].sort()).toEqual([
      'Micronesia (UN M49)',
      'Micronesia (country)',
    ]);
  });

  it('leaves the choice to the caller when an input fits two entities equally', () => {
    const entities = named("Cote d'Ivoire", 'Côte d’Ivoire', 'France');
    expect(miss("COTE D'IVOIRE", entities)).toEqual({
      input: "COTE D'IVOIRE",
      kind: 'miss',
      reason: 'unknown',
      suggestions: ["Cote d'Ivoire", 'Côte d’Ivoire'],
    });
  });

  it('leaves the choice to the caller when a code fits two entities', () => {
    const entities = [
      { code: 'GEO', name: 'Georgia' },
      { code: 'GEO', name: 'Georgia (state)' },
    ];
    expect(miss('geo', entities)).toMatchObject({
      reason: 'unknown',
      suggestions: ['Georgia', 'Georgia (state)'],
    });
  });

  it('repeats the input as it was given, dash and all', () => {
    expect(miss('Guinea\u2013Bissau')).toMatchObject({
      input: 'Guinea\u2013Bissau',
      reason: 'not_in_dataset',
    });
    expect(miss('Atlan\u00adtis\u2013North')).toMatchObject({
      input: 'Atlan\u00adtis\u2013North',
      reason: 'unknown',
    });
  });

  it('reports each miss once, beside the matches', () => {
    const { matches, misses } = resolveEntities(['Atlantis', 'France', 'ATLANTIS '], ENTITIES);
    expect(matches).toHaveLength(1);
    expect(misses).toEqual([
      { input: 'Atlantis', kind: 'miss', reason: 'unknown', suggestions: [] },
    ]);
  });

  it.each(['', '   ', '\u200b', '__proto__', 'constructor'])('misses on %j', (input) => {
    expect(miss(input)).toMatchObject({ reason: 'unknown', suggestions: [] });
  });

  it('does not match a blank input to an entity that has no code', () => {
    expect(resolveEntities([''], [{ code: '', name: 'Shipping' }]).matches).toEqual([]);
  });
});

it('suggests by the name of a place it knows, not by the letters of its code', () => {
  const entities = [{ code: 'PER', name: 'Peru' }, { name: 'European Union (28)' }];
  expect(resolveEntities(['EU'], entities).misses).toEqual([
    {
      input: 'EU',
      kind: 'miss',
      reason: 'not_in_dataset',
      suggestions: ['European Union (28)'],
    },
  ]);
});

describe('suggestNames', () => {
  it('puts the closest spelling first', () => {
    expect(suggestNames('Irann', ['Iraq', 'Iran', 'France'])).toEqual(['Iran', 'Iraq']);
  });

  it('allows two edits and no more', () => {
    expect(suggestNames('Frnc', ['France'])).toEqual(['France']);
    expect(suggestNames('Frn', ['France'])).toEqual([]);
    expect(suggestNames('Xrxncx', ['France'])).toEqual([]);
  });

  it('puts the Koreas ahead of the other republics for "Republic of Korea"', () => {
    const suggestions = suggestNames('Republic of Korea', [
      'Central African Republic',
      'Democratic Republic of Congo',
      'Dominican Republic',
      'France',
      'North Korea',
      'South Korea',
    ]);
    expect(suggestions.slice(0, 2)).toEqual(['North Korea', 'South Korea']);
    expect(suggestions).not.toContain('France');
  });

  it('does not count a filler word as shared', () => {
    expect(suggestNames('Isle of the Sun', ['Bank of the Lake', 'Trinidad and Tobago'])).toEqual(
      [],
    );
  });

  it('stops at five', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((letter) => `Group ${letter}`);
    expect(suggestNames('Group', names)).toEqual(names.slice(0, 5));
  });

  it('only ever suggests names it was given, each once', async () => {
    const names = ENTITIES.map(({ name }) => name);
    await fc.assert(
      fc.property(fc.string({ maxLength: 20 }), (input) => {
        const suggestions = suggestNames(input, names);
        expect(suggestions.length).toBeLessThanOrEqual(5);
        expect(new Set(suggestions).size).toBe(suggestions.length);
        for (const name of suggestions) expect(names).toContain(name);
      }),
    );
  });
});
