/**
 * @fileoverview The bundled regions table: which places are countries, what else they are called,
 * and which countries a region holds.
 * @module services/owid/regions
 */

import { z } from '@cyanheads/mcp-ts-core';
import regionsFile from './data/regions.json' with { type: 'json' };

/** What a dataset entity is, for telling countries from aggregates. */
export type EntityKind = 'aggregate' | 'country' | 'other';

const RegionSchema = z.object({
  code: z.string(),
  name: z.string(),
  shortName: z.string().optional(),
  type: z.enum(['aggregate', 'continent', 'country', 'income_group', 'other']),
  isoAlpha2: z.string().optional(),
  isHistorical: z.boolean().default(false),
  definedBy: z.string(),
  members: z
    .string()
    .transform((codes) => codes.split(' '))
    .default([]),
});

/** One record of the table. `members` holds codes and is empty for anything but a region. */
export type Region = Readonly<z.infer<typeof RegionSchema>>;

/**
 * Other names, by code: those of the UN, ISO 3166 and the World Bank where they differ, earlier ones
 * and common short forms. What {@link looseName} evens out needs no entry, nor do ISO codes and the
 * table's own names.
 */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  ARE: ['UAE'],
  BES: ['Caribbean Netherlands'],
  BOL: ['Bolivia (Plurinational State of)', 'Plurinational State of Bolivia'],
  BRN: ['Brunei Darussalam'],
  CCK: ['Cocos (Keeling) Islands'],
  CHN: ["People's Republic of China"],
  CIV: ['Ivory Coast'],
  COD: [
    'Congo (Democratic Republic of the)',
    'Congo, Dem. Rep.',
    'Congo-Kinshasa',
    'Democratic Republic of the Congo',
    'DRC',
  ],
  COG: ['Congo, Rep.', 'Congo-Brazzaville', 'Republic of Congo', 'Republic of the Congo'],
  CPV: ['Cabo Verde'],
  CZE: ['Czech Republic'],
  EGY: ['Egypt, Arab Rep.'],
  FLK: ['Falkland Islands (Malvinas)'],
  FSM: [
    'Federated States of Micronesia',
    'Micronesia (Federated States of)',
    'Micronesia, Fed. Sts.',
  ],
  GBR: ['Britain', 'Great Britain', 'UK', 'United Kingdom of Great Britain and Northern Ireland'],
  HKG: [
    'China, Hong Kong SAR',
    'China, Hong Kong Special Administrative Region',
    'Hong Kong SAR, China',
  ],
  IRN: ['Iran (Islamic Republic of)', 'Iran, Islamic Rep.', 'Islamic Republic of Iran'],
  KGZ: ['Kyrgyz Republic'],
  KOR: ['Korea (Republic of)', 'Korea, Rep.', 'Korea, Republic of', 'Republic of Korea'],
  LAO: ["Lao People's Democratic Republic", 'Lao PDR'],
  MAC: [
    'China, Macao SAR',
    'China, Macao Special Administrative Region',
    'Macao SAR, China',
    'Macau',
  ],
  MDA: ['Moldova (Republic of)', 'Moldova, Republic of', 'Republic of Moldova'],
  MKD: ['Macedonia', 'Republic of North Macedonia'],
  MMR: ['Burma'],
  NLD: ['Holland', 'Kingdom of the Netherlands', 'Netherlands (Kingdom of the)'],
  OWID_EU27: ['EU', 'EU27', 'EU-27', 'European Union'],
  OWID_KOS: ['XK', 'XKX'],
  OWID_USS: ['Soviet Union', 'Union of Soviet Socialist Republics'],
  PCN: ['Pitcairn Islands'],
  PRK: [
    "Democratic People's Republic of Korea",
    'DPRK',
    "Korea (Democratic People's Republic of)",
    "Korea, Dem. People's Rep.",
  ],
  PSE: [
    'Occupied Palestinian Territory',
    'Palestine, State of',
    'Palestinian Territories',
    'State of Palestine',
    'West Bank and Gaza',
  ],
  RUS: ['Russian Federation'],
  SHN: ['Saint Helena, Ascension and Tristan da Cunha'],
  SOM: ['Somalia, Fed. Rep.'],
  SVK: ['Slovak Republic'],
  SWZ: ['Swaziland'],
  SXM: ['Sint Maarten'],
  SYR: ['Syrian Arab Republic'],
  TLS: ['Timor-Leste'],
  TUR: ['Türkiye'],
  TWN: ['Chinese Taipei', 'Taiwan, China', 'Taiwan, Province of China'],
  TZA: ['Tanzania, United Republic of', 'United Republic of Tanzania'],
  USA: ['United States of America'],
  VAT: ['Holy See', 'Vatican City'],
  VEN: ['Bolivarian Republic of Venezuela', 'Venezuela (Bolivarian Republic of)', 'Venezuela, RB'],
  VGB: ['Virgin Islands (British)'],
  VIR: ['US Virgin Islands', 'Virgin Islands (U.S.)'],
  VNM: ['Viet Nam'],
  YEM: ['Yemen, Rep.'],
};

const regions: readonly Region[] = z.array(RegionSchema).parse(regionsFile.regions);

const byCode = new Map(regions.map((region) => [region.code, region]));
const byName = new Map(
  regions.flatMap((region) =>
    [region.name, region.shortName ?? region.name].map((name) => [normalizeName(name), region]),
  ),
);
/**
 * Every name and code of a place in its loose form. This is for a caller's input only: a dataset's
 * own entities are told apart by {@link byName}.
 */
const byLooseName = new Map<string, Region>();
for (const region of regions) {
  const { code, isoAlpha2 = code, name, shortName = name } = region;
  for (const text of [code, isoAlpha2, name, shortName, ...(ALIASES[code] ?? [])]) {
    const key = looseName(text);
    const other = byLooseName.get(key);
    if (other && other !== region) {
      throw new Error(`"${text}" would name both ${other.code} and ${code}.`);
    }
    byLooseName.set(key, region);
  }
}

/** Countries and territories that exist now, in code order. */
export const currentCountries: readonly Region[] = regions.filter(
  (region) => region.type === 'country' && !region.isHistorical,
);

/** Every region with members, in code order: the values a "within this region" filter accepts. */
export const regionGroups: readonly Region[] = regions.filter(
  (region) => region.members.length > 0,
);

/**
 * The form names are compared in: case, accents, repeated spaces and the curliness of apostrophes
 * don't count. Punctuation does, since a qualifier in parentheses names a different entity.
 */
export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * A looser form, for names that a caller writes their own way: "&" is "and", "St." is "Saint",
 * "U.S." is "US", hyphens and commas don't count, and neither does "the" at either end.
 */
function looseName(name: string): string {
  return normalizeName(name)
    .replaceAll('&', ' and ')
    .replaceAll('.', '')
    .replace(/[-,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the | the$/g, '')
    .replace(/\bst (?=\w)/g, 'saint ');
}

/**
 * The record behind a dataset's entity, by code and then by name. Our World in Data gives one code
 * to one name, so the US state of Georgia comes back as the country.
 */
export function findRegion(name: string, code?: string): Region | undefined {
  return (code === undefined ? undefined : byCode.get(code)) ?? byName.get(normalizeName(name));
}

/** The record a caller's text names: a name, short name, code, ISO alpha-2 code or alias. */
export function lookUpPlace(text: string): Region | undefined {
  return byLooseName.get(looseName(text));
}

/** Kind of a dataset entity. Anything the table doesn't list is `other`. */
export function kindOf(region: Region | undefined): EntityKind {
  switch (region?.type) {
    case 'country':
      return 'country';
    case 'aggregate':
    case 'continent':
    case 'income_group':
      return 'aggregate';
    default:
      return 'other';
  }
}

/**
 * The countries in a region, former states included, in code order. World lists continents and the
 * high-income group lists the Channel Islands, so nested regions are opened; places of kind `other`,
 * such as Somaliland in Africa, are left out.
 */
export function memberCountries(region: Region): readonly Region[] {
  const seen = new Set<string>();
  const open = (codes: readonly string[]): void => {
    for (const code of codes) {
      if (seen.has(code)) continue;
      seen.add(code);
      open(byCode.get(code)?.members ?? []);
    }
  };
  open(region.members);
  return regions.filter((member) => member.type === 'country' && seen.has(member.code));
}
