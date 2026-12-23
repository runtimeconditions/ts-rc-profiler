import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";

import { detectModules, generateProfile, profileFromMemory, version } from "../dist/browser/profiler.js";
import { serve } from "../scripts/demo.mjs";

const common = "@runtimeconditions/common-integrations";
const env = "@runtimeconditions/env-configuration";
const fixture = (path) => readFileSync("test/fixtures/" + path, "utf8");
const source = (name) => fixture(`workloads/${name}/src/app.ts`);
const expected = (name) => fixture(`expected/${name}.profile.yaml`);
const options = { name: "api", workloadUri: "https://services.example.com/api" };
const cache = {
  "src/app.ts": source("cache"),
  "src/config.ts": fixture("workloads/cache/src/config.ts"),
};
const cacheOptions = { name: "cache", workloadUri: "https://services.example.com/cache", workloadVersion: "1.0.0" };

function resources() {
  return new Map([common, env].map((name) => {
    const root = "test/fixtures/node_modules/" + name;
    const paths = readdirSync(root, { recursive: true }).filter((path) => /\.(yaml|json)$/.test(path));
    return [name, new Map(paths.map((path) => [path.replaceAll("\\", "/"), new Uint8Array(readFileSync(root + "/" + path))]))];
  }));
}

for (const [name, input, identity] of [["cache", cache, cacheOptions], ["api", source("api"), options]]) {
  test(`${name} matches both the CLI and the reviewed YAML`, async () => {
    const result = await profileFromMemory(input, resources(), identity);
    const cli = execFileSync(process.execPath, [
      "dist/src/main.js", "generate", "--project", "test/fixtures/workloads/" + name,
      "--name", name, "--workload-uri", identity.workloadUri,
      ...(identity.workloadVersion ? ["--workload-version", identity.workloadVersion] : []),
    ], { encoding: "utf8" });
    assert.equal(result.profile, cli);
    assert.equal(result.profile, expected(name));
    assert.equal(JSON.parse(result.profileJSON).metadata.name, name);
  });
}

test("static imports, aliases, namespace calls and transitive dependencies", async () => {
  assert.deepEqual(detectModules(cache), [common, env]);
  const input = source("boundary")
    .replace("{ cache, KeyValue, KeyValueEngine }", "{ cache as declareCache }")
    .replace("cache(new KeyValue({ engine: KeyValueEngine.", "declareCache(new rc.KeyValue({ engine: rc.KeyValueEngine.");
  const result = await generateProfile({
    source: `import * as rc from "${common}";\n${input}`,
    modules: { [env]: "0.1.0" }, resources: resources(), options,
  });
  assert.match(result.profile, /memcached/);
  assert.deepEqual(result.modules, { [env]: "0.1.0", [common]: "0.1.0" });
  const missing = resources();
  missing.delete(common);
  await assert.rejects(profileFromMemory(`import * as env from "${env}";`, missing, options), /missing binding package/);
});

test("rejects broken resources, wrong versions and unsupported source", async () => {
  const files = resources();
  const profile = (text) => profileFromMemory(text, files, options);
  await assert.rejects(profile(source("dynamic")), { stage: "extract", location: "app.ts:3:16" });
  await assert.rejects(profile(source("schema-violation")), { stage: "schema" });
  await assert.rejects(profile('import fs from "node:fs"'), /unsupported import/);
  await assert.rejects(profile('import("../secret")'), /static ES/);
  await assert.rejects(profile('import { x } from "../x"'), /leaves the virtual project/);
  await assert.rejects(generateProfile({ source: source("api"), options, resources: files, modules: { [common]: "2.0.0" } }), /unexpected package/);
  const path = "runtimeconditions/runtimeconditions.extension.yaml";
  files.get(common).get(path)[0] ^= 1;
  await assert.rejects(profile(source("api")), /digest/);
  files.get(common).delete(path);
  await assert.rejects(profile(source("api")), /is missing/);
  files.get(common).set("package.json", new Uint8Array([0]));
  await assert.rejects(profile(source("api")), { stage: "bindings" });
});

test("a failed download is retried and only verified bytes are reused", async (t) => {
  const packages = resources();
  const files = packages.get(common);
  const request = {
    source: source("api"), options, modules: { [common]: "0.1.0" }, baseURL: "https://example.test/npm",
  };
  let failure = "network";
  const mock = t.mock.method(globalThis, "fetch", async (url) => {
    const path = url.split("@0.1.0/")[1];
    if (path === "package.json") {
      if (failure === "network") throw new Error("connection lost");
      if (failure === "missing") return new Response(null, { status: 404 });
      if (failure === "digest") return new Response(new TextDecoder().decode(files.get(path)) + " ");
    }
    return new Response(files.get(path));
  });
  await assert.rejects(generateProfile(request), /connection lost/);
  failure = "missing";
  await assert.rejects(generateProfile(request), /HTTP 404/);
  failure = "digest";
  await assert.rejects(generateProfile(request), /digest/);
  failure = undefined;
  assert.equal((await generateProfile(request)).profile, expected("api"));
  const count = mock.mock.callCount();
  assert.equal((await generateProfile(request)).profile, expected("api"));
  assert.equal(mock.mock.callCount(), count);
});

test("an imported package fetches its unimported dependency at the declared range", async (t) => {
  const packages = resources();
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const [, name, version, path] = url.match(/(@runtimeconditions\/[\w-]+)@([^/]+)\/(.+)$/);
    requests.push([name, version, path]);
    return new Response(packages.get(name).get(path));
  });
  // Extraction needs a declaration, but the resolver must first verify both packages.
  await assert.rejects(generateProfile({
    source: `import * as env from "${env}";`, options, baseURL: "https://example.test/bindings",
  }), { stage: "extract" });
  assert.ok(requests.some(([name, range]) => name === common && range === "^0.1.0"));
  assert.ok(requests.some(([name, version, path]) =>
    name === common && version === "0.1.0" && path.endsWith("runtimeconditions.binding-model.yaml")));
});

test("demo and module worker in Chromium", async (t) => {
  const server = serve();
  t.after(() => server.close());
  await once(server, "listening");
  const browser = await chromium.launch({ channel: process.env.RC_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const requests = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.deepEqual(errors, []);
  assert.equal(await page.evaluate(() => typeof process + typeof Buffer), "undefinedundefined");
  await page.click("#generate");
  await page.waitForFunction(() => document.querySelector("#yaml").value || document.querySelector("[role=alert]").textContent);
  assert.equal(await page.textContent("[role=alert]"), "");
  assert.equal(await page.inputValue("#yaml"), expected("api"));
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => { window.copied = text; };
  });
  await page.click("#copy");
  await page.waitForFunction(() => document.querySelector("[role=status]").textContent === "YAML copied");
  assert.equal(await page.evaluate(() => window.copied), expected("api"));
  const download = page.waitForEvent("download");
  await page.click("#download");
  assert.equal(readFileSync(await (await download).path(), "utf8"), expected("api"));
  await page.fill("#source", source("dynamic"));
  await page.click("#generate");
  await page.waitForFunction(() => document.querySelector("[role=alert]").textContent);
  assert.match(await page.textContent("[role=alert]"), /app.ts:3:16/);
  assert.equal(requests.filter((url) => url.endsWith("runtimeconditions.bindings.yaml")).length, 1);
  const result = await page.evaluate(async ({ cache, options, bad }) => {
    const { createWorkerProfiler } = await import("/dist/browser/profiler.js");
    const worker = createWorkerProfiler();
    const ready = await worker.ready;
    const request = { source: cache, options, baseURL: location.origin + "/test/fixtures/node_modules" };
    const [good, stage] = await Promise.all([
      worker.generate(request),
      worker.generate({ ...request, source: bad }).catch((error) => error.stage),
    ]);
    const pending = worker.generate(request).catch((error) => error.stage);
    await Promise.resolve();
    worker.terminate();
    return { ready, good, stage, stopped: await pending };
  }, { cache, options: cacheOptions, bad: source("unknown-field") });
  assert.equal(result.ready.version, version);
  assert.equal(result.good.profile, expected("cache"));
  assert.equal(result.stage, "extract");
  assert.equal(result.stopped, "worker");
  assert.deepEqual(errors, []);
});
