import { satisfies, valid } from "semver";

import { BindingCatalog, REQUIRED } from "../src/catalog.js";
import { fail, ProfilerError } from "../src/errors.js";
import { MAX_INPUT_BYTES } from "../src/limits.js";
import type { BindingOptions, Packages } from "./profiler.js";

export const PACKAGE_NAME = /^@runtimeconditions\/[a-z0-9][a-z0-9._-]*$/;
const cache = new Map<string, Promise<Map<string, Uint8Array>>>();

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { credentials: "omit" });
  if (!response.ok || !response.body) fail("bindings", `HTTP ${response.status}`, url);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_INPUT_BYTES) {
      await reader.cancel();
      fail("bindings", `file exceeds the ${MAX_INPUT_BYTES} byte size limit`, url);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

// Resolve floating selections once, then use immutable URLs for every file.
async function fetchPackage(base: string, name: string, range: string) {
  let version = valid(range);
  if (!version) {
    const bytes = await download(`${base}/${name}@${range}/package.json`);
    version = valid(JSON.parse(new TextDecoder().decode(bytes)).version);
    if (!version) fail("bindings", "invalid package version", name);
  }
  const url = `${base}/${name}@${version}`;
  let pending = cache.get(url);
  if (!pending) {
    const files = ["package.json", "runtimeconditions.file-manifest.yaml", ...REQUIRED];
    pending = Promise.all(files.map(async (path) => [path, await download(`${url}/${path}`)] as const))
      .then((entries) => new Map(entries));
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    cache.set(url, pending);
    pending.catch(() => cache.delete(url));
  }
  return { files: await pending, url, version };
}

function memoryCatalog(packages: Packages): BindingCatalog {
  return new BindingCatalog({
    key: (name) => name,
    find: (_, name) => packages.has(name) ? name : undefined,
    read: (name, path) => packages.get(name)?.get(path),
  });
}

export async function resolveBindings(names: string[], options: BindingOptions) {
  const { resources, modules = {}, baseURL = "https://cdn.jsdelivr.net/npm" } = options;
  const packages: Packages = resources ?? new Map();
  const catalog = memoryCatalog(packages);
  const versions = new Map<string, string>();
  for (const [name, version] of Object.entries(modules)) {
    if (valid(version) !== version || !version) fail("bindings", "expected an exact package version", name);
  }

  async function visit(name: string, range = "latest"): Promise<void> {
    const supported = typeof range === "string" && (range === "latest" || valid(range.replace(/^[~^]/, "")));
    if (!PACKAGE_NAME.test(name) || !supported || /[\s/]/.test(range)) {
      fail("bindings", `unsupported binding dependency ${name}@${range}`);
    }
    const selected = modules[name] ?? range;
    let url: string | undefined;
    try {
      if (!versions.has(name)) {
        let exact = valid(selected);
        if (!resources) {
          const remote = await fetchPackage(baseURL.replace(/\/+$/, ""), name, selected);
          url = remote.url;
          exact = remote.version;
          packages.set(name, remote.files);
        }
        const files = packages.get(name);
        if (!files) fail("bindings", "missing binding package", name);
        const binding = catalog.load(name);
        if (binding.name !== name || !valid(binding.version) || (exact && exact !== binding.version)) {
          fail("bindings", `unexpected package ${binding.name}@${binding.version}`, name);
        }
        versions.set(name, binding.version);
        const pkg = JSON.parse(new TextDecoder().decode(files.get("package.json")));
        for (const dependency of binding.dependencies) {
          await visit(dependency, pkg.dependencies[dependency]);
        }
      }
      if (range !== "latest" && !satisfies(versions.get(name)!, range)) {
        fail("bindings", `version ${versions.get(name)} does not satisfy ${range}`, name);
      }
    } catch (error) {
      if (url) cache.delete(url);
      if (error instanceof ProfilerError) throw error;
      fail("bindings", (error as Error).message, name);
    }
  }
  for (const name of new Set([...names, ...Object.keys(modules)])) await visit(name);
  return { catalog, modules: Object.fromEntries(versions) };
}
