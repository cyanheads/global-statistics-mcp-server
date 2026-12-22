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

/** Other common names, by code. ISO codes and the table's own short names need no entry. */
const ALIASES: readonly (readonly [alias: string, code: string])[] = [
  ['UK', 'GBR'],
  ['UAE', 'ARE'],
  ['Czech Republic', 'CZE'],
  ['Swaziland', 'SWZ'],
  ['Macedonia', 'MKD'],
  ['Burma', 'MMR'],
  ['EU', 'OWID_EU27'],
  ['Ivory Coast', 'CIV'],
  ['Cape Verde', 'CPV'],
];

const regions: readonly Region[] = z.array(RegionSchema).parse(regionsFile.regions);

const byCode = new Map(regions.map((region) => [region.code, region]));
const byName = new Map(
  regions.flatMap((region) =>
    [region.name, region.shortName ?? region.name].map((name) => [normalizeName(name), region]),
  ),
);
/** Codes and aliases sit apart from names: they identify a caller's input, not a dataset's entity. */
const byAbbreviation = new Map<string, Region>();
for (const region of regions) {
  byAbbreviation.set(normalizeName(region.code), region);
  if (region.isoAlpha2) byAbbreviation.set(normalizeName(region.isoAlpha2), region);
}
for (const [alias, code] of ALIASES) {
  const region = byCode.get(code);
  if (!region) throw new Error(`The regions table has no ${code} for the alias "${alias}".`);
  byAbbreviation.set(normalizeName(alias), region);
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
 * The record behind a dataset's entity, by code and then by name. Our World in Data gives one code
 * to one name, so the US state of Georgia comes back as the country.
 */
export function findRegion(name: string, code?: string): Region | undefined {
  return (code === undefined ? undefined : byCode.get(code)) ?? byName.get(normalizeName(name));
}

/** The record a caller's text names: a name, short name, code, ISO alpha-2 code or alias. */
export function lookUpPlace(text: string): Region | undefined {
  const key = normalizeName(text);
  return byName.get(key) ?? byAbbreviation.get(key);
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
