/**
 * @fileoverview The environment variables this server adds, and the switches that shape its tool list.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const DEFAULTS = { canvasProviderType: 'duckdb', clampLimits: true, dataframeDrop: false } as const;

const ServerConfigSchema = z.object({
  clampLimits: z
    .stringbool()
    .default(DEFAULTS.clampLimits)
    .describe('Serve an over-cap limit or place list at its cap with a notice. False rejects it.'),
  dataframeDrop: z
    .stringbool()
    .default(DEFAULTS.dataframeDrop)
    .describe('Register globalstats_dataframe_drop.'),
});

const SERVER_ENV = {
  clampLimits: 'GLOBALSTATS_CLAMP_LIMITS',
  dataframeDrop: 'GLOBALSTATS_DATAFRAME_DROP_ENABLED',
};

/** An unreadable value takes its default here, because this runs at import, where a throw is a raw stack. */
const ToolSwitchSchema = z.object({
  canvasProviderType: z
    .enum(['none', 'duckdb'])
    .optional()
    .catch(DEFAULTS.canvasProviderType)
    .describe('Framework variable. Absent when the operator left it unset.'),
  clampLimits: ServerConfigSchema.shape.clampLimits.catch(DEFAULTS.clampLimits),
  dataframeDrop: ServerConfigSchema.shape.dataframeDrop.catch(DEFAULTS.dataframeDrop),
});

/** Why a tool that needs SQL is disabled when SQL is off. */
export const SQL_OFF = {
  reason: 'SQL is turned off in this deployment.',
  hint: 'CANVAS_PROVIDER_TYPE=duckdb',
} as const;

/** This server's own settings, fully validated. */
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

/** The settings that decide which tools and parameters exist. */
export interface ToolSwitches {
  /** SQL is on: the dataframe tools and `stage` exist. */
  readonly canvas: boolean;
  /** `CANVAS_PROVIDER_TYPE` was not set, so the entry point supplies this server's default. */
  readonly canvasUnset: boolean;
  /** An over-cap `limit` or place list is served at its cap; when false the schema rejects it. */
  readonly clampLimits: boolean;
  /** The operator asked for `globalstats_dataframe_drop`. It still needs `canvas`. */
  readonly dataframeDrop: boolean;
}

/**
 * Parses this server's settings strictly. Call it in `setup()`, where the framework turns the
 * `ConfigurationError` for an invalid value into a startup banner naming the variable.
 */
export function getServerConfig(): ServerConfig {
  return parseEnvConfig(ServerConfigSchema, SERVER_ENV);
}

/**
 * Reads the switches while the tool definitions are being imported, before `createApp()`. It never
 * throws for an invalid value: {@link getServerConfig} and the framework's own parse report that.
 *
 * @param env - Read as given in a test. Omitted, it is `process.env` with `./.env` loaded first.
 */
export function toolSwitches(env?: Record<string, string | undefined>): ToolSwitches {
  const { canvasProviderType, clampLimits, dataframeDrop } = parseEnvConfig(
    ToolSwitchSchema,
    { ...SERVER_ENV, canvasProviderType: 'CANVAS_PROVIDER_TYPE' },
    env,
  );
  return {
    canvas: (canvasProviderType ?? DEFAULTS.canvasProviderType) === 'duckdb',
    canvasUnset: canvasProviderType === undefined,
    clampLimits,
    dataframeDrop,
  };
}
