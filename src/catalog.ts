import { sha256 } from "./platform.js";
import { parse } from "yaml";

import { fail } from "./errors.js";
import { MAX_INPUT_BYTES } from "./limits.js";
import { compile, CORE_SCHEMA_ID, CORE_SCHEMA_SEMANTIC_SHA256, CORE_SCHEMA_VERSION, describeErrors, loadSchema, type JsonObject } from "./schema.js";

export interface TypeEntry {
  nativeName: string;
  sourceName: string;
  construct: "scalar" | "object" | "collection" | "map" | "union" | "any" | "wrapper";
  fields?: { sourceName: string; nativeName: string; required: boolean; value: TypeRef }[];
  members?: { nativeName: string; value: string | number | boolean | null }[];
  element?: { value: TypeRef };
  variants?: { value: TypeRef }[];
}

export interface TypeRef {
  type?: string;
  builtin?: string;
}

export interface RootBinding {
  role: "interface" | "condition-field" | "schema-field";
  declarationCoordinate: string;
  scope: { kind: string; interfaceType?: string };
  sourceName: string;
  path: { name: string }[];
  value: TypeRef;
  fixedInterfaceType?: string;
}

export interface Binding {
  directory: string;
  name: string;
  version: string;
  extensionId: string;
  extensionVersion?: string;
  extensionSha256: string;
  declarations: { sourceName: string; function: string; owner: string }[];
  rootBindings: RootBinding[];
  types: Map<string, TypeEntry>;
  model: JsonObject;
  dependencies: string[];
}

const RESOURCES = "runtimeconditions";
export const REQUIRED = ["bindings", "binding-model", "extension"].map(
  (name) => `${RESOURCES}/runtimeconditions.${name}.yaml`,
);

export interface Resources {
  key(directory: string): string;
  find(from: string, name: string): string | undefined;
  read(directory: string, relative: string): Uint8Array | undefined;
}

// The published 0.1.0 bindings were normalized against core 0.2.0, whose profile structure 0.4.0 keeps.
// Only that exact id, version and digest is accepted; output is still validated with 0.4.0.
const CORE_SCHEMA_0_2_0 = [
  "https://runtimeconditions.io/schemas/profile/0.2.0/runtimeconditions.profile.schema.yaml",
  "0.2.0",
  "a090a8016d045f9c3fa872a67f8df293b77ca2809a1bea5ae9fa31a27a06109a",
] as const;

export function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? specifier);
}

export function loadBinding(directory: string, resources: Resources): Binding {
  const stage = "bindings";
  const read = (relative: string) => {
    const bytes = resources.read(directory, relative);
    if (bytes && bytes.length > MAX_INPUT_BYTES) {
      fail(stage, `file exceeds the ${MAX_INPUT_BYTES} byte size limit`, relative);
    }
    return bytes;
  };
  const text = (relative: string) => {
    const bytes = read(relative);
    if (!bytes) fail(stage, `${relative} is missing`, directory);
    return new TextDecoder().decode(bytes);
  };
  const pkg = JSON.parse(text("package.json"));
  const where = `${pkg.name}@${pkg.version}`;
  const listing = parse(text("runtimeconditions.file-manifest.yaml"));
  const files: Record<string, string> = listing?.files ?? {};
  for (const required of REQUIRED) {
    if (!(required in files)) {
      fail(stage, `${required} is not listed in the file manifest`, where);
    }
  }
  for (const [relative, digest] of Object.entries(files)) {
    const bytes = read(relative);
    if (!bytes) {
      continue;
    }
    if (sha256(bytes) !== digest) {
      fail(stage, `${relative} differs from its file manifest digest`, where);
    }
  }
  const manifest = parse(text(REQUIRED[0]!));
  const model = parse(text(REQUIRED[1]!));
  const extension = parse(text(REQUIRED[2]!));
  for (const [name, document, schemaFile] of [
    ["binding manifest", manifest, "runtimeconditions.binding-manifest.schema.yaml"],
    ["binding model", model, "runtimeconditions.binding-model.schema.yaml"],
  ] as const) {
    const validate = compile(loadSchema(schemaFile));
    if (!validate(document)) {
      fail(stage, `the ${name} does not match its schema: ${describeErrors(validate)}`, where);
    }
  }
  const core = model.coreProfileSchema;
  const identity = (id: string, version: string, digest: string) => core?.id === id && core?.version === version && core?.semanticSha256 === digest;
  if (!identity(CORE_SCHEMA_ID, CORE_SCHEMA_VERSION, CORE_SCHEMA_SEMANTIC_SHA256) && !identity(...CORE_SCHEMA_0_2_0)) {
    fail(stage, `the package was generated against core profile schema ${core?.version} (${core?.semanticSha256}); this profiler bundles ${CORE_SCHEMA_VERSION} (${CORE_SCHEMA_SEMANTIC_SHA256})`, where);
  }
  if (manifest.package.language !== "typescript") {
    fail(stage, `the package language is ${manifest.package.language}, not typescript`, where);
  }
  if (manifest.package.coordinate !== pkg.name || manifest.package.version !== pkg.version) {
    fail(stage, "the manifest package identity differs from package.json", where);
  }
  if (manifest.model.semanticSha256 !== model.metadata.semanticSha256) {
    fail(stage, "the manifest and the binding model disagree on the model digest", where);
  }
  if (manifest.extension.id !== model.rootExtension.id || manifest.extension.semanticSha256 !== model.rootExtension.semanticSha256) {
    fail(stage, "the manifest and the binding model disagree on the root extension", where);
  }
  if (extension?.metadata?.id !== manifest.extension.id) {
    fail(stage, "the extension definition id differs from the manifest extension id", where);
  }
  return {
    directory,
    name: pkg.name,
    version: pkg.version,
    extensionId: manifest.extension.id,
    extensionVersion: model.rootExtension.version,
    extensionSha256: manifest.extension.semanticSha256,
    declarations: manifest.declarations.map((item: any) => ({
      sourceName: item.sourceName,
      function: item.function,
      owner: item.owner,
    })),
    rootBindings: manifest.rootBindings,
    types: new Map(manifest.types.map((item: TypeEntry) => [item.nativeName, item])),
    model,
    dependencies: Object.keys(pkg.dependencies ?? {}),
  };
}

export class BindingCatalog {
  private readonly loaded = new Map<string, Binding>();

  constructor(private readonly resources: Resources) {}

  find(from: string, name: string): Binding | undefined {
    const directory = this.resources.find(from, name);
    return directory ? this.load(directory) : undefined;
  }

  load(directory: string): Binding {
    const key = this.resources.key(directory);
    let binding = this.loaded.get(key);
    if (!binding) {
      binding = loadBinding(key, this.resources);
      this.loaded.set(key, binding);
    }
    return binding;
  }

  closure(roots: Binding[]): Binding[] {
    const seen = new Map<string, Binding>();
    const visit = (binding: Binding): void => {
      if (seen.has(binding.directory)) {
        return;
      }
      seen.set(binding.directory, binding);
      for (const name of binding.dependencies) {
        const dependency = this.find(binding.directory, name);
        if (dependency) {
          visit(dependency);
        }
      }
    };
    roots.forEach(visit);
    const closure = [...seen.values()];
    for (const binding of closure) {
      for (const entry of binding.model.extensions as any[]) {
        if (entry.id === binding.extensionId) {
          continue;
        }
        const provider = closure.find((other) => other.extensionId === entry.id);
        if (!provider) {
          fail("bindings", `the dependency ${entry.id} has no installed binding package`, `${binding.name}@${binding.version}`);
        }
        if (provider.extensionSha256 !== entry.semanticSha256) {
          fail("bindings", `the installed ${provider.name} differs from the extension ${entry.id} that ${binding.name} was generated against`);
        }
      }
    }
    return closure.sort((a, b) => a.name.localeCompare(b.name));
  }
}
