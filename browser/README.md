# TypeScript profiler for the Playground

A website can generate a validated Runtime Conditions profile directly in
the browser. The website uses the browser API to fetch the required extension
definitions and binding mappings, or supplies them from memory. The profiler
uses these resources to statically analyze the TypeScript source and generate
a validated profile without executing the submitted code.

## Try the demo

From the repository root with Node.js 20.19 or newer, run

```sh
npm ci
npm run demo
```

Open <http://127.0.0.1:8080/> and select **Generate Profile**. Edit the HTTP
path, run again, then copy or download the YAML. Try replacing `base` in
`path: base` with `getPath()` to see a source location and extraction error.
The local server only serves static files. It maps package requests to the
two reviewed 0.1.0 fixtures so the demo works without internet after setup.

## Release files

Download `ts-rc-profiler_v<version>_browser.tar.gz` and `SHA256SUMS` from
the same [GitHub release](https://github.com/runtimeconditions/ts-rc-profiler/releases).
Verify the archive against its entry in the checksum file, then extract
`profiler.js` and `worker.js` into the same directory on your website.
These two files contain the browser runtime. The Playground can serve them
from its own origin. Binding resources are loaded separately as described
under [binding selection](#binding-selection-and-offline-use).

## Use the module

Run `npm run build:browser` and copy **dist/browser/** to the Playground's
static assets. Keep `profiler.js` and `worker.js` together. The schemas, parser,
hash function and validators are bundled. The declaration files describe the
public API. The npm prepack step includes this directory and exposes
`@runtimeconditions/typescript-profiler/browser`. The root export is for Node.

In a module script beside the two JavaScript files, you can run

```js
import { createWorkerProfiler, generateProfile } from "./profiler.js";

const profiler = createWorkerProfiler();
try {
  const { version } = await profiler.ready;
  const result = await generateProfile({
    source: `
      import { cache, KeyValue, KeyValueEngine } from "@runtimeconditions/common-integrations";
      cache(new KeyValue({ engine: KeyValueEngine.Redis }));
    `,
    modules: { "@runtimeconditions/common-integrations": "0.1.0" },
    options: {
      name: "my-service",
      workloadUri: "https://example.com/my-service",
      workloadVersion: "1.0.0",
    },
    profiler,
  });
  console.log(version, result.profile, JSON.parse(result.profileJSON), result.modules);
} catch (error) {
  console.error(error.stage, error.location, error.message);
} finally {
  profiler.terminate();
}
```

In the Playground, import the module when TypeScript is selected. Reuse one
worker across edits, pass the editor text as `source`, and display
`result.profile` as YAML. Each request has its own promise. Results may arrive
out of order during downloads. Terminate on disposal or language change to
reject outstanding calls and release the worker's cache. The module exports
`version`, and the result includes the profiler version and resolved modules.
Only `workloadVersion` is optional within `options`.

Use a modern browser with ES modules, module workers and streaming fetch.
Serve JavaScript with a JavaScript MIME type over HTTP(S). Host the worker on
the page's origin. If importing the ES module across origins, enable CORS and
pass a same-origin URL to `createWorkerProfiler(new URL("/ts/worker.js", location.href))`
with the same build of `profiler.js` beside that worker. Allow the worker and
binding host in the site's content security policy. Ajv compiles trusted
schemas dynamically, so a policy blocking dynamic code generation in the
worker will prevent validation. Only use trusted binding sources.

## Binding selection and offline use

`detectModules(source)` lists package names from static imports without
network access. `generateProfile` resolves those names plus any explicit
`modules` entries. Pin exact npm versions for reproducible examples. When a
version is omitted the loader asks for latest, which can expose different
generated class names. The reviewed examples use 0.1.0.

The default host for binding metadata is jsDelivr's npm CDN.
The [package.json for common-integrations@0.1.0](https://cdn.jsdelivr.net/npm/@runtimeconditions/common-integrations@0.1.0/package.json)
is one example. The loader builds URLs from the imported or explicitly
selected packages and their resolved versions.
Only package names, version selectors and resource paths go to that host.
Set `baseURL` to an absolute URL for a trusted mirror that serves
`<baseURL>/<package>@<selector>/<path>` with browser CORS access.
For floating selectors the loader reads package.json first, then fetches
the files at the exact version. It follows generated package dependencies
(exact, caret and tilde versions), allowing one compatible version per name.
Pin the dependency explicitly if latest conflicts with a required range.
This uses individual files, so npm tarballs and ZIP archives are unsupported.

For offline use, supply a Map covering every required binding and dependency.
Each key is a package name. Each value is a Map from these relative paths to
original Uint8Array bytes, preserving newlines and encoding.

- `package.json`
- `runtimeconditions.file-manifest.yaml`
- `runtimeconditions/runtimeconditions.bindings.yaml`
- `runtimeconditions/runtimeconditions.binding-model.yaml`
- `runtimeconditions/runtimeconditions.extension.yaml`

```js
import { profileFromMemory } from "./profiler.js";

const resources = new Map([["@runtimeconditions/common-integrations", files]]);
const result = await profileFromMemory(source, resources, options);
// To do the same work off the main thread, use an active worker.
const background = await profiler.generate({ source, resources, options });
```

Supplying `resources` disables all package downloads. Without a worker,
`generateProfile` and `profileFromMemory` do CPU work on the calling thread.
Network mode shares up to 32 exact package downloads per module instance.
Failed downloads can be retried. Each generation verifies the raw file digests,
package identities, schemas and dependency extension digests as the CLI does.
The manifest checks consistency within a package. They do not authenticate
the publisher.

## Source limits and tests

Use a string or a record such as `{ "src/app.ts": app, "src/config.ts": config }`.
All files are scanned in sorted order. Relative imports can use `./config.js`
to reference `config.ts`. The browser accepts static imports of
`@runtimeconditions/*` package roots and supplied relative files. It rejects
dynamic imports, CommonJS require, re-exports from other modules, unrelated
packages and paths outside the virtual project. It has no tsconfig discovery
or type checking. The CLI's [static expression limits](../README.md#limits)
and 64 MiB per-file limit apply.

```sh
npm test
npx playwright install chromium
npm run test:browser
npm pack --dry-run
```

Set `RC_BROWSER_CHANNEL=chrome` to use installed Chrome instead of Playwright's
Chromium. Browser tests build both targets, compare API and cache output with
the CLI and reviewed YAML, and exercise the demo and worker over loopback.
They require no CDN access.
