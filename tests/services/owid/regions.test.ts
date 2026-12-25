/**
 * @fileoverview Tests for the regions table's lookups. Expected members and counts come from the
 * published `regions.csv`, read separately from the module.
 * @module tests/services/owid/regions.test
 */

import { describe, expect, it } from 'vitest';
import countryGroups from '@/services/owid/data/country-groups.json' with { type: 'json' };
import regionsFile from '@/services/owid/data/regions.json' with { type: 'json' };
import {
  currentCountries,
  findGroupName,
  findPlaces,
  findRegion,
  findRegions,
  isAboutCountries,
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

  it.each([...['2010', '2011', '2012', '2013', '2014', '2015', '2212', 'fe58', 'fe63', 'ff0d']])(
    'reads the dash U+%s as a hyphen',
    (hex) => {
      const dash = String.fromCodePoint(Number.parseInt(hex, 16));
      expect(normalizeName(`Guinea${dash}Bissau`)).toBe('guinea-bissau');
    },
  );

  it.each(['00ad', '200b', '200d', '200e', '2060', 'feff'])(
    'passes over the invisible U+%s',
    (hex) => {
      const invisible = String.fromCodePoint(Number.parseInt(hex, 16));
      expect(normalizeName(`${invisible}Swe${invisible}den${invisible}`)).toBe('sweden');
    },
  );

  it('evens out every kind of difference at once', () => {
    expect(normalizeName(' CÔTE\u00a0 d\u2019Iv\u00adoire\u2013X\u200b ')).toBe("cote d'ivoire-x");
  });

  it('keeps qualifiers apart, because they name different entities', () => {
    expect(normalizeName('Africa (EI)')).not.toBe(normalizeName('Africa'));
    expect(normalizeName('Guinea-Bissau')).not.toBe(normalizeName('Guinea Bissau'));
    expect(normalizeName('Guinea\u2013Bissau')).not.toBe(normalizeName('Guinea Bissau'));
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
    ['International shipping', 'other'],
    ['Alabama', 'other'],
    ['Scotland', 'other'],
  ])('calls %s a %s', (name, kind) => {
    expect(kindOf(findRegion(name), name)).toBe(kind);
  });

  it.each([
    'Less developed regions, excluding China',
    'Sub-Saharan Africa',
    'Sub-Saharan Africa (SDG)',
    'Middle East & North Africa (WB)',
    'World (excluding India)',
    'OECD average',
    'China (FAO)',
    // As its dataset has them, and as anyone would write them.
    'Eastern  Mediterranean',
    'Developing - Africa ',
    'Developing - Africa',
    ' least DEVELOPED\u00a0 countries ',
    'Sub\u2013Saharan Afr\u00edca',
  ])('calls %j an aggregate, which the table lacks', (name) => {
    expect(findRegion(name)).toBeUndefined();
    expect(kindOf(findRegion(name), name)).toBe('aggregate');
  });

  it.each([
    ['a remainder', 'Rest of World'],
    ['countries that a grouping leaves over', 'No income group available'],
    ['a name that reefs have too', 'Caribbean'],
    ['aid to no one country', 'Africa, regional (OECD)'],
    ['a name with two meanings', 'Micronesia'],
    ['a stand-in for two countries', 'Belgium-Luxembourg (FAO)'],
    ['a fishing area', 'Eastern Central Atlantic (FAO)'],
    ['an organization', 'World Health Organization (WHO)'],
    ['an ending that regions have', 'Atlantis (WB)'],
    ['part of a listed name', 'Developed'],
    ['a listed name without its hyphen', 'Sub Saharan Africa'],
  ])('leaves %s as other: %s', (_, name) => {
    expect(kindOf(findRegion(name), name)).toBe('other');
  });

  it('goes by the record when the table has one, whatever the name', () => {
    expect(kindOf(region('Somaliland'), 'OECD average')).toBe('other');
    expect(kindOf(region('France'), 'OECD average')).toBe('country');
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

  it.each([
    'Swaziland',
    'Timor-Leste',
    'Macedonia',
    'Republic of the Congo',
    'Macau',
    'Cabo Verde',
    'UAE',
    'DRC',
    'XK',
    'XKX',
    'DPRK',
    'EU',
    'EU27',
    'EU-27',
    'European Union',
    'Global',
    'OECD',
    'Cod',
    'PS',
    'Micronesia',
  ])('stays canonical-only and does not match alias or ambiguous name %j', (name) => {
    expect(findRegion(name)).toBeUndefined();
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
    ['Guinea\u2013Bissau', 'Guinea-Bissau'],
    ['High\u2011income countries', 'High-income countries'],
    ['Timor\u2212Leste', 'East Timor'],
    ['OWID\u200b_WRL', 'World'],
    ['F\u00adRA', 'France'],
  ])('reads %j as %s', (text, name) => {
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

  it('knows no group whose members the table does not have', () => {
    expect(lookUpPlace('Least developed countries')).toBeUndefined();
    expect(lookUpPlace('Sub-Saharan Africa')).toBeUndefined();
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

  it('preserves every regions.json code, name, shortName, and isoAlpha2 lookup', () => {
    expect(regionsFile.regions).toHaveLength(493);
    for (const entry of regionsFile.regions) {
      expect(lookUpPlace(entry.code)?.code, `code ${entry.code}`).toBe(entry.code);
      expect(lookUpPlace(entry.name)?.code, `name ${entry.name}`).toBe(entry.code);
      if ('shortName' in entry && typeof entry.shortName === 'string') {
        expect(lookUpPlace(entry.shortName)?.code, `shortName ${entry.shortName}`).toBe(entry.code);
      }
      if ('isoAlpha2' in entry && typeof entry.isoAlpha2 === 'string') {
        expect(lookUpPlace(entry.isoAlpha2)?.code, `isoAlpha2 ${entry.isoAlpha2}`).toBe(entry.code);
      }
    }
  });

  it('preserves every country-groups.json lookup result unchanged', () => {
    expect(countryGroups).toHaveLength(508);
    const matched = countryGroups.flatMap((name) => {
      const found = lookUpPlace(name);
      return found ? [[name, found.code] as const] : [];
    });
    expect(matched).toEqual([
      ['East Asia & Pacific (WB)', 'WB_EAP'],
      ['EU', 'OWID_EU27'],
      ['EU-27', 'OWID_EU27'],
      ['Europe & Central Asia (WB)', 'WB_ECA'],
      ['European Union', 'OWID_EU27'],
      ['Global', 'OWID_WRL'],
      ['Latin America & Caribbean (WB)', 'WB_LAC'],
      ['OECD', 'OECD_MEMBERS'],
    ]);
  });

  it.each([
    ['Africa (WHO)', 'WHO_AFR'],
    ['European Union (27)', 'OWID_EU27'],
    ['Micronesia (country)', 'FSM'],
    ['Africa (EI)', 'EI_AFR'],
    ['St', 'STP'],
  ])('preserves qualified and special lookups: %j -> %s', (input, code) => {
    expect(lookUpPlace(input)?.code).toBe(code);
  });

  it.each([
    'World, ILO-IPEC',
    'Less developed regions, excluding China',
    'Republic of Kenya',
    '(the)',
    'The (the)',
    ',',
    'Micronesia (the)',
    'Iran, Islamic Republic of, extra',
    'Korea, Republic of, 2020',
    'A, B, C',
  ])('does not match non-country qualifiers, multi-comma strings, or empty shells: %j', (input) => {
    expect(lookUpPlace(input)).toBeUndefined();
  });

  it('resolves all 249 ISO 3166-1 English short names (OBP and comma-inverted forms) to exact alpha-3 codes', () => {
    const isoOverrides: Record<string, readonly string[]> = {
      ALA: ['Åland Islands'],
      ARE: ['United Arab Emirates (the)'],
      ATF: ['French Southern Territories (the)'],
      BES: ['Bonaire, Sint Eustatius and Saba'],
      BHS: ['Bahamas (the)'],
      BLM: ['Saint Barthélemy'],
      BOL: ['Bolivia (Plurinational State of)', 'Bolivia, Plurinational State of'],
      BRN: ['Brunei Darussalam'],
      CAF: ['Central African Republic (the)'],
      CCK: ['Cocos (Keeling) Islands (the)'],
      CIV: ["Côte d'Ivoire"],
      COD: [
        'Congo (the Democratic Republic of the)',
        'Congo, The Democratic Republic of the',
        'Congo, Democratic Republic of the',
      ],
      COG: ['Congo (the)'],
      COK: ['Cook Islands (the)'],
      COM: ['Comoros (the)'],
      CPV: ['Cabo Verde'],
      CUW: ['Curaçao'],
      CYM: ['Cayman Islands (the)'],
      DOM: ['Dominican Republic (the)'],
      FLK: ['Falkland Islands (the) [Malvinas]', 'Falkland Islands [Malvinas]'],
      FRO: ['Faroe Islands (the)'],
      FSM: ['Micronesia (Federated States of)', 'Micronesia, Federated States of'],
      GBR: ['United Kingdom of Great Britain and Northern Ireland (the)'],
      GMB: ['Gambia (the)'],
      IOT: ['British Indian Ocean Territory (the)'],
      IRN: ['Iran (Islamic Republic of)', 'Iran, Islamic Republic of'],
      KOR: ['Korea (the Republic of)', 'Korea, Republic of'],
      LAO: ["Lao People's Democratic Republic (the)"],
      MDA: ['Moldova (the Republic of)', 'Moldova, Republic of'],
      MHL: ['Marshall Islands (the)'],
      MNP: ['Northern Mariana Islands (the)'],
      NER: ['Niger (the)'],
      NLD: ['Netherlands (Kingdom of the)', 'Netherlands (the)'],
      PHL: ['Philippines (the)'],
      PRK: [
        "Korea (the Democratic People's Republic of)",
        "Korea, Democratic People's Republic of",
        "Dem. People's Republic of Korea",
      ],
      PSE: ['Palestine, State of'],
      REU: ['Réunion'],
      RUS: ['Russian Federation (the)'],
      SDN: ['Sudan (the)'],
      SHN: ['Saint Helena, Ascension and Tristan da Cunha'],
      STP: ['São Tomé and Príncipe'],
      SYR: ['Syrian Arab Republic (the)'],
      TCA: ['Turks and Caicos Islands (the)'],
      TLS: ['Timor-Leste'],
      TUR: ['Türkiye'],
      TWN: ['Taiwan (Province of China)', 'Taiwan, Province of China'],
      TZA: ['Tanzania, the United Republic of', 'Tanzania, United Republic of'],
      UMI: ['United States Minor Outlying Islands (the)'],
      USA: ['United States of America (the)'],
      VAT: ['Holy See (the)', 'Holy See (Vatican City State)'],
      VEN: ['Venezuela (Bolivarian Republic of)', 'Venezuela, Bolivarian Republic of'],
      VGB: ['Virgin Islands (British)', 'Virgin Islands, British'],
      VIR: ['Virgin Islands (U.S.)', 'Virgin Islands, U.S.'],
      VNM: ['Viet Nam'],
    };

    const currentIso = regionsFile.regions.filter(
      (entry) =>
        'isoAlpha2' in entry && entry.isoAlpha2 && !('isHistorical' in entry && entry.isHistorical),
    );
    expect(currentIso).toHaveLength(249);
    for (const entry of currentIso) {
      const forms = isoOverrides[entry.code] ?? [entry.name];
      for (const form of forms) {
        expect(lookUpPlace(form)?.code, `${entry.code}: ${form}`).toBe(entry.code);
      }
    }
  });

  it.each([
    ['Korea, Democratic People\u2019s Republic of', 'PRK'],
    ['Korea,\u00a0the\u00a0Democratic People\u2019s Republic of', 'PRK'],
    ['Korea ( THE Democratic People\u2019s Republic of)', 'PRK'],
    ['Korea, Dem. People\u2019s Republic of', 'PRK'],
    ['Falkland Islands (THE) [Malvinas]', 'FLK'],
    ['Gambia\u00a0(the)', 'GMB'],
    ['Gambia(the)', 'GMB'],
    ['Congo,the Democratic Republic of the', 'COD'],
    ['Côte d\u2019Ivoire (the)', 'CIV'],
    ['Timor\u2013Leste (the)', 'TLS'],
    ['Bolivia,\u200b Plurinational State of', 'BOL'],
    ['Netherlands (the Kingdom of the)', 'NLD'],
  ])(
    'combines punctuation, diacritic, case, article, and comma normalization: %j -> %s',
    (input, code) => {
      expect(lookUpPlace(input)?.code).toBe(code);
    },
  );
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

describe('findPlaces', () => {
  it.each([
    ['homicide rate in Brazil vs Mexico', ['Brazil', 'Mexico']],
    [
      'GDP of South Africa, Côte d’Ivoire and the UK',
      ['South Africa', "Cote d'Ivoire", 'United Kingdom'],
    ],
    ['deaths in the United States', ['United States']],
    ['poverty in Africa', ['Africa']],
    ['world population in the past or us', []],
    ['PM2.5 at the surface is it', []],
    ['life expectancy guinea\u2013bissau', ['Guinea-Bissau']],
    ['deaths in the UK\u200b and Swe\u00adden', ['United Kingdom', 'Sweden']],
    // A dash between two places or two years joins neither, and an invisible character is no letter.
    ['France\u2013Germany trade 1990\u20132020', []],
    ['there is no\u200b\u200b change', []],
    // Groups that the table lacks, none of which is the Africa, Asia or Oceania in its name.
    ['poverty in sub\u2013saharan africa', ['Sub-Saharan Africa']],
    ['women in the Middle East and North Africa', ['Middle East and North Africa']],
    ['South Asia against North America and Oceania', ['South Asia', 'North America and Oceania']],
    // A group with no place in its name reads like other words.
    ['tax in high income households of Asia', ['Asia']],
  ])('reads %j', (text, expected) => {
    expect(findPlaces(text)).toEqual(expected);
  });
});

describe('the list of country groups', () => {
  it('has each name once, and none that the table has', () => {
    expect(new Set(countryGroups).size).toBe(countryGroups.length);
    expect(countryGroups.filter((name) => findRegion(name))).toEqual([]);
  });

  it('is sorted by the form names are compared in', () => {
    const forms = countryGroups.map(normalizeName);
    expect(forms).toEqual([...forms].sort());
  });

  it('gives a name on it back as it is, and the first of its form for any other', () => {
    expect(countryGroups.filter((name) => findGroupName(name) !== name)).toEqual([]);
    expect(findGroupName('small island DEVELOPING states (sids)')).toBe(
      'Small Island Developing States (SIDS)',
    );
    expect(findGroupName('Rest of World')).toBeUndefined();
    expect(findGroupName('')).toBeUndefined();
  });
});

describe('findRegions', () => {
  it('returns an empty list for an empty dataset', () => {
    expect(findRegions([])).toEqual([]);
  });

  it('promotes unique blank-code full country aliases including normalized dashes and preserved comma forms', () => {
    const resolved = findRegions([
      { name: 'Swaziland' },
      { name: 'Timor\u2013Leste' },
      { name: 'Macedonia' },
      { name: 'Republic of the Congo' },
      { name: 'Korea, Republic of' },
      { name: 'Moldova, Republic of' },
      { name: 'Palestine, State of' },
      { name: 'Tanzania, United Republic of' },
      { name: "Dem. People's Republic of Korea" },
      { name: 'Taiwan (Province of China)' },
      { name: 'Holy See (Vatican City State)' },
      { name: 'Falkland Islands [Malvinas]' },
      { name: 'Soviet Union' },
    ]);
    expect(resolved.map((r) => r?.code)).toEqual([
      'SWZ',
      'TLS',
      'MKD',
      'COG',
      'KOR',
      'MDA',
      'PSE',
      'TZA',
      'PRK',
      'TWN',
      'VAT',
      'FLK',
      'OWID_USS',
    ]);
    expect(resolved.at(-1)?.isHistorical).toBe(true);
  });

  it('excludes short country codes, aggregate aliases, non-country words, and coded entities from Pass 2', () => {
    const resolved = findRegions([
      { name: 'UK' },
      { name: 'UAE' },
      { name: 'DRC' },
      { name: 'XK' },
      { name: 'XKX' },
      { name: 'DPRK' },
      { name: 'EU' },
      { name: 'EU27' },
      { name: 'EU-27' },
      { name: 'European Union' },
      { name: 'Global' },
      { name: 'OECD' },
      { name: 'Cod' },
      { name: 'PS' },
      { name: 'Micronesia' },
      { code: 'CUSTOM', name: 'Swaziland' },
    ]);
    expect(resolved.every((r) => r === undefined)).toBe(true);
  });

  it('blocks Pass-2 promotion on Pass-1 or multi-alias collisions regardless of order', () => {
    expect(
      findRegions([{ name: 'Macedonia' }, { code: 'MKD', name: 'North Macedonia' }]).map(
        (r) => r?.code,
      ),
    ).toEqual([undefined, 'MKD']);
    expect(
      findRegions([{ name: 'North Macedonia' }, { name: 'Macedonia' }]).map((r) => r?.code),
    ).toEqual(['MKD', undefined]);
    expect(
      findRegions([{ name: 'Macedonia' }, { name: 'Republic of North Macedonia' }]).map(
        (r) => r?.code,
      ),
    ).toEqual([undefined, undefined]);
    expect(
      findRegions([{ name: 'Soviet Union' }, { code: 'OWID_USS', name: 'USSR' }]).map(
        (r) => r?.code,
      ),
    ).toEqual([undefined, 'OWID_USS']);
  });

  it('never promotes any country-groups.json entry in Pass 2', () => {
    const resolved = findRegions(countryGroups.map((name) => ({ name })));
    expect(resolved.filter((r) => r !== undefined)).toEqual([]);
  });
});

describe('isAboutCountries', () => {
  const isAbout = (...names: string[]) => isAboutCountries(names.map((name) => findRegion(name)));

  it.each<[string, string[], boolean]>([
    ['nothing', [], false],
    ['groups alone', ['World', 'OECD average'], false],
    ['as many countries as other places', ['France', 'Peru', 'Texas', 'Somaliland'], true],
    ['fewer', ['France', 'Texas', 'Somaliland'], false],
    ['countries beside groups with a record', ['France', 'World', 'Africa', 'Asia'], true],
    ['countries beside groups without one', ['France', 'OECD average', 'Arab World'], false],
  ])('for %s', (_, names, expected) => {
    expect(isAbout(...names)).toBe(expected);
  });
});
