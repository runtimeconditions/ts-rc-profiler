import { fail, ProfilerError } from "../src/errors.js";
import { buildProfile, profileYaml } from "../src/profile.js";
import { SourceExtractor } from "../src/source.js";
import type { ProfileOptions } from "../src/options.js";
import { resolveBindings } from "./loader.js";
import { project } from "./source.js";

export { ProfilerError, type ProfileOptions };

export type Source = string | Record<string, string>;
export type Packages = Map<string, Map<string, Uint8Array>>;
export interface BindingOptions {
  modules?: Record<string, string>;
  resources?: Packages;
  baseURL?: string;
}

declare const VERSION: string;
export const version: string = VERSION;

export interface Request extends BindingOptions {
  source: Source;
  options: ProfileOptions;
}

export interface Result {
  profile: string;
  profileJSON: string;
  modules: Record<string, string>;
  version: string;
}

export interface WorkerProfiler {
  ready: Promise<{ version: string }>;
  generate(request: Request): Promise<Result>;
  terminate(): void;
}

export function detectModules(source: Source): string[] {
  return project(source).names;
}

export async function generateProfile({ profiler, ...request }: Request & { profiler?: WorkerProfiler }): Promise<Result> {
  if (profiler) return profiler.generate(request);
  const { source, options } = request;
  if (!options?.name || !options.workloadUri) fail("usage", "name and workloadUri are required");
  const { input, paths, names } = project(source);
  const { catalog, modules } = await resolveBindings(names, request);
  const extraction = new SourceExtractor(input, catalog).run(paths);
  const profile = buildProfile(extraction, catalog, options);
  return { profile: profileYaml(profile), profileJSON: JSON.stringify(profile), modules, version };
}

export function profileFromMemory(source: Source, resources: Packages, options: ProfileOptions): Promise<Result> {
  return generateProfile({ source, resources, options });
}

export function createWorkerProfiler(workerURL = new URL("./worker.js", import.meta.url)): WorkerProfiler {
  const worker = new Worker(workerURL, { type: "module" });
  const pending = new Map<number, { resolve(result: Result): void; reject(error: Error): void }>();
  let next = 0;
  let stopped: ProfilerError | undefined;
  let initialized: (info: { version: string }) => void;
  let failed: (error: Error) => void;
  const ready = new Promise<{ version: string }>((resolve, reject) => {
    initialized = resolve;
    failed = reject;
  });

  function stop(message: string) {
    if (stopped) return;
    stopped = new ProfilerError("worker", message);
    worker.terminate();
    failed(stopped);
    for (const call of pending.values()) call.reject(stopped);
    pending.clear();
  }

  worker.onerror = (event) => stop(event.message || "worker failed to load");
  worker.onmessageerror = () => stop("cannot deserialize worker response");
  worker.onmessage = ({ data }) => {
    if (data.type === "ready") return initialized({ version: data.version });
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    if (data.error) {
      const { stage, message, location } = data.error;
      call.reject(new ProfilerError(stage, message, location));
    } else {
      call.resolve(data.result);
    }
  };

  return {
    ready,
    async generate(request) {
      await ready;
      if (stopped) throw stopped;
      return new Promise((resolve, reject) => {
        const id = ++next;
        worker.postMessage({ id, request });
        pending.set(id, { resolve, reject });
      });
    },
    terminate: () => stop("worker terminated"),
  };
}
