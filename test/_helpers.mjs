// Shared test helpers: every test gets throwaway store, workspace and projects folders, set
// through the same environment variables the runtime reads, so no test touches ~/.claude.
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function sandbox() {
  const base = mkdtempSync(join(tmpdir(), "albert-test-"));
  const env = {
    ALBERT_STORE_ROOT: join(base, "store"),
    ALBERT_WORKSPACE_ROOT: join(base, "workspace"),
    ALBERT_PROJECTS_DIR: join(base, "projects"),
  };
  for (const d of Object.values(env)) mkdirSync(d, { recursive: true });
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  return {
    base,
    ...env,
    restore() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(base, { recursive: true, force: true });
    },
  };
}

export const RUNTIME = new URL("../harness/runtime/", import.meta.url);
