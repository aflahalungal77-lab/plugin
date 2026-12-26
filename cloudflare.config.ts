import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.js" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "universal-ai-file-manager",
    compatibilityDate: "2026-12-26",
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    entrypoint,
    env: {
      DB: bindings.d1({
        id: "ada09b65-f734-4ec8-940b-3b206adab239",
        name: "universal-ai-file-manager-db",
      }),
      API_KEY: bindings.secret(),
      AGENT_API_KEY: bindings.secret(),
      OWNER_PASSWORD_HASH: bindings.secret(),
      SESSION_SECRET: bindings.secret(),
      OAUTH_KV: bindings.kv({}),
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
