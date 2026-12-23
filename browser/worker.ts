import { generateProfile, ProfilerError, version } from "./profiler.js";

self.onmessage = async ({ data }) => {
  const { id, request } = data;
  try {
    const result = await generateProfile(request);
    self.postMessage({ id, result });
  } catch (cause) {
    const error = cause instanceof ProfilerError ? cause : new ProfilerError("internal", (cause as Error).message);
    self.postMessage({ id, error: { stage: error.stage, message: error.message, location: error.location } });
  }
};
self.postMessage({ type: "ready", version });
