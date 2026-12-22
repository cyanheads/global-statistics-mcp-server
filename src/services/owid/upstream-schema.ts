/**
 * @fileoverview Zod pieces shared by the upstream's JSON bodies. Its fields are often missing, null
 * or blank, and all three mean the same: not given.
 * @module services/owid/upstream-schema
 */

import { z } from '@cyanheads/mcp-ts-core';

/**
 * Text after an opening bracket, up to where it closes, with the address of a glossary popup when
 * one follows. The second group is that address's own closing parenthesis: with it, the match is a
 * link, and without it, any other text.
 */
const BRACKETED = /\[([^\]]+)(?:\](?:\(#dod:[^)]*(\)?))?)?/g;

/** Puts plain text in place of links to glossary popups, which lead nowhere outside the upstream's site. */
function withoutGlossaryLinks(text: string): string {
  return text.replace(BRACKETED, (match, label: string, linkEnd?: string) =>
    linkEnd ? label : match,
  );
}

/** Text, trimmed, or `undefined` when there is none. */
export const optionalText = z
  .string()
  .nullish()
  .transform((text) => (text && withoutGlossaryLinks(text.trim())) || undefined);

/** A number, or `undefined` when there is none. */
export const optionalNumber = z
  .number()
  .nullish()
  .transform((value) => value ?? undefined);

/** Markdown text. Some records split it into a list, which is put back together as bullets. */
export const optionalMarkdown = z.union([
  optionalText,
  z
    .array(z.string())
    .transform(
      (items) => items.map((item) => `- ${withoutGlossaryLinks(item)}`).join('\n') || undefined,
    ),
]);

/** Notes on where a series stops being comparable. */
export const annotationRecords = z
  .array(
    z.object({
      entities: z
        .array(z.string())
        .nullish()
        .transform((names) => names ?? undefined),
      text: z.string().transform(withoutGlossaryLinks),
      time: z
        .union([z.number(), z.string()])
        .nullish()
        .transform((time) => time ?? undefined),
      timeEnd: z
        .union([z.number(), z.string()])
        .nullish()
        .transform((time) => time ?? undefined),
    }),
  )
  .nullish()
  .transform((records) => records ?? []);
