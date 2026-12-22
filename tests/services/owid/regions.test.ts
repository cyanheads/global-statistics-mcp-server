/**
 * @fileoverview Tests for the regions table's lookups. Expected members and counts come from the
 * published `regions.csv`, read separately from the module.
 * @module tests/services/owid/regions.test
 */

import { describe, expect, it } from 'vitest';
import {
  currentCountries,
  findRegion,
  kindOf,
  lookUpPlace,
  memberCountries,
  normalizeName,
  type Region,
  regionGroups,
} from '@/services/owid/regions.js';

function region(name: string): Region {
  const found = findRegion(name);
  if (!found) throw new Error(`The table should list ${name}`);
  return found;
}

const codesIn = (name: string): string[] => memberCountries(region(name)).map(({ code }) => code);

describe('normalizeName', () => {
  it.each([
    ['Côte d’Ivoire', "cote d'ivoire"],
    ["COTE D'IVOIRE", "cote d'ivoire"],
    ['  United   States ', 'united states'],
    ['São Tomé and Príncipe', 'sao tome and principe'],
    ['Curaçao', 'curacao'],
    ['Micronesia (country)', 'micronesia (country)'],
  ])('compares %j as %j', (name, normalized) => {
    expect(normalizeName(name)).toBe(normalized);
  });

  it('keeps qualifiers apart, because they name different entities', () => {
    expect(normalizeName('Africa (EI)')).not.toBe(normalizeName('Africa'));
    expect(normalizeName('Guinea-Bissau')).not.toBe(normalizeName('Guinea Bissau'));
  });
});

describe('kindOf', () => {
  it.each([
    ['France', 'country'],
    ['Kosovo', 'country'],
    ['Aruba', 'country'],
    ['USSR', 'country'],
    ['World', 'aggregate'],
    ['Africa', 'aggregate'],
    ['High-income countries', 'aggregate'],
    ['Africa (EI)', 'aggregate'],
    ['Somaliland', 'other'],
    ['Antarctica', 'other'],
    ['Less developed regions, excluding China', 'other'],
    ['International shipping', 'other'],
    ['Alabama', 'other'],
  ])('calls %s a %s', (name, kind) => {
    expect(kindOf(findRegion(name))).toBe(kind);
  });
});

describe('findRegion', () => {
  it('goes by code first', () => {
    expect(findRegion('Some other spelling', 'FRA')?.name).toBe('France');
    expect(findRegion('Congo', 'COD')?.name).toBe('Democratic Republic of Congo');
  });

  it('goes by name when the code is missing or not in the table', () => {
    // The CSV leaves the code of Africa (EI) blank.
    expect(findRegion('Africa (EI)')?.code).toBe('EI_AFR');
    expect(findRegion('France', 'XYZ')?.code).toBe('FRA');
  });

  it('gives the US state of Georgia the country record, which shares its code', () => {
    expect(findRegion('Georgia', 'GEO')).toMatchObject({ code: 'GEO', type: 'country' });
  });

  it('does not take a code for a name', () => {
    expect(findRegion('FRA')).toBeUndefined();
    expect(findRegion('UK')).toBeUndefined();
  });

  it.each(['constructor', '__proto__', 'toString'])('finds nothing under %s', (name) => {
    expect(findRegion(name, name)).toBeUndefined();
  });
});

describe('lookUpPlace', () => {
  it.each([
    ['FRA', 'France'],
    ['fr', 'France'],
    ['france', 'France'],
    ['OWID_KOS', 'Kosovo'],
    ['DR Congo', 'Democratic Republic of Congo'],
    ['Turks and Caicos', 'Turks and Caicos Islands'],
    ['Côte d’Ivoire', "Cote d'Ivoire"],
    ['UK', 'United Kingdom'],
    ['UAE', 'United Arab Emirates'],
    ['EU', 'European Union (27)'],
    ['Czech Republic', 'Czechia'],
    ['Swaziland', 'Eswatini'],
    ['Macedonia', 'North Macedonia'],
    ['Burma', 'Myanmar'],
    ['Ivory Coast', "Cote d'Ivoire"],
    ['Cape Verde', 'Cape Verde'],
  ])('reads %s as %s', (text, name) => {
    expect(lookUpPlace(text)?.name).toBe(name);
  });

  // As the UN, ISO 3166 and the World Bank write them, with the short forms people use.
  it.each([
    [
      'COD',
      'Democratic Republic of the Congo; Congo, Dem. Rep.; DRC; Congo (Democratic Republic of the)',
    ],
    ['COG', 'Republic of the Congo; Congo, Rep.; Congo-Brazzaville'],
    ['CIV', "Ivory Coast; Côte d'Ivoire"],
    ['CPV', 'Cabo Verde'],
    ['EGY', 'Egypt, Arab Rep.'],
    ['FSM', 'Micronesia (Federated States of); Micronesia, Fed. Sts.'],
    ['GBR', 'United Kingdom of Great Britain and Northern Ireland; Great Britain; U.K.'],
    ['GMB', 'The Gambia; Gambia, The'],
    ['HKG', 'China, Hong Kong SAR; Hong Kong SAR, China'],
    ['IRN', 'Iran (Islamic Republic of); Iran, Islamic Rep.'],
    ['KOR', 'Republic of Korea; Korea, Rep.'],
    ['LAO', "Lao People's Democratic Republic; Lao PDR"],
    ['LCA', 'St. Lucia; St Lucia'],
    ['MDA', 'Republic of Moldova'],
    ['NLD', 'The Netherlands; Netherlands (Kingdom of the)'],
    ['OWID_KOS', 'XKX; XK'],
    ['OWID_USS', 'Soviet Union'],
    ['PRK', "Democratic People's Republic of Korea; Korea, Dem. People's Rep.; DPRK"],
    ['PSE', 'State of Palestine; West Bank and Gaza'],
    ['RUS', 'Russian Federation'],
    ['SVK', 'Slovak Republic'],
    ['SYR', 'Syrian Arab Republic'],
    ['TLS', 'Timor-Leste; Timor Leste'],
    ['TTO', 'Trinidad & Tobago'],
    ['TUR', 'Türkiye; Turkiye'],
    ['TZA', 'United Republic of Tanzania'],
    ['USA', 'United States of America; U.S.; U.S.A.; The United States'],
    ['VEN', 'Venezuela (Bolivarian Republic of); Venezuela, RB'],
    ['VIR', 'Virgin Islands (U.S.); US Virgin Islands'],
    ['VNM', 'Viet Nam'],
    ['OWID_EU27', 'European Union; EU-27'],
  ])('knows %s by its official names and short forms: %s', (code, names) => {
    for (const name of names.split('; ')) expect(lookUpPlace(name)?.code, name).toBe(code);
  });

  it.each(['Micronesia', 'Korea', 'Virgin Islands', 'America', 'Union', 'The', '.'])(
    'does not guess at a name that several places could have: %s',
    (name) => {
      expect(lookUpPlace(name)).toBeUndefined();
    },
  );

  it('reads "St" as the ISO code it is, not as the start of a "Saint"', () => {
    expect(lookUpPlace('St')?.code).toBe('STP');
  });
});

describe('memberCountries', () => {
  it("lists the European Union's 27 members", () => {
    expect(codesIn('European Union (27)').join(' ')).toBe(
      'AUT BEL BGR CYP CZE DEU DNK ESP EST FIN FRA GRC HRV HUN IRL ITA LTU LUX LVA MLT NLD POL PRT ROU SVK SVN SWE',
    );
  });

  it('opens the continents that World lists', () => {
    const world = codesIn('World');
    expect(world).toHaveLength(272);
    expect(world).toEqual(expect.arrayContaining(['FRA', 'KEN', 'JPN', 'BRA', 'USA', 'AUS']));
  });

  it('opens an aggregate inside an income group', () => {
    // The group lists the Channel Islands (OWID_CIS), which hold Guernsey and Jersey.
    expect(region('High-income countries').members).toContain('OWID_CIS');
    const codes = codesIn('High-income countries');
    expect(codes).toEqual(expect.arrayContaining(['GGY', 'JEY']));
    expect(codes).not.toContain('OWID_CIS');
    expect(codes).toHaveLength(90);
  });

  it('leaves out places of kind other', () => {
    expect(region('Africa').members).toEqual(expect.arrayContaining(['OWID_SML', 'OWID_ZAN']));
    const codes = codesIn('Africa');
    expect(codes).not.toContain('OWID_SML');
    expect(codes).not.toContain('OWID_ZAN');
    expect(codes).toHaveLength(61);
  });

  it('keeps former states', () => {
    expect(codesIn('Europe')).toEqual(expect.arrayContaining(['OWID_USS', 'OWID_CZS']));
  });

  it('is empty for a country', () => {
    expect(memberCountries(region('France'))).toEqual([]);
  });
});

describe('the bundled lists', () => {
  it('counts 248 current countries, without the 28 former states', () => {
    const codes = currentCountries.map(({ code }) => code);
    expect(codes).toHaveLength(276 - 28);
    expect(codes).toEqual(expect.arrayContaining(['FRA', 'OWID_KOS', 'ABW']));
    expect(codes).not.toContain('OWID_USS');
    expect(codes).not.toContain('OWID_SML');
  });

  it('offers only regions with members as groups', () => {
    const names = regionGroups.map(({ name }) => name);
    expect(names).toEqual(
      expect.arrayContaining(['World', 'Africa', 'Low-income countries', 'European Union (27)']),
    );
    expect(names).not.toContain('France');
    for (const group of regionGroups) expect(memberCountries(group).length).toBeGreaterThan(0);
  });
});
