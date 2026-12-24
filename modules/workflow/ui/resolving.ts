import type { WorkflowModule } from "../module";
import { perform } from "./context";

/** Resolve an open thread for the spec owner, who is told why when it cannot be. */
export async function resolveThread(module: WorkflowModule, threadId: string): Promise<void> {
  await perform(() => module.resolveThread(threadId), "The thread could not be resolved.");
}
