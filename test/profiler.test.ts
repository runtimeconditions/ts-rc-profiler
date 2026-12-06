import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { run } from "../src/cli.js";
import { extensionReference, validateProfile } from "../src/profile.js";
import { canonicalJson } from "../src/schema.js";
import { Catalog } from "../src/bindings.js";
import { Extractor, projectFiles } from "../src/extract.js";

delete process.env.RC_COMMAND_PREFIX;
const FIXTURES = fileURLToPath(new URL("../../test/fixtures/", import.meta.url));
const COMMON = "node_modules/@runtimeconditions/common-integrations";
const ENV = "node_modules/@runtimeconditions/env-configuration";

function invoke(args: string[]): { code: number; out: string; err: string } {
  let out = "";
  let err = "";
  const code = run(args, { out: (text) => (out += text), err: (text) => (err += text) });
  return { code, out, err };
}

function generate(project: string, extra: string[] = [], name = "workload") {
  return invoke(["generate", "--project", project, "--name", name, "--workload-uri", `https://services.example.com/${name}`, ...extra]);
}

function fixture(workload: string): string {
  return join(FIXTURES, "workloads", workload);
}

function expected(name: string): string {
  return readFileSync(join(FIXTURES, "expected", `${name}.profile.yaml`), "utf-8");
}

function workspace(workload: string): { root: string; project: string } {
  const root = mkdtempSync(join(tmpdir(), "typescript-profiler-"));
  cpSync(join(FIXTURES, "node_modules"), join(root, "node_modules"), { recursive: true });
  const project = join(root, "project");
  cpSync(fixture(workload), project, { recursive: true });
  return { root, project };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function rewrite(root: string, directory: string, relative: string, change: (text: string) => string): void {
  const path = join(root, directory, relative);
  const text = change(readFileSync(path, "utf-8"));
  writeFileSync(path, text);
  const listing = join(root, directory, "runtimeconditions.file-manifest.yaml");
  writeFileSync(listing, readFileSync(listing, "utf-8").replace(new RegExp(`(${relative.replace(/[.]/g, "\\.")}: )[0-9a-f]{64}`), `$1${sha256(text)}`));
}

test("the cache workload becomes the reviewed profile", () => {
  const result = generate(fixture("cache"), ["--workload-version", "1.0.0"], "cache");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, expected("cache"));
});

test("the api workload, with a template path, a map, and an inline object, becomes the reviewed profile", () => {
  const result = generate(fixture("api"), [], "api");
  assert.equal(result.code, 0, result.err);
  assert.equal(result.out, expected("api"));
});

test("duplicate condition names are rejected", () => {
  const { root, project } = workspace("cache");
  try {
    const catalog = new Catalog();
    const extractor = new Extractor(project, catalog);
    const closure = catalog.closure(extractor.discover(projectFiles(project)));
    const profile = {
      apiVersion: "runtimeconditions.io/v1alpha1",
      kind: "RuntimeConditionsProfile",
      metadata: { name: "duplicate-test" },
      workload: { uri: "https://example.com/workload" },
      extensions: [
        "https://runtimeconditions.io/extensions/common-integrations:v1alpha1",
      ],
      conditions: [
        {
          name: "primary-database",
          kind: "cache",
          interface: { type: "key_value", engine: "redis" },
        },
        {
          name: "primary-database",
          kind: "cache",
          interface: { type: "key_value", engine: "redis" },
        },
      ],
    };

    assert.throws(() => validateProfile(profile, closure), /duplicate name/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a profile is identical on every run", () => {
  assert.equal(generate(fixture("cache")).out, generate(fixture("cache")).out);
});

test("verify-bindings lists the closure and marks what the workload imports", () => {
  const cache = invoke(["verify-bindings", "--project", fixture("cache")]);
  assert.equal(cache.code, 0, cache.err);
  assert.match(cache.out, /^@runtimeconditions\/common-integrations@0\.1\.0 https:\/\/runtimeconditions\.io\/extensions\/common-integrations\//m);
  assert.match(cache.out, /^@runtimeconditions\/env-configuration@0\.1\.0 /m);
  assert.doesNotMatch(cache.out, /\(dependency\)/);

  const api = JSON.parse(invoke(["verify-bindings", "--project", fixture("api"), "--json"]).out);
  assert.deepEqual(
    api.bindings.map((item: any) => [item.package, item.direct]),
    [["@runtimeconditions/common-integrations", true]],
  );
});

const REJECTED: [string, string, RegExp][] = [
  ["dynamic", "extract", /^runtimeconditions-typescript-profiler: error: extract: src\/app\.ts:3:16: this value cannot be determined statically$/],
  ["unknown-field", "extract", /^runtimeconditions-typescript-profiler: error: extract: src\/app\.ts:3:46: KeyValue has no field engnie$/],
  ["no-interface", "extract", /^runtimeconditions-typescript-profiler: error: extract: src\/app\.ts:4:25: the cache declaration has no interface$/],
  ["wrong-kind", "extract", /^runtimeconditions-typescript-profiler: error: extract: src\/app\.ts:3:34: KeyValue is not a field of the datastore declaration$/],
  ["missing-required", "extract", /^runtimeconditions-typescript-profiler: error: extract: src\/app\.ts:6:37: KeyValueConfigurationEnvItem is missing the required field property$/],
  ["not-generated", "extract", /^runtimeconditions-typescript-profiler: error: extract: src\/app\.ts:3:31: only classes generated by an installed binding package can be constructed$/],
  ["schema-violation", "schema", /^runtimeconditions-typescript-profiler: error: schema: condition 1 \(cache\) does not satisfy .*#schema:cache-key-value-interface: \/interface\/engine must be equal to one of the allowed values$/],
];

for (const [workload, stage, message] of REJECTED) {
  test(`${workload} is rejected at the ${stage} stage with no output`, () => {
    const result = generate(fixture(workload));
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.match(result.err.trim(), message);
  });
}

test("the workload is analyzed, never executed", () => {
  const result = generate(fixture("boundary"));
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /engine: memcached/);
});

test("--out writes the profile, and a failed run leaves an existing file alone", () => {
  const { root, project } = workspace("cache");
  try {
    const target = join(root, "profile.yaml");
    assert.equal(generate(project, ["--out", target], "cache").code, 0);
    const first = readFileSync(target, "utf-8");
    rmSync(join(project, "src/config.ts"));
    const failed = generate(project, ["--out", target], "cache");
    assert.equal(failed.code, 1);
    assert.equal(readFileSync(target, "utf-8"), first);
    assert.deepEqual(readdirSync(root).filter((name) => name.endsWith(".tmp")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a changed resource no longer matches its file manifest digest", () => {
  const { root, project } = workspace("cache");
  try {
    const path = join(root, COMMON, "runtimeconditions/runtimeconditions.binding-model.yaml");
    writeFileSync(path, `${readFileSync(path, "utf-8")}\n# tampered\n`);
    const result = generate(project);
    assert.equal(result.code, 1);
    assert.match(result.err, /error: bindings: @runtimeconditions\/common-integrations@0\.1\.0: runtimeconditions\/runtimeconditions\.binding-model\.yaml differs from its file manifest digest/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a dependency without an installed binding package fails the closure check", () => {
  const { root, project } = workspace("cache");
  try {
    rmSync(join(root, COMMON), { recursive: true });
    mkdirSync(join(root, "node_modules/@runtimeconditions/common-integrations"), { recursive: true });
    const result = invoke(["verify-bindings", "--project", project]);
    assert.equal(result.code, 1);
    assert.match(result.err, /error: bindings: @runtimeconditions\/env-configuration@0\.1\.0: the dependency https:\/\/runtimeconditions\.io\/extensions\/common-integrations\/v1alpha1\/runtimeconditions\.extension\.yaml has no installed binding package/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a package generated against another core schema is rejected", () => {
  const { root, project } = workspace("api");
  try {
    rewrite(root, COMMON, "runtimeconditions/runtimeconditions.binding-model.yaml", (text) => text.replace("version: 0.4.0", "version: 0.3.0"));
    const result = generate(project);
    assert.equal(result.code, 1);
    assert.match(result.err, /generated against core profile schema 0\.3\.0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a package whose manifest and package.json disagree on identity is rejected", () => {
  const { root, project } = workspace("api");
  try {
    rewrite(root, COMMON, "package.json", (text) => text.replace('"version": "0.1.0"', '"version": "0.1.1"'));
    const result = generate(project);
    assert.equal(result.code, 1);
    assert.match(result.err, /the manifest package identity differs from package\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a workload with no installed binding finds no declarations", () => {
  const root = mkdtempSync(join(tmpdir(), "typescript-profiler-empty-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/app.ts"), "export const answer = 42;\n");
    const result = generate(root);
    assert.equal(result.code, 1);
    assert.match(result.err, /no declaration from an installed binding package was found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the command line rejects bad arguments and reports its version", () => {
  assert.equal(invoke([]).code, 1);
  assert.match(invoke(["generate", "--project", "x", "--bogus", "1"]).err, /unexpected argument --bogus/);
  assert.match(invoke(["generate", "--project", "x"]).err, /--name is required/);
  assert.match(invoke(["verify-bindings", "--project", "/no/such/directory"]).err, /does not exist/);
  const version = invoke(["--version"]);
  assert.equal(version.code, 0);
  assert.equal(version.out.trim(), JSON.parse(readFileSync(join(FIXTURES, "../../package.json"), "utf-8")).version);
});

test("canonical JSON sorts keys and drops whitespace", () => {
  assert.equal(canonicalJson({ b: [1, { d: null, c: "x" }], a: true }), '{"a":true,"b":[1,{"c":"x","d":null}]}');
});

test("every fixture workload has an expectation or a rejection", () => {
  const known = new Set(["cache", "api", "boundary", ...REJECTED.map(([name]) => name)]);
  assert.deepEqual(readdirSync(join(FIXTURES, "workloads")).filter((name) => !known.has(name)), []);
  assert.ok(existsSync(join(FIXTURES, ENV, "package.json")));
});

test("--version --json reports the name, version, and supported core schemas", () => {
  const result = invoke(["--version", "--json"]);
  assert.equal(result.code, 0);
  const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.deepEqual(JSON.parse(result.out), { name: "@runtimeconditions/typescript-profiler", version, coreSchemas: ["0.4.0"] });
});

test("--json turns a failure into one structured error and still writes nothing", () => {
  const result = generate(fixture("dynamic"), ["--json"], "dynamic");
  assert.equal(result.code, 1);
  assert.equal(result.out, "");
  const { error } = JSON.parse(result.err);
  assert.equal(error.stage, "extract");
  assert.match(error.location, /app\.ts:3:16$/);
  assert.match(error.message, /cannot be determined statically/);
  assert.equal(JSON.parse(invoke(["generate", "--json"]).err).error.stage, "usage");
});

const CORE_0_4_0 = /(id: https:\/\/runtimeconditions\.io\/schemas\/profile\/)0\.4\.0(\/[^\n]*\n\s+version: )0\.4\.0(\n\s+semanticSha256: )[0-9a-f]{64}/;

function downgrade(root: string, digest: string): void {
  for (const directory of [COMMON, ENV]) {
    rewrite(root, directory, "runtimeconditions/runtimeconditions.binding-model.yaml", (text) => text.replace(CORE_0_4_0, `$10.2.0$20.2.0$3${digest}`));
  }
}

test("bindings generated against the approved core 0.2.0 input are accepted", () => {
  const { root, project } = workspace("cache");
  try {
    downgrade(root, "a090a8016d045f9c3fa872a67f8df293b77ca2809a1bea5ae9fa31a27a06109a");
    const result = generate(project, ["--workload-version", "1.0.0"], "cache");
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out, expected("cache"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("core 0.2.0 with any other digest is rejected", () => {
  const { root, project } = workspace("cache");
  try {
    downgrade(root, "b".repeat(64));
    const result = generate(project);
    assert.equal(result.code, 1);
    assert.match(result.err, /generated against core profile schema 0\.2\.0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function linked(target: string, path: string, type: "file" | "dir"): boolean {
  try {
    symlinkSync(target, path, type);
    return true;
  } catch {
    return false;
  }
}

test("symbolic links are never followed while scanning the project", (context) => {
  const { root, project } = workspace("cache");
  try {
    writeFileSync(join(root, "outside.ts"), 'import { cache } from "@runtimeconditions/common-integrations";\nexport const leaked = cache();\n');
    if (!linked(".", join(project, "src/loop"), "dir") || !linked(join(root, "outside.ts"), join(project, "src/leaked.ts"), "file")) {
      return context.skip("symbolic links are not available");
    }
    const result = generate(project, ["--workload-version", "1.0.0"], "cache");
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out, expected("cache"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an import that leaves the project directory is not followed", () => {
  const { root, project } = workspace("cache");
  try {
    writeFileSync(join(root, "engine.ts"), 'import { KeyValueEngine } from "@runtimeconditions/common-integrations";\nexport const engine = KeyValueEngine.Redis;\n');
    const path = join(project, "src/config.ts");
    writeFileSync(path, readFileSync(path, "utf-8").replace('KeyValueEngine.Redis', '1').concat('export { engine as outside } from "../../engine.js";\n'));
    writeFileSync(join(project, "src/app.ts"), readFileSync(join(project, "src/app.ts"), "utf-8").replace('"./config.js"', '"../../engine.js"'));
    const result = generate(project);
    assert.equal(result.code, 1);
    assert.match(result.err, /error: extract: src\/app\.ts:\d+:\d+: .*statically/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tsconfig.json decides which files are profiled", () => {
  const { root, project } = workspace("cache");
  try {
    mkdirSync(join(project, "src/ignored"));
    writeFileSync(join(project, "src/ignored/extra.ts"), 'import { cache } from "@runtimeconditions/common-integrations";\nexport const bad = cache(process.env.X);\n');
    assert.equal(generate(project).code, 1);
    writeFileSync(join(project, "tsconfig.json"), JSON.stringify({ include: ["src"], exclude: ["src/ignored"] }));
    const result = generate(project, ["--workload-version", "1.0.0"], "cache");
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out, expected("cache"));
    writeFileSync(join(project, "tsconfig.json"), "{ not json");
    assert.match(generate(project).err, /error: extract: tsconfig\.json: /);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the extension reference is written as <short-url>:<version>", () => {
  const result = generate(fixture("api"), ["--workload-version", "1.0.0"], "api");
  assert.equal(result.code, 0, result.err);
  assert.match(
    result.out,
    /^extensions:\n {2}- https:\/\/runtimeconditions\.io\/extensions\/common-integrations:v1alpha1\n/m,
  );
});

test("a binding model without a root extension version lists the bare id", () => {
  const { root, project } = workspace("api");
  try {
    rewrite(root, COMMON, "runtimeconditions/runtimeconditions.binding-model.yaml", (text) =>
      text.replace(/^(rootExtension:\n {4}id: .*\n) {4}version: .*\n/m, "$1"),
    );
    const result = generate(project, ["--workload-version", "1.0.0"], "api");
    assert.equal(result.code, 0, result.err);
    assert.match(
      result.out,
      /^extensions:\n {2}- https:\/\/runtimeconditions\.io\/extensions\/common-integrations\/v1alpha1\/runtimeconditions\.extension\.yaml\n/m,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extensionReference shortens https ids and leaves other ids whole", () => {
  const tail = "/v1/runtimeconditions.extension.yaml";
  assert.equal(extensionReference(`https://example.test/x/rc/jobs${tail}`, "v1"), "https://example.test/x/rc/jobs:v1");
  assert.equal(extensionReference(`https://example.test/x/rc/jobs${tail}`, "v2"), `https://example.test/x/rc/jobs${tail}:v2`);
  assert.equal(extensionReference("urn:acme:jobs", "1.0.0"), "urn:acme:jobs:1.0.0");
  assert.equal(extensionReference("acme/jobs", undefined), "acme/jobs");
});

test("--help and -h print the usage and succeed", () => {
  for (const args of [["--help"], ["-h"], ["generate", "--help"], ["generate", "-h"], ["verify-bindings", "--project", ".", "--help"]]) {
    const result = invoke(args);
    assert.equal(result.code, 0, args.join(" "));
    assert.match(result.out, /^usage: runtimeconditions-typescript-profiler /, args.join(" "));
    assert.equal(result.err, "", args.join(" "));
  }
});

test("a -h that is the value of a flag is not a request for help", () => {
  const result = invoke(["generate", "--project", "/does/not/exist", "--name", "-h", "--workload-uri", "https://example.test/x"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /does not exist/);
  assert.equal(result.out, "");
});

test("an unknown command still fails with the usage on standard error", () => {
  const result = invoke(["frobnicate"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /usage: runtimeconditions-typescript-profiler /);
  assert.equal(result.out, "");
});

test("the profile word is not a command of the profiler, because rc handles it", () => {
  const result = invoke(["profile", "generate"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /unknown command profile/);
});

test("a missing or unknown command says what is wrong, with usage only once", () => {
  const missing = invoke([]).err;
  assert.match(missing, /^runtimeconditions-typescript-profiler: error: usage: a command is required\nusage: /);
  assert.doesNotMatch(missing, /usage: usage:/);
  assert.match(invoke(["frobnicate"]).err, /^runtimeconditions-typescript-profiler: error: usage: unknown command frobnicate\nusage: /);
});

test("the usage names the command the way it was run", () => {
  const before = process.env.RC_COMMAND_PREFIX;
  try {
    delete process.env.RC_COMMAND_PREFIX;
    assert.match(invoke(["--help"]).out, /^usage: runtimeconditions-typescript-profiler verify-bindings /);
    process.env.RC_COMMAND_PREFIX = "rc profile typescript";
    const help = invoke(["--help"]).out;
    assert.match(help, /^usage: rc profile typescript verify-bindings /);
    assert.doesNotMatch(help, /runtimeconditions-typescript-profiler|\[profile\]/);
    assert.match(invoke([]).err, /^rc profile typescript: error: usage: a command is required\n/);
    assert.match(invoke(["generate", "--project", "/no/such/dir", "--name", "a", "--workload-uri", "u"]).err, /^rc profile typescript: error: usage: the project directory/);
  } finally {
    if (before === undefined) {
      delete process.env.RC_COMMAND_PREFIX;
    } else {
      process.env.RC_COMMAND_PREFIX = before;
    }
  }
});

test("the workload version is left out when it is not given", () => {
  const result = generate(fixture("cache"), [], "cache");
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /^workload:\n {2}uri: [^\n]+\nextensions:/m);
});
