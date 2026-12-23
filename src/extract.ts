import { existsSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import ts from "typescript";

import type { Catalog } from "./bindings.js";
import { SourceExtractor, EXTENSIONS, type Extraction } from "./source.js";
import { fail } from "./errors.js";
import { readLimited } from "./read.js";

export type { Extraction };

const SKIPPED = new Set(["node_modules", ".git", "dist", "build", "coverage"]);

export function projectFiles(root: string): string[] {
  const configPath = join(root, "tsconfig.json");
  return (existsSync(configPath) ? configuredFiles(root, configPath) : scannedFiles(root)).sort();
}

function scannedFiles(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name) && !entry.name.startsWith(".")) {
          walk(join(directory, entry.name));
        }
      } else if (isSource(entry.name)) {
        found.push(join(directory, entry.name));
      }
    }
  };
  walk(root);
  return found;
}

// The files tsconfig.json selects through files, include, exclude and extends, minus anything
// reached through a symbolic link.
function configuredFiles(root: string, configPath: string): string[] {
  const read = ts.readConfigFile(configPath.split(sep).join("/"), (path) => readLimited(path, "extract").toString("utf-8"));
  if (read.error) {
    fail("extract", ts.flattenDiagnosticMessageText(read.error.messageText, "\n"), "tsconfig.json");
  }
  const realRoot = realpathSync(root);
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root.split(sep).join("/"), undefined, configPath.split(sep).join("/"));
  return parsed.fileNames.map(normalize).filter((path) => isSource(path) && realpathSync(path) === join(realRoot, relative(root, path)));
}

function isSource(name: string): boolean {
  return EXTENSIONS.some((extension) => name.endsWith(extension)) && !name.endsWith(".d.ts");
}

export class Extractor extends SourceExtractor {
  constructor(root: string, catalog: Catalog) {
    super({
      read: (path) => ts.createSourceFile(path, readLimited(path, "extract").toString("utf-8"), ts.ScriptTarget.ES2022, true),
      display: (path) => relative(root, path).split(sep).join("/"),
      directory: dirname,
      resolve: (from, specifier) => resolve(dirname(from), specifier),
      join,
      exists(path) {
        if (!existsSync(path)) return false;
        const offset = relative(realpathSync(root), realpathSync(path));
        return offset !== "" && !offset.startsWith("..") && !isAbsolute(offset);
      },
    }, catalog);
  }
}
