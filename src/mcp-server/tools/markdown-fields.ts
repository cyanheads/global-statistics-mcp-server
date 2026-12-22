/**
 * @fileoverview Renders a result's fields for `content[]`. Text the server didn't write is escaped
 * or put in a code literal, so it reads back as the raw value in `structuredContent`.
 * @module mcp-server/tools/markdown-fields
 */

import { escapeMarkdownInline, markdown } from '@cyanheads/mcp-ts-core/utils';

/**
 * One `**Label:** value` line, or none when the value is absent, so a list can take
 * `[labeled(…), labeled(…)].flat()`. The value is escaped as text unless `render` is given.
 */
export function labeled(label: string, value: boolean | number | string | undefined): string[];
export function labeled<T>(
  label: string,
  value: T | undefined,
  render: (value: T) => string,
): string[];
export function labeled<T>(
  label: string,
  value: T | undefined,
  render: (value: T) => string = (plain) => escapeMarkdownInline(String(plain)),
): string[] {
  return value === undefined ? [] : [`**${label}:** ${render(value)}`];
}

/**
 * A code literal, for a value the caller copies into another call. Escaping would change it. A value
 * with a line break is escaped all the same, because a literal would turn the break into a space.
 */
export function code(value: string): string {
  return /[\n\r]/.test(value) ? escapeOneLine(value) : markdown().inlineCode(value).build();
}

/** Code literals in a row, which keeps names that contain commas apart. */
export function codeList(values: readonly string[]): string {
  return values.length === 0 ? 'none' : values.map(code).join(', ');
}

/**
 * Text for a heading or a table cell, where a line break would end the line. It becomes a character
 * reference, which reads back as the line break.
 */
export function escapeOneLine(text: string): string {
  return escapeMarkdownInline(text).replaceAll('\\\n', '&#10;');
}

/** A code literal in a table cell, where `|` ends the cell even inside a literal. */
export function codeCell(value: string): string {
  return code(value).replaceAll('|', '\\|');
}
