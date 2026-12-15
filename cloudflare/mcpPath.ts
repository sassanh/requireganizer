/**
 * Where a coding agent reaches a project over MCP: this, then the project's
 * id. Each project has an address of its own, as a protected resource is
 * named by its path, never by a query, so a connector signs in to one project
 * and its tools reach that project alone.
 */
export const MCP_PATH_PREFIX = "/mcp/";

/** The project an MCP address names; null when the path is not one. */
export function projectOfMcpPath(pathname: string): string | null {
  if (!pathname.startsWith(MCP_PATH_PREFIX)) return null;
  const rest = pathname.slice(MCP_PATH_PREFIX.length);
  if (rest.length === 0 || rest.includes("/")) return null;
  try {
    const id = decodeURIComponent(rest);
    return id.length > 0 ? id : null;
  } catch {
    return null;
  }
}
