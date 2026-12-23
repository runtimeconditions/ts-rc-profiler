import { cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";

const outdir = "dist/browser";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const schemas = Object.fromEntries(readdirSync("schemas").filter((file) => file.endsWith(".yaml"))
  .map((file) => [file, readFileSync(`schemas/${file}`, "utf8")]));

await build({
  entryPoints: ["browser/profiler.ts"],
  outdir,
  platform: "browser",
  format: "esm",
  target: "es2022",
  bundle: true,
  minify: true,
  define: { SCHEMAS: JSON.stringify(schemas), VERSION: JSON.stringify(version), process: "undefined" },
  plugins: [{
    name: "browser-platform",
    setup(build) {
      build.onResolve({ filter: /^\.\/platform\.js$/ }, () => ({ path: resolve("browser/platform.ts") }));
    },
  }],
});
// Leave the worker's relative import intact so both entry points use the same bundle.
await build({ entryPoints: ["browser/worker.ts"], outdir, format: "esm", target: "es2022" });
for (const file of ["browser/profiler.d.ts", "src/options.d.ts", "src/errors.d.ts"]) {
  cpSync(`dist/browser-types/${file}`, `${outdir}/types/${file}`);
}
writeFileSync(`${outdir}/profiler.d.ts`, 'export * from "./types/browser/profiler.js";\n');
