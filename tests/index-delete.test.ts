import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";

import type { SqlStorage } from "@cloudflare/workers-types/index";

import { IndexPersistence } from "../cloudflare/indexPersistence";
import { internalErrorResponse } from "../cloudflare/internal";

/** An index's SQL on SQLite in memory, by the part of the Durable Object's SQL the list uses. */
function indexSql(): SqlStorage {
  const db = new DatabaseSync(":memory:");
  const sql = {
    exec(query: string, ...bindings: unknown[]) {
      if (bindings.length === 0 && !/^\s*SELECT/i.test(query)) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const statement = db.prepare(query);
      if (/^\s*SELECT/i.test(query)) {
        const rows = statement.all(...(bindings as SQLInputValue[]));
        return { toArray: () => rows };
      }
      statement.run(...(bindings as SQLInputValue[]));
      return { toArray: () => [] };
    },
  };
  return sql as unknown as SqlStorage;
}

/** A list whose project objects answer each request with `answer`. */
function listAnswering(answer: () => Response): IndexPersistence {
  const sql = indexSql();
  const list = new IndexPersistence(sql, { account: () => "account", projectObject: () => ({ fetch: async () => answer() }) });
  sql.exec(
    "INSERT INTO listed_project (id, name, updated_at, created_at) VALUES (?, ?, ?, ?)",
    "p1",
    "Gone",
    "2026-12-15T00:00:00.000Z",
    "2026-12-15T00:00:00.000Z",
  );
  return list;
}

describe("deleting a project from the index", () => {
  it("lets the row go when the project's object no longer holds the project", async () => {
    const list = listAnswering(() => internalErrorResponse(404, { name: "ProjectStorageError", message: "That project no longer exists." }));
    await list.projects.delete("p1");
    assert.deepEqual(await list.projects.list(), []);
  });

  it("keeps the row when the object refuses for another reason", async () => {
    const list = listAnswering(() => internalErrorResponse(500, { name: "ProjectStorageError", message: "Could not delete the project." }));
    await assert.rejects(list.projects.delete("p1"), /Could not delete the project/);
    assert.deepEqual((await list.projects.list()).map(({ id }) => id), ["p1"]);
  });

  it("still refuses a rename of a project the object no longer holds", async () => {
    const list = listAnswering(() => internalErrorResponse(404, { name: "ProjectStorageError", message: "That project no longer exists." }));
    await assert.rejects(list.projects.rename("p1", "New"), /no longer exists/);
  });
});
