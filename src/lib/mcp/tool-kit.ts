import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { createServiceClient } from "../supabase/service";
import type { McpEndpoint } from "./auth";

type ServiceClient = ReturnType<typeof createServiceClient>;

/** What a feature module needs to register its tools on the shared MCP server. */
export type ToolKit = {
  server: McpServer;
  /** Which connector is calling: "primary" is ChatGPT, "claude" is Claude. */
  endpoint: McpEndpoint;
  /** Checks the OAuth scope and the per-actor quota, then runs the tool with a service client. */
  authorized(scope: string, tool: (client: ServiceClient, actor: string) => Promise<CallToolResult>): Promise<CallToolResult>;
  result(data: Record<string, unknown>): CallToolResult;
  failure(message: string): CallToolResult;
  auditRead(client: ServiceClient, actor: string, action: string, resourceType: string, resourceId?: string): Promise<void>;
  readScope: string;
  writeScope: string;
  readAnnotations: { readOnlyHint: boolean; openWorldHint: boolean };
  writeAnnotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  readSecurity: { securitySchemes: { type: string; scopes: string[] }[] };
  writeSecurity: { securitySchemes: { type: string; scopes: string[] }[] };
};

export type ToolModule = {
  /** Names of this module's tools that need the write scope. Every other tool it registers is read-only. */
  writeTools: readonly string[];
  register(kit: ToolKit): void;
};
