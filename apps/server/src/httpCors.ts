import { DESKTOP_URL_SCHEMES } from "@t3tools/brand";
import { ORCHESTRATION_PROTOCOL_HEADER } from "@t3tools/contracts";

export const browserApiCorsAllowedMethods = ["GET", "POST", "OPTIONS"] as const;
export const browserApiCorsAllowedHeaders = [
  "authorization",
  "b3",
  "traceparent",
  "content-type",
  "dpop",
  ORCHESTRATION_PROTOCOL_HEADER,
] as const;

// Every Zerobit desktop channel's renderer origin (zerobit://app, ...); never stock T3 Code's.
export const DESKTOP_RENDERER_ORIGINS: ReadonlyArray<string> = DESKTOP_URL_SCHEMES.map(
  (scheme) => `${scheme}://app`,
);

/** MCP refuses every browser Origin with 403, so the browser CORS layer must not answer for it. */
export const MCP_HTTP_PATH = "/mcp";
