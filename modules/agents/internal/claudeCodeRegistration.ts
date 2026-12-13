import { createHash } from "node:crypto";
import { hostname } from "node:os";

import type { Implementation } from "@modelcontextprotocol/sdk/types.js";

import { registrationFor } from "../registration";
import type { Registration } from "../registry";

/**
 * What Claude Code tells of the coding agent it runs in this process: the
 * session it serves, as the hash the project keeps and as the id this
 * computer keeps apart from the project, and the tool, the computer and
 * whether the tool takes messages into its session.
 */
export function claudeCodeRegistration(client: Implementation | undefined): Registration {
  const session = process.env.CLAUDE_CODE_SESSION_ID;
  const sessionId = session == null || session.length === 0 ? null : session;
  return registrationFor(client, {
    session: sessionId == null ? null : createHash("sha256").update(sessionId).digest("hex"),
    sessionId,
    host: hostname(),
  });
}
