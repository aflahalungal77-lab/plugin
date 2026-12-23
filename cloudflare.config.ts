import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.js" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "universal-ai-file-manager",
    compatibilityDate: "2026-12-17",
    entrypoint,
    env: {
      DB: bindings.d1({
        id: "ada09b65-f734-4ec8-940b-3b206adab239",
        name: "universal-ai-file-manager-db",
      }),
      API_KEY: bindings.secret(),
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true, headSamplingRate: 0.05 },
      issues: { enabled: true },
    },
  },
});
