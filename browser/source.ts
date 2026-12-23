import ts from "typescript";

import { fail } from "../src/errors.js";
import { MAX_INPUT_BYTES } from "../src/limits.js";
import { EXTENSIONS, modulePath, type Sources } from "../src/source.js";
import type { Source } from "./profiler.js";
import { PACKAGE_NAME } from "./loader.js";

function resolve(from: string, specifier: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") {
      if (!parts.pop()) fail("extract", "import leaves the virtual project", from);
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

export function project(source: Source) {
  if (!source || Array.isArray(source) || !["string", "object"].includes(typeof source)) {
    fail("extract", "expected TypeScript source or virtual files");
  }
  const files = new Map(Object.entries(typeof source === "string" ? { "app.ts": source } : source));
  const parsed = new Map<string, ts.SourceFile>();
  const input: Sources = {
    read: (path) => parsed.get(path)!,
    display: (path) => path,
    directory: () => "",
    resolve,
    join: (base, file) => `${base}/${file}`,
    exists: (path) => files.has(path),
  };
  const names = new Set<string>();
  const paths = [...files.keys()].sort();
  for (const path of paths) {
    const text = files.get(path)!;
    if (!EXTENSIONS.some((ext) => path.endsWith(ext)) || path.endsWith(".d.ts") || path.includes("\\") ||
        path.split("/").some((part) => !part || part === "." || part === "..") || typeof text !== "string") {
      fail("extract", "expected a relative TypeScript source file", path);
    }
    if (new TextEncoder().encode(text).length > MAX_INPUT_BYTES) fail("extract", "source exceeds 64 MiB", path);
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
    parsed.set(path, file);
    const visit = (node: ts.Node): void => {
      if ((ts.isExportDeclaration(node) && node.moduleSpecifier) || ts.isImportEqualsDeclaration(node) || (ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")))) {
        fail("extract", "only static ES imports are supported", path);
      }
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const specifier = node.moduleSpecifier.text;
        if (specifier.startsWith("./") || specifier.startsWith("../")) {
          const base = resolve(path, specifier);
          if (!modulePath(base, input)) fail("extract", `missing virtual module ${specifier}`, path);
        } else if (PACKAGE_NAME.test(specifier)) {
          names.add(specifier);
        } else {
          fail("extract", `unsupported import ${specifier}`, path);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { input, paths, names: [...names] };
}
