import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { readLimited } from "./read.js";
import { BindingCatalog, loadBinding as load, type Resources, type Binding } from "./catalog.js";

export type * from "./catalog.js";
export { packageName } from "./catalog.js";

export function findPackage(from: string, name: string): string | undefined {
  for (let current = resolve(from); ; current = dirname(current)) {
    const candidate = join(current, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) {
      return candidate;
    }
    if (dirname(current) === current) {
      return undefined;
    }
  }
}

export function isBinding(directory: string): boolean {
  return existsSync(join(directory, "runtimeconditions", "runtimeconditions.bindings.yaml"));
}

const disk: Resources = {
  key: (directory) => resolve(directory),
  find(from, name) {
    const directory = findPackage(from, name);
    return directory && isBinding(directory) ? directory : undefined;
  },
  read(directory, relative) {
    const path = join(directory, relative);
    return existsSync(path) ? readLimited(path, "bindings") : undefined;
  },
};

export function loadBinding(directory: string): Binding {
  return load(directory, disk);
}

export class Catalog extends BindingCatalog {
  constructor() {
    super(disk);
  }
}
