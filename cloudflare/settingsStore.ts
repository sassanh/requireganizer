import type { SqlStorage } from "@cloudflare/workers-types/index";

import type { HostedJsonStore } from "storage/persistence/hostedJson";

/**
 * The spec owner's settings in a Durable Object's database: the agent
 * templates, with the providers' keys, the coding agents' session ids and
 * their MCP sessions. They belong to the spec owner, not to the project, so
 * they sit in their own table beside the project's.
 */
export class SettingsStore implements HostedJsonStore {
  private readonly sql: SqlStorage;

  constructor(sql: SqlStorage) {
    this.sql = sql;
    sql.exec("CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  }

  get(key: string): string | null {
    const row = this.sql.exec<{ value: string }>("SELECT value FROM setting WHERE key = ?", key).toArray()[0];
    return row?.value ?? null;
  }

  put(key: string, value: string): void {
    this.sql.exec(
      `INSERT INTO setting (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      value,
    );
  }
}
