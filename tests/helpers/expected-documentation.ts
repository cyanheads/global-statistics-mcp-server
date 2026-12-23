/**
 * @fileoverview Reads documentation through `globalstats_describe_dataset` as a client does, and
 * checks each time that `content[]` shows what `structuredContent` holds.
 * @module tests/helpers/expected-documentation
 */

import { expect } from 'vitest';
import { describeDatasetTool } from '@/mcp-server/tools/definitions/describe-dataset.tool.js';
import { type Answer, answer, noticeOf, type ToolInput } from './dataset-tool.js';
import {
  type CreditResult,
  creditPart,
  type DatasetHeading,
  headingFields,
  type KindResult,
  kindShown,
  labeled,
  listed,
  type NoteResult,
  noteParts,
  part,
} from './expected-parts.js';
import { type ReadPart, readParts } from './markdown-reader.js';

/** One of `columns` in `structuredContent`. */
export interface ColumnResult {
  readonly annotationCount?: number;
  readonly citation?: string;
  readonly description?: string;
  readonly indicator?: string;
  readonly isLabel?: boolean;
  readonly isProjection?: boolean;
  readonly keyPoints?: string;
  readonly lastUpdated?: string;
  readonly name: string;
  readonly nextUpdate?: string;
  readonly processing?: string;
  readonly producerDescription?: string;
  readonly timespan?: string;
  readonly title: string;
  readonly type: string;
  readonly unit?: string;
}

/** What `structuredContent` holds. */
export interface DocumentationResult extends DatasetHeading {
  readonly annotations?: NoteResult[];
  readonly columns?: ColumnResult[];
  readonly columnsWithoutRecord?: string[];
  readonly coverage?: {
    readonly aggregatesCount: number;
    readonly countriesCount: number;
    readonly entityCount: number;
    readonly first?: string;
    readonly last?: string;
    readonly otherCount: number;
    readonly timeCount: number;
    readonly timeKind: string;
  };
  readonly credit: CreditResult;
  readonly entities?: (KindResult & { readonly code?: string; readonly name: string })[];
  readonly notice?: string;
  readonly producers?: {
    readonly accessed?: string;
    readonly citation?: string;
    readonly columns: string[];
    readonly license?: { readonly name?: string; readonly url?: string };
    readonly producer?: string;
    readonly published?: string;
    readonly title?: string;
    readonly url?: string;
  }[];
  readonly redistributable?: boolean;
  readonly view?: {
    readonly complete: boolean;
    readonly dimensions: {
      readonly choices: { readonly name: string; readonly title?: string }[];
      readonly name: string;
      readonly selected?: string;
      readonly title?: string;
    }[];
  };
}

/** Reads a description that must be there. Both surfaces are known to hold the same afterwards. */
export async function readDocumentation(input: ToolInput): Promise<DocumentationResult> {
  const documentation = await answer<DocumentationResult>(describeDatasetTool, input);
  expectSameDocumentation(documentation);
  noticeOf(documentation);
  return documentation.result;
}

/** Every value of the result is in the text, under its label, and nothing else is. */
export function expectSameDocumentation({ result, text }: Answer<DocumentationResult>): void {
  const { annotations, entities } = result;
  const [body = ''] = text.split('\n\n\n');
  const heading = [
    ...headingFields(result),
    ...labeled(['Redistributable', result.redistributable]),
  ];
  expect(readParts(body)).toEqual({
    [result.title]: part({ fields: heading }),
    ...viewParts(result),
    ...coverageParts(result),
    ...columnParts(result),
    ...(annotations?.length === 0
      ? { 'Notes on comparability': part({ paragraphs: ['The source has none.'] }) }
      : noteParts(annotations ?? [])),
    ...producerParts(result),
    ...(entities && {
      [`Entities of the indicators (${entities.length})`]: part({
        items: entities.map(
          ({ code, name, ...what }) =>
            `${name}${code === undefined ? '' : ` (${code})`}: ${kindShown(what)}`,
        ),
      }),
    }),
    ...creditPart(result.credit),
  });
}

function viewParts({ view }: DocumentationResult): Record<string, ReadPart> {
  if (!view) return {};
  return {
    View: part({ fields: labeled(['Complete', view.complete]) }),
    ...Object.fromEntries(
      view.dimensions.map(({ choices, name, selected, title }) => [
        `View > Dimension ${name}`,
        part({
          fields: labeled(['Title', title], ['Selected', selected]),
          items: choices.map((choice) =>
            choice.title === undefined ? choice.name : `${choice.name}: ${choice.title}`,
          ),
          paragraphs: [`**Choices:** ${choices.length}`],
        }),
      ]),
    ),
  };
}

function coverageParts({ coverage }: DocumentationResult): Record<string, ReadPart> {
  if (!coverage) return {};
  return {
    'Coverage of the indicators': part({
      fields: labeled(
        ['Time unit', coverage.timeKind],
        ['First time', coverage.first],
        ['Last time', coverage.last],
        ['Times', coverage.timeCount],
        ['Entities', coverage.entityCount],
        ['Countries', coverage.countriesCount],
        ['Aggregates', coverage.aggregatesCount],
        ['Other entities', coverage.otherCount],
      ),
    }),
  };
}

/** Blank lines between paragraphs count as one, in a long text as in its quote. */
const paragraphsOf = (text: string): string => text.replace(/\n\s*\n/g, '\n\n').trim();

function columnParts({ columns, columnsWithoutRecord }: DocumentationResult) {
  if (!columns) return {};
  return {
    Columns: part({ fields: labeled(['Columns without a record', listed(columnsWithoutRecord)]) }),
    ...Object.fromEntries(
      columns.map((column) => {
        const long = labeled(
          ['Key points', column.keyPoints],
          ['Processing', column.processing],
          ["Producer's description", column.producerDescription],
        );
        return [
          `Columns > ${column.name}`,
          part({
            fields: labeled(
              ['Title', column.title],
              ['Definition', column.description],
              ['Unit', column.unit],
              ['Type', column.type],
              ['Projection', column.isProjection],
              ['Label', column.isLabel],
              ['Indicator', column.indicator],
              ['Period', column.timespan],
              ['Last updated', column.lastUpdated],
              ['Next update', column.nextUpdate],
              ['Notes on comparability', column.annotationCount],
              ['Citation', column.citation],
            ),
            paragraphs: long.map(([label]) => `**${label}:**`),
            quotes: long.map(([, value]) => paragraphsOf(value)),
          }),
        ];
      }),
    ),
  };
}

function producerParts({ producers = [] }: DocumentationResult): Record<string, ReadPart> {
  if (producers.length === 0) return {};
  return {
    'Original producers': part(),
    ...Object.fromEntries(
      producers.map((source, index) => [
        `Original producers > Source ${index + 1}`,
        part({
          fields: labeled(
            ['Producer', source.producer],
            ['Title', source.title],
            ['Citation', source.citation],
            ['URL', source.url],
            ['License', source.license?.name],
            ['License terms', source.license?.url],
            ['Published', source.published],
            ['Accessed', source.accessed],
            ['For columns', listed(source.columns)],
          ),
        }),
      ]),
    ),
  };
}
