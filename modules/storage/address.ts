import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** The SHA-256, in hex, of the bytes of a piece or of a file: what names it. */
export type Address = string;

export type FileBytes = Uint8Array<ArrayBuffer>;

/** The address of a piece, by its bytes. */
export function addressOfBytes(bytes: string): Address {
  return bytesToHex(sha256(utf8ToBytes(bytes)));
}

/** The address of a file, which the platform works out faster than `addressOfBytes` would. */
export async function addressOfFile(bytes: FileBytes): Promise<Address> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export function isAddress(value: unknown): value is Address {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
