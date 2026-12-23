import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// Only serve the demo, browser build and the example files.
export function serve(port = 0) {
  const server = createServer(async (request, response) => {
    const path = request.url === "/" ? "/demo.html" : request.url.replace(/@(?:0\.1\.0|\^0\.1\.0|latest)\//, "/");
    const allowed = /^\/(demo\.html|dist\/browser\/(profiler|worker)\.js|test\/fixtures\/(workloads\/api\/src\/app\.ts|node_modules\/@runtimeconditions\/[\w-]+\/(package\.json|runtimeconditions\.file-manifest\.yaml|runtimeconditions\/runtimeconditions\.[\w-]+\.yaml)))$/;
    try {
      if (!allowed.test(path)) throw new Error("unknown path");
      const bytes = await readFile("." + path);
      const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".html") ? "text/html" : "text/plain";
      response.writeHead(200, { "Content-Type": type + "; charset=utf-8" }).end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  return server.listen(port, "127.0.0.1");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  serve(8080).on("listening", () => console.log("http://127.0.0.1:8080/"));
}
