import type { Implementation } from "@modelcontextprotocol/sdk/types.js";

import type { ConnectionDetails } from "./record";
import type { Registration } from "./registry";

/**
 * What a connection tells of its coding tool: the tool and its version, the
 * computer it connects from, whether the tool tells a session, and whether
 * the project can send a message into that session.
 */
function connectionDetails(
  client: Implementation | undefined,
  host: string | null,
  sessionless: boolean,
): ConnectionDetails {
  return {
    tool: client?.name ?? null,
    toolVersion: client?.version ?? null,
    host,
    sessionless,
    // Claude Code lets the project send a message into a session through its channels.
    reachable: client?.name === "claude-code",
  };
}

/**
 * What a coding tool is registered as: the session it tells, if any, the
 * computer it connects from, and what its connection tells of it. A tool
 * that tells no session is known by the id the project gives it.
 */
export function registrationFor(
  client: Implementation | undefined,
  connection: { session: string | null; sessionId: string | null; host: string | null },
): Registration {
  return {
    session: connection.session,
    sessionId: connection.sessionId,
    details: connectionDetails(client, connection.host, connection.sessionId == null),
  };
}

/** A coding tool that tells no session of its own: known by the id the project gives it. */
export function sessionlessRegistration(client: Implementation | undefined): Registration {
  return registrationFor(client, { session: null, sessionId: null, host: null });
}
