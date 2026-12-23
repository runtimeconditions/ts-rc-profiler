import { sha256 as hash } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

declare const SCHEMAS: Record<string, string>;

export function schemaBytes(name: string): Uint8Array {
  return new TextEncoder().encode(SCHEMAS[name]);
}

export function sha256(value: string | Uint8Array): string {
  return bytesToHex(hash(typeof value === "string" ? new TextEncoder().encode(value) : value));
}
