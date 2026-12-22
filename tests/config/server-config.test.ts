/**
 * @fileoverview Tests for this server's environment variables: the switches read while the tools are
 * being defined, and the strict parse at startup that reports what the switches let pass.
 * @module tests/config/server-config.test
 */

import { parseConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getServerConfig, toolSwitches } from '@/config/server-config.js';

const DEFAULTS = { canvas: true, canvasUnset: true, clampLimits: true, dataframeDrop: false };

describe('toolSwitches', () => {
  it('has the documented defaults when nothing is set', () => {
    expect(toolSwitches({})).toEqual(DEFAULTS);
  });

  it.each([
    ['GLOBALSTATS_CLAMP_LIMITS', 'false', { clampLimits: false }],
    ['GLOBALSTATS_CLAMP_LIMITS', 'FALSE', { clampLimits: false }],
    ['GLOBALSTATS_CLAMP_LIMITS', '0', { clampLimits: false }],
    ['GLOBALSTATS_CLAMP_LIMITS', 'true', { clampLimits: true }],
    ['GLOBALSTATS_DATAFRAME_DROP_ENABLED', 'true', { dataframeDrop: true }],
    ['GLOBALSTATS_DATAFRAME_DROP_ENABLED', 'false', { dataframeDrop: false }],
    ['CANVAS_PROVIDER_TYPE', 'none', { canvas: false, canvasUnset: false }],
    ['CANVAS_PROVIDER_TYPE', 'duckdb', { canvas: true, canvasUnset: false }],
  ])('reads %s=%s', (name, value, change) => {
    expect(toolSwitches({ [name]: value })).toEqual({ ...DEFAULTS, ...change });
  });

  it.each([
    'GLOBALSTATS_CLAMP_LIMITS',
    'GLOBALSTATS_DATAFRAME_DROP_ENABLED',
    'CANVAS_PROVIDER_TYPE',
  ])('reads a blank %s, or a placeholder nobody filled in, as unset', (name) => {
    for (const value of ['', '  ', `\${${name}}`, `\${user_config.${name}}`])
      expect(toolSwitches({ [name]: value })).toEqual(DEFAULTS);
  });

  it.each([
    ['GLOBALSTATS_CLAMP_LIMITS', 'maybe'],
    ['GLOBALSTATS_DATAFRAME_DROP_ENABLED', 'maybe'],
    ['CANVAS_PROVIDER_TYPE', 'postgres'],
  ])('takes the default for the invalid %s=%s instead of throwing at import', (name, value) => {
    const { canvasUnset: _, ...switches } = toolSwitches({ [name]: value });
    expect(switches).toEqual({ canvas: true, clampLimits: true, dataframeDrop: false });
  });

  it('keeps the other settings when one is invalid', () => {
    const env = { CANVAS_PROVIDER_TYPE: 'none', GLOBALSTATS_CLAMP_LIMITS: 'maybe' };
    expect(toolSwitches(env)).toMatchObject({ canvas: false, clampLimits: true });
  });
});

describe('startup', () => {
  beforeEach(() => {
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', undefined);
    vi.stubEnv('GLOBALSTATS_DATAFRAME_DROP_ENABLED', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('has the documented defaults', () => {
    expect(getServerConfig()).toEqual({ clampLimits: true, dataframeDrop: false });
  });

  it('reads both settings', () => {
    vi.stubEnv('GLOBALSTATS_CLAMP_LIMITS', 'no');
    vi.stubEnv('GLOBALSTATS_DATAFRAME_DROP_ENABLED', 'yes');
    expect(getServerConfig()).toEqual({ clampLimits: false, dataframeDrop: true });
  });

  it.each(['GLOBALSTATS_CLAMP_LIMITS', 'GLOBALSTATS_DATAFRAME_DROP_ENABLED'])(
    'stops at an invalid %s and names it',
    (name) => {
      vi.stubEnv(name, 'maybe');
      expect(getServerConfig).toThrow(
        expect.objectContaining({
          code: JsonRpcErrorCode.ConfigurationError,
          message: expect.stringContaining(name),
        }),
      );
    },
  );

  it("leaves an invalid CANVAS_PROVIDER_TYPE to the framework's own parse", () => {
    expect(() => parseConfig({ CANVAS_PROVIDER_TYPE: 'postgres' })).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.ConfigurationError,
        message: expect.stringContaining('CANVAS_PROVIDER_TYPE'),
      }),
    );
  });
});
