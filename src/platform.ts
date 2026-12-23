import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function schemaBytes(name: string): Uint8Array {
  return readFileSync(fileURLToPath(new URL(`../../schemas/${name}`, import.meta.url)));
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}
