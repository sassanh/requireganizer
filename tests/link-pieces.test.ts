import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  connectWebSocket,
  FrameJoiner,
  framesOf,
  framesOfParts,
  type ClientMessage,
  type HostEndpoint,
  type HostMessage,
  type LinkClosed,
  jsonStringParts,
  type LinkSocket,
  PIECE_LENGTH,
  serveHostLink,
} from "../shared/connection";

/** A text far longer than one frame, with characters outside the basic plane where pieces end. */
function longText(units: number): string {
  return "😀a".repeat(Math.ceil(units / 3)).slice(0, units);
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** A socket a test drives: what the page sends, and frames the host sends it. */
function fakeSocket(): LinkSocket & { sent: string[]; deliver(data: unknown): void; closedWith: number[] } {
  const listeners: Record<string, ((event: never) => void)[]> = { open: [], message: [], close: [] };
  const socket = {
    readyState: 1,
    OPEN: 1,
    sent: [] as string[],
    closedWith: [] as number[],
    send(data: string) {
      socket.sent.push(data);
    },
    close(code?: number) {
      socket.closedWith.push(code ?? 1005);
    },
    addEventListener(type: string, listener: (event: never) => void) {
      listeners[type].push(listener);
    },
    deliver(data: unknown) {
      for (const listener of listeners.message) listener({ data } as never);
    },
  };
  return socket as unknown as LinkSocket & { sent: string[]; deliver(data: unknown): void; closedWith: number[] };
}

describe("a link's long messages go in pieces", () => {
  it("leaves a message that fits as it is", () => {
    assert.deepEqual(framesOf('{"a":1}'), ['{"a":1}']);
  });

  it("splits a long message into frames that each stay under 1 MiB and join back to it", () => {
    const wire = JSON.stringify({ type: "response", id: 1, ok: true, value: longText(PIECE_LENGTH * 3 + 7) });
    const frames = framesOf(wire);
    assert.ok(frames.length > 3);
    for (const frame of frames) assert.ok(utf8Bytes(frame) < 1024 * 1024, "a frame is over 1 MiB");
    // No frame ends in half a character, which UTF-8 could not carry.
    for (const frame of frames) assert.equal(Buffer.from(frame, "utf8").toString("utf8"), frame);
    const joiner = new FrameJoiner();
    const joined = frames.map((frame) => joiner.receive(frame));
    assert.deepEqual(joined.slice(0, -1), frames.slice(0, -1).map(() => null));
    assert.equal(joined.at(-1), wire);
  });

  it("refuses a whole message among another's pieces, and a last piece with none before it", () => {
    const joiner = new FrameJoiner();
    joiner.receive("+abc");
    assert.throws(() => joiner.receive('{"a":1}'));
    assert.throws(() => new FrameJoiner().receive(".abc"));
  });

  it("carries a long answer from a served host to a page, and a long request back", () => {
    const value = longText(PIECE_LENGTH * 2 + 11);
    const received: ClientMessage[] = [];
    let sendToPage: (message: HostMessage) => void = () => undefined;
    const host = {
      connect(send: (message: HostMessage) => void) {
        sendToPage = send;
        return { receive: (message: ClientMessage) => received.push(message), close: () => undefined };
      },
    } as unknown as HostEndpoint;
    const toPage: string[] = [];
    const closes: number[] = [];
    const served = serveHostLink({ send: (data) => toPage.push(data), close: (code) => closes.push(code) }, host);

    const socket = fakeSocket();
    const connection = connectWebSocket("ws://test", () => socket);
    const messages: HostMessage[] = [];
    const ended: LinkClosed[] = [];
    connection.subscribe({ message: (message) => messages.push(message), closed: (reason) => ended.push(reason) });

    // The page's long request reaches the host whole.
    connection.send({ type: "request", id: 1, name: "importProjectFile", args: [value, "x.json"] } as ClientMessage);
    assert.ok(socket.sent.length > 1);
    for (const frame of socket.sent) served.message(frame);
    assert.deepEqual(closes, []);
    assert.equal(received.length, 1);
    assert.equal(received[0].args[0], value);

    // The host's long answer reaches the page whole.
    sendToPage({ type: "response", id: 1, ok: true, value });
    assert.ok(toPage.length > 1);
    for (const frame of toPage) socket.deliver(frame);
    assert.deepEqual(ended, []);
    assert.equal(messages.length, 1);
    assert.deepEqual(messages[0], { type: "response", id: 1, ok: true, value });
  });

  it("ends the link on a frame that is not text", () => {
    const socket = fakeSocket();
    const connection = connectWebSocket("ws://test", () => socket);
    const ended: LinkClosed[] = [];
    connection.subscribe({ message: () => undefined, closed: (reason) => ended.push(reason) });
    const error = console.error;
    console.error = () => undefined;
    try {
      socket.deliver(new ArrayBuffer(4));
    } finally {
      console.error = error;
    }
    assert.equal(ended.length, 1);
    assert.equal(ended[0].retry, false);
  });
});

describe("a long answer goes out without an escaped copy of it", () => {
  it("makes the frames framesOf makes of the parts joined", () => {
    const parts = [longText(1000), longText(PIECE_LENGTH * 2), "", "x", longText(PIECE_LENGTH)];
    assert.deepEqual([...framesOfParts(parts)], framesOf(parts.join("")));
    assert.deepEqual([...framesOfParts(["{}"])], ["{}"]);
  });

  it("escapes a string in stretches to what JSON.stringify gives", () => {
    const value = `${longText(PIECE_LENGTH + 5)}"\\\n\u0000 ${longText(PIECE_LENGTH)}`;
    assert.equal([...jsonStringParts(value, 1000)].join(""), JSON.stringify(value));
    assert.equal([...jsonStringParts("")].join(""), '""');
  });

  it("carries an answer with quotes, line breaks and characters outside the basic plane to the page as it was", () => {
    const value = `{\n  "a": "${longText(PIECE_LENGTH * 2)}\\"\n}\n`;
    let sendToPage: (message: HostMessage) => void = () => undefined;
    const host = {
      connect(send: (message: HostMessage) => void) {
        sendToPage = send;
        return { receive: () => undefined, close: () => undefined };
      },
    } as unknown as HostEndpoint;
    const toPage: string[] = [];
    serveHostLink({ send: (data) => toPage.push(data), close: () => undefined }, host);
    sendToPage({ type: "response", id: 7, ok: true, value });
    const joiner = new FrameJoiner();
    const wire = toPage.map((frame) => joiner.receive(frame)).at(-1);
    assert.deepEqual(JSON.parse(wire!), { type: "response", id: 7, ok: true, value });
  });
});
