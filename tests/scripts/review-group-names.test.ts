/**
 * @fileoverview Tests for which names the review of country groups has to look at.
 * @module tests/scripts/review-group-names.test
 */

import { expect, it } from 'vitest';
import { countUnlistedNames } from '../../scripts/review-group-names.js';

it('counts the charts about countries that have a name nothing lists, commonest first', () => {
  const countries = ['France', 'Peru', 'Chad', 'Mali'];
  expect(
    countUnlistedNames([
      // World and Somaliland are in the table, and OECD average is a listed group.
      {
        entities: [...countries, 'World', 'Somaliland', 'OECD average', 'Rest of World'],
        slug: 'a',
      },
      { entities: [...countries, 'New bloc ', 'Rest of World'], slug: 'b' },
      // Two views of one chart.
      { entities: [...countries, 'New bloc ', 'Atlantis (WB)'], slug: 'c' },
      { entities: [...countries, 'New bloc '], slug: 'c' },
      { entities: [...countries, 'New bloc '], slug: 'd' },
      // Not about countries: by its unlisted names, by its listed groups, and for want of any.
      { entities: ['France', 'Model A', 'Model B'], slug: 'e' },
      { entities: ['France', 'OECD average', 'Asia (excl. China)', 'New bloc '], slug: 'f' },
      { entities: ['New bloc '], slug: 'g' },
      { entities: [], slug: 'h' },
    ]),
  ).toEqual([
    ['New bloc ', 3],
    ['Rest of World', 2],
    ['Atlantis (WB)', 1],
  ]);
});

it('omits uniquely promoted country aliases while keeping colliding aliases and short codes unlisted', () => {
  const countries = ['France', 'Peru', 'Chad', 'Mali'];
  expect(
    countUnlistedNames([
      // Swaziland and Timor-Leste are promoted (unclaimed); UK, Cod, PS stay unlisted.
      {
        entities: [...countries, 'Swaziland', 'Timor-Leste', 'UK', 'Cod', 'PS', 'Global'],
        slug: 'a',
      },
      // Macedonia collides with North Macedonia, so Macedonia stays unlisted.
      {
        entities: [...countries, 'North Macedonia', 'Macedonia'],
        slug: 'b',
      },
    ]),
  ).toEqual([
    ['Cod', 1],
    ['Macedonia', 1],
    ['PS', 1],
    ['UK', 1],
  ]);
});
