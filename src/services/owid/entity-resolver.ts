/**
 * @fileoverview Matches the places a caller names to the entities a dataset has.
 * @module services/owid/entity-resolver
 */

import { findRegion, lookUpPlace, normalizeName } from './regions.js';

/** What resolution needs to know of an entity. `TableEntity` fits. */
export interface NamedEntity {
  readonly code?: string;
  readonly name: string;
}

/** An input that names one entity of the dataset. */
export interface EntityMatch {
  /** Position in the entity list that was searched. */
  readonly entityIndex: number;
  readonly input: string;
  readonly kind: 'match';
}

/** An input that names none, or more than one, of them. */
export interface EntityMiss {
  readonly input: string;
  readonly kind: 'miss';
  /** `not_in_dataset` when the regions table knows the place, `unknown` otherwise. */
  readonly reason: 'not_in_dataset' | 'unknown';
  /** Names the dataset does have, likeliest first. */
  readonly suggestions: readonly string[];
}

/** What a list of inputs came to, in input order. Each entity and each miss appears once. */
export interface EntityResolution {
  readonly matches: readonly EntityMatch[];
  readonly misses: readonly EntityMiss[];
}

const MAX_SUGGESTIONS = 5;
const MAX_EDITS = 2;

/** Words too common in place names to suggest anything by. */
const FILLER_WORDS: ReadonlySet<string> = new Set(['and', 'in', 'of', 'the']);

/**
 * Resolve each input to a dataset entity by name, then by code, then through the regions table by
 * ISO alpha-2 code, short name or alias. Every step is an exact mapping. A near name is only ever
 * suggested, because Niger and Nigeria are two letters apart.
 */
export function resolveEntities(
  inputs: readonly string[],
  entities: readonly NamedEntity[],
): EntityResolution {
  const byExactName = new Map(entities.map((entity, index) => [entity.name, index]));
  const byName = groupIndexes(entities, (entity) => normalizeName(entity.name));
  const byCode = groupIndexes(entities, (entity) =>
    normalizeName(entity.code ?? findRegion(entity.name)?.code ?? ''),
  );

  const matches = new Map<number, EntityMatch>();
  const misses = new Map<string, EntityMiss>();
  for (const input of inputs) {
    const key = normalizeName(input);
    const place = lookUpPlace(input);
    const exact = byExactName.get(input);
    const found =
      (exact === undefined ? undefined : [exact]) ??
      byName.get(key) ??
      byCode.get(key) ??
      (place && byCode.get(normalizeName(place.code))) ??
      [];

    const [entityIndex, ...others] = found;
    if (entityIndex !== undefined && others.length === 0) {
      if (!matches.has(entityIndex))
        matches.set(entityIndex, { entityIndex, input, kind: 'match' });
    } else if (!misses.has(key)) {
      // Entities that only case or accents tell apart are the caller's to choose between.
      const names = found.map((index) => (entities[index] as NamedEntity).name);
      misses.set(key, {
        input,
        kind: 'miss',
        reason: place && names.length === 0 ? 'not_in_dataset' : 'unknown',
        suggestions:
          names.length > 0
            ? names.slice(0, MAX_SUGGESTIONS)
            : suggestNames(
                // The letters of a code are like other names by chance alone.
                place?.name ?? input,
                entities.map((entity) => entity.name),
              ),
      });
    }
  }
  return { matches: [...matches.values()], misses: [...misses.values()] };
}

/**
 * Up to five of `names` that are within two edits of the input or share a word with it. Near
 * spellings come first, closest first. The rest are ordered by how few names carry the shared word,
 * so "Republic of Korea" suggests the Koreas ahead of the many republics.
 */
export function suggestNames(input: string, names: readonly string[]): readonly string[] {
  const target = normalizeName(input);
  if (!target) return [];
  const targetWords = wordsOf(target);
  const candidates = names.map((name) => {
    const normalized = normalizeName(name);
    const shared = [...wordsOf(normalized)].filter((word) => targetWords.has(word));
    return { edits: editDistance(target, normalized), name, shared };
  });

  const carriers = new Map<string, number>();
  for (const { shared } of candidates) {
    for (const word of shared) carriers.set(word, (carriers.get(word) ?? 0) + 1);
  }
  const rarity = (shared: readonly string[]): number =>
    Math.min(...shared.map((word) => carriers.get(word) as number));

  return candidates
    .filter(({ edits, shared }) => edits <= MAX_EDITS || shared.length > 0)
    .sort(
      (a, b) =>
        Math.min(a.edits, MAX_EDITS + 1) - Math.min(b.edits, MAX_EDITS + 1) ||
        compare(rarity(a.shared), rarity(b.shared)) ||
        b.shared.length - a.shared.length ||
        compare(a.name, b.name),
    )
    .slice(0, MAX_SUGGESTIONS)
    .map(({ name }) => name);
}

/** Whether two names are within two edits of each other. */
export function isNearSpelling(a: string, b: string): boolean {
  return editDistance(normalizeName(a), normalizeName(b)) <= MAX_EDITS;
}

function groupIndexes(
  entities: readonly NamedEntity[],
  keyOf: (entity: NamedEntity) => string,
): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const [index, entity] of entities.entries()) {
    const key = keyOf(entity);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(index);
    else groups.set(key, [index]);
  }
  return groups;
}

/** Infinities compare equal here, which subtracting them would not give. */
function compare<T extends number | string>(a: T, b: T): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function wordsOf(normalized: string): Set<string> {
  const words = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter((word) => word.length > 1 && !FILLER_WORDS.has(word)));
}

/**
 * Edits between two texts, or anything over {@link MAX_EDITS} once it can't be within it. Two letters
 * that changed places are one edit, since that is how names are most often mistyped.
 */
function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > MAX_EDITS) return MAX_EDITS + 1;
  let beforeLast: readonly number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, column) => column);
  for (let row = 1; row <= a.length; row++) {
    const current = [row];
    for (let column = 1; column <= b.length; column++) {
      const substitution =
        (previous[column - 1] as number) + (a[row - 1] === b[column - 1] ? 0 : 1);
      const isSwap = a[row - 1] === b[column - 2] && a[row - 2] === b[column - 1];
      current.push(
        Math.min(
          isSwap ? (beforeLast[column - 2] as number) + 1 : substitution,
          substitution,
          (previous[column] as number) + 1,
          (current[column - 1] as number) + 1,
        ),
      );
    }
    beforeLast = previous;
    previous = current;
  }
  return previous[b.length] as number;
}
