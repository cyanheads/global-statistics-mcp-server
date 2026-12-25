/**
 * @fileoverview The bundled regions table: which places are countries, what else they are called,
 * and which countries a region holds. Beside it, the names of the groups of countries it lacks.
 * @module services/owid/regions
 */

import { z } from '@cyanheads/mcp-ts-core';
import countryGroups from './data/country-groups.json' with { type: 'json' };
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
  FLK: ['Falkland Islands (Malvinas)', 'Falkland Islands [Malvinas]'],
  FSM: [
    'Federated States of Micronesia',
    'Micronesia (Federated States of)',
    'Micronesia, Fed. Sts.',
  ],
  GBR: ['Britain', 'Great Britain', 'UK', 'United Kingdom of Great Britain and Northern Ireland'],
  HKG: [
    'China, Hong Kong SAR',
    'China, Hong Kong Special Administrative Region',
    'Hong Kong SAR',
    'Hong Kong SAR, China',
  ],
  IRL: ['Republic of Ireland'],
  IRN: ['Iran (Islamic Republic of)', 'Iran, Islamic Rep.', 'Islamic Republic of Iran'],
  KGZ: ['Kyrgyz Republic'],
  KOR: ['Korea (Republic of)', 'Korea, Rep.', 'Korea, Republic of', 'Republic of Korea'],
  LAO: ["Lao People's Democratic Republic", 'Lao PDR'],
  MAC: [
    'China, Macao SAR',
    'China, Macao Special Administrative Region',
    'Macao SAR',
    'Macao SAR, China',
    'Macau',
  ],
  MDA: ['Moldova (Republic of)', 'Moldova, Republic of', 'Republic of Moldova'],
  MKD: ['Macedonia', 'Republic of North Macedonia'],
  MMR: ['Burma'],
  NLD: ['Holland', 'Kingdom of the Netherlands', 'Netherlands (Kingdom of the)'],
  OECD_MEMBERS: ['OECD'],
  OWID_EU27: ['EU', 'EU27', 'EU-27', 'European Union'],
  OWID_KOS: ['XK', 'XKX'],
  OWID_USS: ['Soviet Union', 'Union of Soviet Socialist Republics'],
  OWID_WRL: ['Global'],
  PCN: ['Pitcairn Islands'],
  PRK: [
    "Dem. People's Republic of Korea",
    "Democratic People's Republic of Korea",
    'DPRK',
    "Korea (Democratic People's Republic of)",
    "Korea, Dem. People's Rep.",
  ],
  PSE: [
    'Occupied Palestinian Territory',
    'Palestine, State of',
    'Palestinian Territories',
    'Palestinian Territory',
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
  TWN: [
    'Chinese Taipei',
    'Taiwan (Province of China)',
    'Taiwan, China',
    'Taiwan, Province of China',
  ],
  TZA: ['Tanzania, United Republic of', 'United Republic of Tanzania'],
  USA: ['United States of America'],
  VAT: ['Holy See', 'Holy See (Vatican City State)', 'Vatican City'],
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
/** Two-to-four-letter uppercase abbreviations in `ALIASES` (UK, UAE, DRC, XK, XKX, DPRK). */
const SHORT_ALIAS = /^[A-Z]{2,4}$/;

/**
 * Full country aliases, in normalized form, for dataset entities that arrive with no code.
 * Excludes aggregates (EU, Global, OECD) and short abbreviations (UK, UAE, DRC, XK, XKX, DPRK).
 */
const countryAliasByName = new Map<string, Region>();
for (const region of regions) {
  if (region.type !== 'country') continue;
  for (const alias of ALIASES[region.code] ?? []) {
    if (SHORT_ALIAS.test(alias)) continue;
    const key = normalizeName(alias);
    const other = byName.get(key) ?? countryAliasByName.get(key);
    if (other && other !== region) {
      throw new Error(`Country alias "${alias}" would name both ${other.code} and ${region.code}.`);
    }
    countryAliasByName.set(key, region);
  }
}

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

/**
 * Groups of countries that datasets have and the table lacks, sorted by hand from the names on charts:
 * `scripts/review-group-names.ts` has the rules. Nothing says which countries they hold.
 */
export const groupNames: ReadonlySet<string> = new Set(countryGroups);
/** Where two spellings have one form, the file lists the one on more charts first, and it wins here. */
const groupNameByForm = new Map(
  countryGroups.toReversed().map((name) => [normalizeName(name), name]),
);

/** Countries and territories that exist now, in code order. */
export const currentCountries: readonly Region[] = regions.filter(
  (region) => region.type === 'country' && !region.isHistorical,
);

/** The name of every place in the table, in code order. */
export const placeNames: readonly string[] = regions.map(({ name }) => name);

/** Every region with members, in code order: the values a "within this region" filter accepts. */
export const regionGroups: readonly Region[] = regions.filter(
  (region) => region.members.length > 0,
);

/**
 * Text with the punctuation that names are published with, for text pasted from a page or a document:
 * every dash becomes a hyphen, curly apostrophes become straight, and invisible characters, such as a
 * soft hyphen or a direction mark, are dropped. The minus sign isn't in Unicode's class of dashes.
 */
export function plainPunctuation(text: string): string {
  return text
    .replace(/\p{Cf}+/gu, '')
    .replace(/[\p{Pd}\u2212]/gu, '-')
    .replace(/[\u2018\u2019\u02bc]/g, "'");
}

/**
 * The form names are compared in: case, accents, repeated spaces and what {@link plainPunctuation}
 * evens out don't count. Other punctuation does, since a qualifier in parentheses names a different
 * entity.
 */
export function normalizeName(name: string): string {
  return plainPunctuation(name)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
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

/**
 * Resolve every entity of one dataset to its regions table record in two passes:
 * 1. Canonical {@link findRegion} (`code`, then exact normalized `name`), recording claimed codes.
 * 2. Blank-code entities unmatched in pass 1 are checked against full country aliases (excluding
 *    aggregates and 2–4 letter codes) and promoted only when the target code is unclaimed in pass 1
 *    and claimed by no other entity in pass 2.
 */
export function findRegions(
  entities: readonly { readonly code?: string | undefined; readonly name: string }[],
): (Region | undefined)[] {
  const resolved = entities.map(({ code, name }) => findRegion(name, code || undefined));
  const claimed = new Set<string>();
  for (const region of resolved) {
    if (region) claimed.add(region.code);
  }

  const candidates: { readonly index: number; readonly region: Region }[] = [];
  const claimCounts = new Map<string, number>();
  for (const [index, { code, name }] of entities.entries()) {
    if (resolved[index] || code) continue;
    const alias = countryAliasByName.get(normalizeName(name));
    if (!alias || claimed.has(alias.code)) continue;
    candidates.push({ index, region: alias });
    claimCounts.set(alias.code, (claimCounts.get(alias.code) ?? 0) + 1);
  }

  for (const { index, region } of candidates) {
    if (claimCounts.get(region.code) === 1) resolved[index] = region;
  }
  return resolved;
}

/**
 * The record a caller's text names: a name, short name, code, ISO alpha-2 code or alias. On a
 * direct miss, handles ISO 3166-1 English short-name forms (`(the)`, qualifier articles after `(`
 * or `,`, and single-comma `A, B` inversion to `B A`).
 */
export function lookUpPlace(text: string): Region | undefined {
  const direct = byLooseName.get(looseName(text));
  if (direct) return direct;

  const normalized = normalizeName(text);
  const simplified = normalized
    .replaceAll('(the)', ' ')
    .replace(/\( ?the /g, '(')
    .replace(/, ?the /g, ', ')
    .replace(/ +/g, ' ')
    .trim();
  if (simplified !== normalized) {
    const found = byLooseName.get(looseName(simplified));
    if (found) return found;
  }

  const comma = simplified.indexOf(',');
  if (comma !== -1 && simplified.indexOf(',', comma + 1) === -1) {
    const first = simplified.slice(0, comma).trim();
    const rest = simplified.slice(comma + 1).trim();
    if (first && rest) return byLooseName.get(looseName(`${rest} ${first}`));
  }
  return undefined;
}

/** The names of at most three letters that people write in a sentence. Other codes are words too. */
const SHORT_NAMES: ReadonlySet<string> = new Set(['DRC', 'EU', 'UAE', 'UK', 'US', 'USA']);

/** The most words a place's name is looked for in. */
const MAX_NAME_WORDS = 6;

const WORLD = byCode.get('OWID_WRL')?.name;

/**
 * The names of the places in running text, such as the words of a search. The longest name wins, so
 * "South Africa" isn't also Africa. World is left out: a subject has it in its name more often than
 * not. So is "the", without which "in the" would be read as the code of India.
 */
export function findPlaces(text: string): readonly string[] {
  const words = plainPunctuation(text)
    .split(/[\s,;:?!()"]+/)
    .filter((word) => word && !/^the$/i.test(word));
  const places = new Set<string>();
  for (let start = 0; start < words.length; ) {
    let length = Math.min(MAX_NAME_WORDS, words.length - start);
    for (; length > 0; length--) {
      const place = placeNamed(words.slice(start, start + length));
      if (place === undefined) continue;
      if (place !== WORLD) places.add(place);
      break;
    }
    start += Math.max(length, 1);
  }
  return [...places];
}

/**
 * The place that these words together name. A group that the table lacks counts when one of its words
 * is a place, as in "Sub-Saharan Africa", which isn't Africa. The others read like any words: "high
 * income" is one of them.
 */
function placeNamed(words: readonly string[]): string | undefined {
  const lookUpWords = (name: string) =>
    name.length > 3 || SHORT_NAMES.has(name) ? lookUpPlace(name)?.name : undefined;
  const name = words.join(' ');
  return lookUpWords(name) ?? (words.some(lookUpWords) ? findGroupName(name) : undefined);
}

/**
 * A group of countries that the table lacks, under a name some dataset has for it. A name that is
 * one of those stays as it is, and any other gets the commonest spelling. `undefined` for a name that
 * isn't known to be such a group, which it can still be.
 */
export function findGroupName(name: string): string | undefined {
  return groupNames.has(name) ? name : groupNameByForm.get(normalizeName(name));
}

/**
 * Kind of a dataset entity.
 *
 * @param region - Its record in the table. It decides when there is one.
 * @param name - Without a record, what tells a group of countries from anything else.
 */
export function kindOf(region: Region | undefined, name: string): EntityKind {
  switch (region?.type) {
    case 'country':
    case 'other':
      return region.type;
    case undefined:
      return findGroupName(name) === undefined ? 'other' : 'aggregate';
    default:
      return 'aggregate';
  }
}

/**
 * Whether a dataset with these entities is about countries: it has at least as many of them as of
 * entities that the table lacks or calls `other`. A group of countries that the table lacks is one of
 * the latter here, although it is an aggregate: three countries among regions such as "Asia (excl.
 * China)" don't make a dataset about countries.
 *
 * @param records - What {@link findRegion} or {@link findRegions} gave for each entity.
 */
export function isAboutCountries(records: readonly (Region | undefined)[]): boolean {
  const countries = records.filter((record) => record?.type === 'country').length;
  const others = records.filter((record) => !record || record.type === 'other').length;
  return countries > 0 && countries >= others;
}

/**
 * The codes of everything in a region. World lists continents and the high-income group lists the
 * Channel Islands, so nested regions are opened.
 */
export function memberCodes(region: Region): ReadonlySet<string> {
  const seen = new Set<string>();
  const open = (codes: readonly string[]): void => {
    for (const code of codes) {
      if (seen.has(code)) continue;
      seen.add(code);
      open(byCode.get(code)?.members ?? []);
    }
  };
  open(region.members);
  return seen;
}

/**
 * The countries in a region, former states included, in code order. Places of kind `other`, such as
 * Somaliland in Africa, are left out.
 */
export function memberCountries(region: Region): readonly Region[] {
  const codes = memberCodes(region);
  return regions.filter(({ code, type }) => type === 'country' && codes.has(code));
}
