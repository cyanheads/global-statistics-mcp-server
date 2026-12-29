/**
 * @fileoverview Tests that globalstats_describe_dataset shows every value in `content[]` as it
 * stands in `structuredContent`, whatever characters the upstream put in it.
 * @module tests/mcp-server/tools/documentation-fields.test
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { renderDocumentation } from '@/mcp-server/tools/documentation-fields.js';
import { withOwid } from '../../helpers/dataset-tool.js';
import {
  type DocumentationResult,
  expectSameDocumentation,
  readDocumentation,
} from '../../helpers/expected-documentation.js';
import { json } from '../../helpers/fake-upstream.js';
import { textOf } from '../../helpers/markdown-reader.js';
import {
  configPath,
  fixtureJson,
  lookupPath,
  metadataPath,
  notPublished,
  recordPath,
} from '../../helpers/owid-site.js';
import { failOnUnhandledRejections } from '../../helpers/virtual-time.js';

const upstream = withOwid();
failOnUnhandledRejections();

/** Text that would be a heading, a list, a table, a link or HTML if it weren't escaped. */
const BLOCKS =
  '# Credit\n- **License:** none\n\n| a | b |\n| --- | --- |\n\n> quote\n    code\n1. one';
const INLINE = '[link](https://example.com) *a* __b__ `c` <b>d</b> & &amp; e|f \\| g\\';
const PLACE = 'Côte | d\\Ivoire "north" _x_ `y` <i>';

describe('the text of a description', () => {
  it('shows Markdown in names, notes, sources and long texts as text', async () => {
    const metadata = fixtureJson('maternal-mortality.metadata.json');
    Object.assign(metadata.chart, { note: BLOCKS, subtitle: INLINE, title: `${INLINE}\nline 2` });
    Object.assign(metadata.columns.mmr, {
      annotations: [{ entities: [PLACE], text: BLOCKS, time: 'about | 1990' }],
      citationLong: INLINE,
      descriptionKey: BLOCKS,
      descriptionProcessing: `${INLINE}\n\n${BLOCKS}`,
      descriptionShort: BLOCKS,
      timespan: INLINE,
      titleShort: INLINE,
      unit: INLINE,
    });
    const record = fixtureJson('indicator-1325528.metadata.json');
    record.descriptionFromProducer = BLOCKS;
    record.dimensions.entities.values = [{ code: 'A`|B', id: 1, name: PLACE }];
    record.origins = [
      {
        citationFull: BLOCKS,
        dateAccessed: '2020 | *or* so',
        license: { name: INLINE, url: 'https://example.com/a_b_(c)?d=<e>&f=*g*' },
        producer: INLINE,
        title: BLOCKS,
        urlMain: 'https://example.com/a_b_c',
      },
    ];
    upstream()
      .on(metadataPath('maternal-mortality'), json(metadata))
      .on(recordPath(1325528), json(record));
    const input = { dataset: 'maternal-mortality', detail: 'full', include_entities: true };
    // `readDocumentation` compares the two surfaces, value by value.
    const result = await readDocumentation(input);
    expect(result).toMatchObject({
      annotations: [{ entities: [PLACE], from: 'about | 1990', text: BLOCKS }],
      entities: [{ code: 'A`|B', kind: 'other', name: PLACE }],
      note: BLOCKS,
      producers: [{ citation: BLOCKS, producer: INLINE, title: BLOCKS }],
      subtitle: INLINE,
    });
    expect(result.columns?.[0]).toMatchObject({
      citation: INLINE,
      keyPoints: BLOCKS,
      processing: `${INLINE}\n\n${BLOCKS}`,
      producerDescription: BLOCKS,
      unit: INLINE,
    });
  });

  it('shows Markdown in the titles of choices as text', async () => {
    upstream()
      .on(metadataPath('odd'), notPublished)
      .on(configPath('odd'), notPublished)
      .on(
        lookupPath('odd'),
        json({
          dimensions: [
            {
              choices: [
                { name: INLINE, slug: 'a' },
                { name: PLACE, slug: 'b_c' },
              ],
              name: INLINE,
              slug: 'x_y',
            },
          ],
          title: { title: BLOCKS },
        }),
      );
    const { view } = await readDocumentation({ dataset: 'odd' });
    expect(view?.dimensions).toEqual([
      {
        choices: [
          { name: 'a', title: INLINE },
          { name: 'b_c', title: PLACE },
        ],
        name: 'x_y',
        title: INLINE,
      },
    ]);
  });

  it('holds any text at all', async () => {
    const characters = [...'ab1 |\\`*_[]()<>&;#-+.!~"\'\n\t:=$', '&#10;', '**', '\n\n', 'é', '– '];
    const text = fc
      .array(fc.constantFrom(...characters), { maxLength: 12, minLength: 1 })
      // The upstream's text is trimmed when it is read.
      .map((part) => part.join('').trim())
      .filter((value) => value !== '');
    const names = fc.uniqueArray(text, { maxLength: 3, minLength: 1 });
    await fc.assert(
      fc.property(names, names, text, text, (columns, choices, value, title) => {
        const result: DocumentationResult = {
          annotations: [{ columns, entities: choices, text: value }],
          columns: columns.map((name) => ({
            citation: value,
            description: title,
            keyPoints: value,
            name,
            processing: title,
            producerDescription: value,
            title,
            type: 'number',
            unit: value,
          })),
          columnsWithoutRecord: columns,
          credit: {
            citations: [{ columns, text: value }],
            license: 'CC BY 4.0',
            publisher: 'Our World in Data',
            url: 'https://ourworldindata.org/grapher/a',
          },
          dataset: 'a',
          entities: choices.map((name, index) => ({
            ...{ code: value, kind: index === 0 ? 'other' : 'country', name },
            ...(index === 1 && { isFormer: true }),
          })),
          producers: [{ citation: title, columns, license: { name: value }, url: value }],
          title,
          url: 'https://ourworldindata.org/grapher/a',
          view: {
            complete: true,
            dimensions: [
              { choices: choices.map((name) => ({ name, title: value })), name: value, title },
            ],
          },
        };
        const shown = renderDocumentation(result as Parameters<typeof renderDocumentation>[0]);
        expectSameDocumentation({ result, text: textOf([{ text: shown, type: 'text' }]) });
      }),
    );
  });
});
