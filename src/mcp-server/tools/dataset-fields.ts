/**
 * @fileoverview The fields that several dataset tools share: the `dataset` input of those that read
 * values, and the output fields with the builders that fill them and how each reads in `content[]`.
 * @module mcp-server/tools/dataset-fields
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  escapeMarkdownInline,
  type MarkdownBuilder,
  markdownLink,
} from '@cyanheads/mcp-ts-core/utils';
import type { Annotation } from '@/services/owid/annotations.js';
import type { Credit } from '@/services/owid/credit.js';
import type { ColumnSpec, TableEntity } from '@/services/owid/data-table.js';
import type { DatasetLoad } from '@/services/owid/dataset-service.js';
import type { EntityMiss } from '@/services/owid/entity-resolver.js';
import { code, codeList, escapeOneLine, labeled } from './markdown-fields.js';
import { datasetText } from './text-input.js';

/** The `dataset` input of the tools that read values. */
export const datasetInput = datasetText.describe(
  'The dataset value of a search hit: a chart (life-expectancy), a chart with its view (electricity-mix?frequency=annual&metric=share_of_generation&source=solar) or an indicator (indicator:1118466). A chart URL works too. A multi-view chart needs every dimension: its slug alone is refused, with the choices.',
);

/** Which dataset was served, for every tool that takes one. */
export const headingFields = {
  dataset: z
    .string()
    .describe('The dataset served. Pass it to the other globalstats tools for the same data.'),
  redirectedFrom: z
    .string()
    .optional()
    .describe('The dataset asked for, when Our World in Data has moved it to the one served.'),
  title: z.string().describe('Title of the dataset.'),
  subtitle: z.string().optional().describe('What the dataset shows and how it is measured.'),
  note: z
    .string()
    .optional()
    .describe('A caution about the whole dataset, such as where the method changed.'),
  url: z.string().describe('Public address of the dataset.'),
};

/** Notes on where a series stops being comparable. */
export const annotationsField = z
  .array(
    z
      .object({
        columns: z
          .array(z.string().describe('A column name.'))
          .describe('Names of the columns it is about.'),
        text: z.string().describe('The note, as its source wrote it.'),
        entities: z
          .array(z.string().describe('An entity name.'))
          .optional()
          .describe('The entities it is about. Absent when it covers all of them.'),
        from: z
          .string()
          .optional()
          .describe('First time it covers. Absent, with to, when it covers every time.'),
        to: z
          .string()
          .optional()
          .describe('Last time it covers. The same as from for a break at one time.'),
      })
      .describe('A note on a break in method or another limit on comparison.'),
  )
  .describe(
    'Notes from the source on breaks in method. A break dated 2022 separates 2022 from what came before it.',
  );

/** Who has to be credited. */
export const creditField = z
  .object({
    publisher: z.string().describe('Who published the data.'),
    license: z.string().describe("Licence of the publisher's own work."),
    url: z.string().describe('Page to link to.'),
    citations: z
      .array(
        z
          .object({
            text: z.string().describe('The original producers and who processed their data.'),
            columns: z
              .array(z.string().describe('A column name.'))
              .describe('Names of the columns it credits.'),
          })
          .describe('One credit line.'),
      )
      .describe('The original producers, who are credited along with the publisher.'),
  })
  .describe('Credit to give when using the data: the publisher and every original producer.');

/** Which entity a row or a change is about. */
export const entityFields = {
  entity: z.string().describe('Name of the entity, spelled as in the dataset.'),
  code: z.string().optional().describe('ISO alpha-3 or OWID_ code. Absent when it has none.'),
  kind: z
    .enum(['aggregate', 'country', 'other'])
    .describe(
      'country, also for a state that no longer exists (isFormer), aggregate for a group of countries such as World, a continent or an income group, or other for anything else: a part of a country, a remainder such as Rest of World, or a group that is not known to be one.',
    ),
  isFormer: z
    .boolean()
    .optional()
    .describe(
      'True for a country that no longer exists, such as the USSR. The countries that replaced it can have values for the same times, so adding up every country counts the place twice. Absent on everything else, and on a former state under a name this server does not know, whose kind is other.',
    ),
};

/** The fields every tool that returns values has. */
export const dataFields = {
  ...headingFields,
  timeKind: z
    .enum(['day', 'decade', 'month', 'quarter', 'week', 'year'])
    .describe('What one time in this dataset is.'),
  retrievedAt: z
    .string()
    .describe(
      'When the values were fetched. Pages with different values here may not fit together.',
    ),
  columns: z
    .array(
      z
        .object({
          name: z.string().describe('Name of the column. Titles can repeat, names do not.'),
          title: z.string().describe('What the column is called.'),
          description: z
            .string()
            .optional()
            .describe('Definition of what is measured. Absent when the source gives none.'),
          unit: z
            .string()
            .optional()
            .describe('Unit of the values. Absent for text and when the source gives none.'),
          type: z.enum(['number', 'text']).describe('What the values are.'),
          isProjection: z
            .boolean()
            .describe('True when the values are projections and not observations.'),
          indicator: z
            .string()
            .optional()
            .describe('The indicator behind the column, which can be passed as dataset.'),
          timespan: z
            .string()
            .optional()
            .describe('Period the source covers. Absent when it does not say.'),
          lastUpdated: z.string().optional().describe('When the source was last updated.'),
        })
        .describe('A column of the result.'),
    )
    .describe('Every column of the result, with its definition and unit.'),
  annotations: annotationsField,
  unmatched: z
    .array(
      z
        .object({
          input: z.string().describe('The name as it was given.'),
          reason: z
            .enum(['not_in_dataset', 'unknown'])
            .describe(
              'not_in_dataset for a place this dataset does not cover, unknown for a name that fits no place or more than one.',
            ),
          suggestions: z
            .array(z.string().describe('An entity name.'))
            .describe('Similar names this dataset has, likeliest first.'),
        })
        .describe('A name that matched no entity.'),
    )
    .describe('The named entities that were not found.'),
  credit: creditField,
};

type HeadingFields = z.infer<z.ZodObject<typeof headingFields>>;
type DataFields = z.infer<z.ZodObject<typeof dataFields>>;
type EntityFields = z.infer<z.ZodObject<typeof entityFields>>;

/** Fills {@link dataFields}. `columns`, `annotations` and `credit` are for the result's columns only. */
export function describeData(
  { dataset, redirectedFrom }: DatasetLoad,
  parts: {
    readonly annotations: readonly Annotation[];
    readonly columns: readonly ColumnSpec[];
    readonly credit: Credit;
    readonly unmatched: readonly EntityMiss[];
  },
): DataFields {
  const { note, subtitle, title, url } = dataset;
  return {
    dataset: dataset.dataset,
    ...(redirectedFrom !== undefined && { redirectedFrom }),
    title,
    ...(subtitle !== undefined && { subtitle }),
    ...(note !== undefined && { note }),
    url,
    timeKind: dataset.table.timeAxis.kind,
    retrievedAt: dataset.retrievedAt,
    columns: parts.columns.map(describeColumn),
    annotations: describeAnnotations(parts.annotations),
    unmatched: parts.unmatched.map(({ input, reason, suggestions }) => ({
      input,
      reason,
      suggestions: [...suggestions],
    })),
    credit: describeCredit(parts.credit),
  };
}

/** Fills {@link annotationsField}. */
export function describeAnnotations(
  annotations: readonly Annotation[],
): z.infer<typeof annotationsField> {
  return annotations.map(({ columns, entities, ...rest }) => ({
    ...rest,
    columns: [...columns],
    ...(entities && { entities: [...entities] }),
  }));
}

/** Fills {@link creditField}. */
export function describeCredit({ citations, ...rest }: Credit): z.infer<typeof creditField> {
  return {
    ...rest,
    citations: citations.map(({ columns, text }) => ({ columns: [...columns], text })),
  };
}

/** Fills {@link entityFields}. */
export function describeEntity(entity: TableEntity): EntityFields {
  const { code: entityCode, isFormer, kind, name } = entity;
  return {
    entity: name,
    ...(entityCode !== undefined && { code: entityCode }),
    kind,
    ...(isFormer && { isFormer }),
  };
}

function describeColumn(column: ColumnSpec): DataFields['columns'][number] {
  const { description, indicatorId, lastUpdated, name, role, timespan, title, unit } = column;
  return {
    name,
    title,
    ...(description !== undefined && { description }),
    ...(unit !== undefined && { unit }),
    type: column.valueType,
    isProjection: role === 'projection',
    ...(indicatorId !== undefined && { indicator: `indicator:${indicatorId}` }),
    ...(timespan !== undefined && { timespan }),
    ...(lastUpdated !== undefined && { lastUpdated }),
  };
}

/**
 * Renders {@link headingFields}, with the lines a tool adds after them.
 *
 * @param extra - Finished Markdown lines, as `labeled()` gives them.
 */
export function renderHeading(
  text: MarkdownBuilder,
  { dataset, note, redirectedFrom, subtitle, title, url }: HeadingFields,
  extra: readonly string[] = [],
): void {
  text
    .h2(escapeOneLine(title))
    .list(
      [
        labeled('Dataset', dataset, code),
        labeled('Moved from', redirectedFrom, code),
        labeled('Subtitle', subtitle),
        labeled('Note', note),
        labeled('URL', url, (address) => markdownLink('Open the dataset', address)),
        extra,
      ].flat(),
    );
}

/** Renders the parts of {@link dataFields} that explain the values, up to the values themselves. */
export function renderDataContext(text: MarkdownBuilder, result: DataFields): void {
  renderHeading(text, result, [
    ...labeled('Time unit', result.timeKind),
    ...labeled('Retrieved at', result.retrievedAt),
  ]);
  text.h3('Columns');
  for (const column of result.columns) {
    text
      .h4(code(column.name))
      .list(
        [
          labeled('Title', column.title),
          labeled('Definition', column.description),
          labeled('Unit', column.unit),
          labeled('Type', column.type),
          labeled('Projection', column.isProjection),
          labeled('Indicator', column.indicator, code),
          labeled('Period', column.timespan),
          labeled('Last updated', column.lastUpdated),
        ].flat(),
      );
  }
  renderAnnotations(text, result.annotations);
  renderUnmatched(text, result.unmatched);
}

/** Headings for {@link entityCells}. */
export const ENTITY_HEADINGS: readonly string[] = ['Entity', 'Code', 'Kind'];

/** Table cells for {@link entityFields}. */
export function entityCells({ code: entityCode, entity, ...what }: EntityFields): string[] {
  return [escapeOneLine(entity), escapeOneLine(entityCode ?? ''), kindText(what)];
}

/** An entity's kind as text, with the mark of a former state. */
export function kindText({ isFormer, kind }: Pick<EntityFields, 'isFormer' | 'kind'>): string {
  return isFormer ? `${kind} (former)` : kind;
}

/** Renders {@link annotationsField}, or nothing when there are none. */
export function renderAnnotations(
  text: MarkdownBuilder,
  annotations: z.infer<typeof annotationsField>,
): void {
  if (annotations.length === 0) return;
  text.h3('Notes on comparability');
  for (const [index, annotation] of annotations.entries()) {
    text
      .h4(`Note ${index + 1}`)
      .list(
        [
          labeled('Text', annotation.text),
          labeled('Columns', annotation.columns, codeList),
          labeled('Entities', annotation.entities, codeList),
          labeled('From', annotation.from),
          labeled('To', annotation.to),
        ].flat(),
      );
  }
}

/** Renders {@link creditField}. */
export function renderCredit(text: MarkdownBuilder, credit: z.infer<typeof creditField>): void {
  text
    .h3('Credit')
    .list([
      ...labeled('Publisher', credit.publisher),
      ...labeled('License', credit.license),
      ...labeled('Link', credit.url, (url) => markdownLink('Our World in Data', url)),
      ...credit.citations.flatMap((citation) => [
        ...labeled('Citation', citation.text),
        ...labeled('For columns', citation.columns, codeList),
      ]),
    ]);
}

function renderUnmatched(text: MarkdownBuilder, unmatched: DataFields['unmatched']): void {
  if (unmatched.length === 0) return;
  text.h3('Named entities not found').list(
    unmatched.map(({ input, reason, suggestions }) => {
      const name = escapeMarkdownInline(input);
      return `"${name}" (${reason}). Similar names: ${codeList(suggestions)}`;
    }),
  );
}
