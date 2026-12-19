const CONNECT_BROWSER_TOOL = /(?:^|[_.:/-])preview_connect_browser$/;

/** `preview_connect_browser` under any provider's MCP naming (`mcp__t3-code__…`, `t3-code.…`). */
export function isConnectBrowserToolName(toolName: string | null | undefined): boolean {
  return toolName != null && CONNECT_BROWSER_TOOL.test(toolName);
}
