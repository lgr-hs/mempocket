import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MemoryStore } from "../src/store.js";

let home: string, db: string, config: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mempocket setup "));
  db = join(home, "custom data.db");
  config = join(home, ".mempocket", "semantic.json");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(args: string[], input = "", extra: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [resolve("dist/index.js"), ...args], {
    cwd: home, encoding: "utf8", input, timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, MEMPOCKET_DB: db,
      MEMPOCKET_MODEL_DIR: "", npm_config_cache: join(home, "cache"), ...extra },
  });
  if (result.error) throw result.error;
  return result;
}

function recall() {
  const input = [
    { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18",
      capabilities: {}, clientInfo: { name: "setup-test", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/call", params: { name: "recall", arguments: { query: "food", user_id: "test" } } }
  ].map(message => JSON.stringify({ jsonrpc: "2.0", ...message })).join("\n") + "\n";
  const result = run([], input);
  expect(result.status, result.stderr).toBe(0);
  const reply = result.stdout.trim().split("\n").map(line => JSON.parse(line)).find(x => x.id === 2);
  return JSON.parse(reply.result.content[0].text).memories;
}

it("rejects conflicting commands without installing a runtime", () => {
  const result = run(["--setup-semantic", "--disable-semantic"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(existsSync(config)).toBe(false);
  expect(existsSync(db)).toBe(false);
});

it("preserves data and keyword mode when installation fails", async () => {
  const store = new MemoryStore(db);
  await store.remember({ user_id: "test", text: "I like pizza" });
  store.close();
  const result = run(["--setup-semantic"], "", { npm_config_offline: "true", NPM_CONFIG_OFFLINE: "true" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("installation failed");
  expect(result.stdout).toBe("");
  expect(existsSync(config)).toBe(false);
  const reopened = new MemoryStore(db);
  expect(await reopened.recall("test", "pizza", 1)).toHaveLength(1);
  reopened.close();
  expect(recall()).toEqual([]);
});

it.runIf(process.env.TEST_SETUP === "1")("sets up, backfills, restarts, disables and reuses MiniLM offline", async () => {
  const store = new MemoryStore(db);
  await store.remember({ user_id: "test", text: "I like pizza" });
  store.close();
  expect(recall()).toEqual([]);
  const setup = run(["--setup-semantic"]);
  expect(setup.status, setup.stderr).toBe(0);
  expect(setup.stdout).toBe("");
  expect(setup.stderr).toContain("Indexed: 1. Failed: 0");
  const saved = readFileSync(config, "utf8");
  expect(recall()).toMatchObject([{ text: "I like pizza" }]);
  expect(run(["--disable-semantic"]).status).toBe(0);
  expect(recall()).toEqual([]);
  const again = run(["--setup-semantic"], "", { npm_config_offline: "true" });
  expect(again.status, again.stderr).toBe(0);
  expect(again.stderr).toContain("Indexed: 0. Failed: 0");
  expect(again.stderr).not.toContain("Installing");
  expect(readFileSync(config, "utf8")).toBe(saved);
  expect(recall()).toHaveLength(1);
}, 150000);
