import type { CallingAgent } from "./registry";

/** A tool of the agent interface, as a tool protocol lists it. */
export interface AgentToolDescription {
  name: string;
  description: string;
  /** JSON Schema of the tool's arguments: always an object schema. */
  inputSchema: Record<string, unknown>;
}

/** An image an agent is shown: its bytes in base64, and the type those bytes are. */
export interface ShownImage {
  mimeType: string;
  data: string;
}

/** What a tool of the agent interface answers: its text, and the images it shows the agent. */
export interface AgentToolAnswer {
  text: string;
  images: readonly ShownImage[];
}

/**
 * The work agents do on the project through the agent interface, which
 * another module provides: the Agents module serves it to every agent, and
 * lets a call through only once it knows the agent calling and that agent
 * may call.
 */
export interface WorkInterface {
  /** The tools an agent can call on the project now. */
  tools(): AgentToolDescription[];
  /** Run one of those tools for an agent, on the project open at the call, before anything is waited for, since the agent was let through for that one; resolves to its answer, or rejects with what the agent can act on. */
  call(name: string, args: Record<string, unknown>, agent: CallingAgent): Promise<AgentToolAnswer>;
  /** What every agent is told of that work as it connects, or as it is started. */
  instructions(): string;
}
