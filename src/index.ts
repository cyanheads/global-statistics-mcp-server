#!/usr/bin/env node
/**
 * @fileoverview global-statistics-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig, toolSwitches } from './config/server-config.js';
import { buildInstructions } from './mcp-server/instructions.js';
import { dataframeDescribeTool } from './mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeDropTool } from './mcp-server/tools/definitions/dataframe-drop.tool.js';
import { dataframeQueryTool } from './mcp-server/tools/definitions/dataframe-query.tool.js';
import { describeDatasetTool } from './mcp-server/tools/definitions/describe-dataset.tool.js';
import { getDataTool } from './mcp-server/tools/definitions/get-data.tool.js';
import { rankEntitiesTool } from './mcp-server/tools/definitions/rank-entities.tool.js';
import { searchChartsTool } from './mcp-server/tools/definitions/search-charts.tool.js';
import { searchIndicatorsTool } from './mcp-server/tools/definitions/search-indicators.tool.js';
import { initCanvasBridge } from './services/canvas/canvas-bridge.js';
import { initChartService } from './services/owid/chart-service.js';
import { initDatasetService } from './services/owid/dataset-service.js';
import { initIndicatorService } from './services/owid/indicator-service.js';
import { OwidClient } from './services/owid/owid-client.js';
import { initSearchService } from './services/owid/search-service.js';

// The framework leaves the canvas off unless told otherwise. SQL is part of this server.
if (toolSwitches().canvasUnset) process.env.CANVAS_PROVIDER_TYPE = 'duckdb';

await createApp({
  name: 'global-statistics-mcp-server',
  title: 'global-statistics-mcp-server',
  // Sends nothing unless the user sets MCP_USAGE_REPORTING=true.
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  // No tool asks the caller for input mid-call, so HTTP needs no sessions.
  sessionMode: 'stateless',
  instructions: buildInstructions(toolSwitches()),
  skills: 'skills',
  tools: [
    searchChartsTool,
    searchIndicatorsTool,
    describeDatasetTool,
    getDataTool,
    rankEntitiesTool,
    dataframeDescribeTool,
    dataframeQueryTool,
    dataframeDropTool,
  ],
  setup({ canvas, config }) {
    // Reports an invalid variable at startup; the tool definitions read theirs leniently at import.
    getServerConfig();
    // One client for every service, since requests are paced per client.
    const client = new OwidClient({ version: config.mcpServerVersion });
    initSearchService(client);
    initDatasetService(initChartService(client), initIndicatorService(client));
    if (canvas) {
      // Over HTTP without auth, every caller is one tenant and so shares one canvas.
      const isShared = config.mcpTransportType === 'http' && config.mcpAuthMode === 'none';
      initCanvasBridge(canvas, {
        canListTables: !isShared,
        recordTtlSeconds: Math.ceil(config.canvas.absoluteCapMs / 1000),
      });
    }
  },
});
