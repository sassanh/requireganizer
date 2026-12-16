import type {
  ClientConnection,
  ClientConnectionListener,
  ClientMessage,
  HostEndpoint,
  HostLinkOptions,
  HostMessage,
} from "./protocol";

/**
 * Link a client to a host in the same page. Each message is serialized when
 * sent and delivered in a later microtask, in order, so the in-process link
 * imposes what a socket would: JSON-only values and no synchronous answers.
 * The host may end it, which its client hears as a lost connection.
 */
export function linkInProcess(host: HostEndpoint, options?: Omit<HostLinkOptions, "end">): ClientConnection {
  const listeners = new Set<ClientConnectionListener>();
  let closed = false;

  const hostLink = host.connect(
    (message: HostMessage) => {
      const wire = JSON.stringify(message);
      queueMicrotask(() => {
        if (closed) return;
        const received = JSON.parse(wire) as HostMessage;
        for (const listener of listeners) listener.message(received);
      });
    },
    {
      ...options,
      end: () => {
        if (closed) return;
        closed = true;
        const notified = [...listeners];
        listeners.clear();
        hostLink.close();
        for (const listener of notified) listener.closed({ retry: true, message: "The connection to the project host ended. Reconnecting…" });
      },
    },
  );

  return {
    send(message: ClientMessage, onSent?: (fraction: number) => void): void {
      if (closed) throw new Error("The connection to the project host is closed.");
      const wire = JSON.stringify(message);
      queueMicrotask(() => {
        if (closed) return;
        onSent?.(1);
        hostLink.receive(JSON.parse(wire) as ClientMessage);
      });
    },
    subscribe(listener: ClientConnectionListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close(): void {
      if (closed) return;
      closed = true;
      listeners.clear();
      hostLink.close();
    },
  };
}
