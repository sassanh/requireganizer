import type { FileBytes } from "storage";

import type { FilePersistence } from "./adapter";

/** Files kept in memory. */
export function memoryFiles(now: () => Date = () => new Date()): FilePersistence {
  const projects = new Map<string, Map<string, { bytes: FileBytes; writtenAt: number }>>();
  return {
    read: async (projectId, address) => projects.get(projectId)?.get(address)?.bytes ?? null,
    write: async (projectId, address, bytes) => {
      const files = projects.get(projectId) ?? new Map();
      files.set(address, { bytes, writtenAt: now().getTime() });
      projects.set(projectId, files);
    },
    link: async () => null,
    list: async (projectId) => [...(projects.get(projectId) ?? [])].map(([address, { writtenAt }]) => ({ address, writtenAt })),
    delete: async (projectId, addresses) => {
      for (const address of addresses) projects.get(projectId)?.delete(address);
    },
  };
}
