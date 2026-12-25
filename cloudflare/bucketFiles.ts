import { bucketLink } from "cloudflare/bucketLinks";
import type { Env } from "cloudflare/env";
import type { FilePersistence, StoredFile } from "storage/persistence/adapter";

/** How many files the bucket deletes at once. */
const DELETED_AT_ONCE = 1000;

/** The files of one account's projects in the deployment's bucket, each under the account, its project and its address. */
export function bucketFiles(env: Env, account: string): FilePersistence {
  const bucket = env.FILES;
  const prefixOf = (projectId: string): string => `${account}/${encodeURIComponent(projectId)}/`;
  return {
    read: async (projectId, address) => {
      const file = await bucket.get(prefixOf(projectId) + address);
      return file == null ? null : new Uint8Array(await file.arrayBuffer());
    },
    write: async (projectId, address, bytes) => {
      await bucket.put(prefixOf(projectId) + address, bytes);
    },
    link: (projectId, address) => bucketLink(env, prefixOf(projectId) + address),
    list: async (projectId) => {
      const prefix = prefixOf(projectId);
      const files: StoredFile[] = [];
      let cursor: string | undefined;
      do {
        const listed = await bucket.list({ prefix, cursor });
        for (const { key, uploaded } of listed.objects) files.push({ address: key.slice(prefix.length), writtenAt: uploaded.getTime() });
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor != null);
      return files;
    },
    delete: async (projectId, addresses) => {
      const prefix = prefixOf(projectId);
      for (let start = 0; start < addresses.length; start += DELETED_AT_ONCE) {
        await bucket.delete(addresses.slice(start, start + DELETED_AT_ONCE).map((address) => prefix + address));
      }
    },
  };
}
