import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.js" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "universal-ai-file-manager",
    compatibilityDate: "2026-12-17",
    entrypoint,
    env: {
      DB: bindings.d1({ name: "universal-ai-file-manager-db" }),
      API_KEY: bindings.secret(),
    },
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true, headSamplingRate: 0.05 },
      issues: { enabled: true },
    },
  },
});
