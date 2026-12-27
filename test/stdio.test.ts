/** Runs the compiled server as a real MCP client would. `npm test` builds it first. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "mempocket-stdio-"));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const run = (db: string, input: string) =>
  spawnSync(process.execPath, [entry], {
    input,
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, MEMPOCKET_DB: db },
  });

it("speaks only MCP on stdout, survives bad input and uses MEMPOCKET_DB", () => {
  const db = join(folder, "custom.db");
  const message = (body: object) => JSON.stringify({ jsonrpc: "2.0", ...body });
  const { status, stdout, stderr } = run(
    db,
    [
      message({
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      }),
      message({ method: "notifications/initialized" }),
      "this is not JSON",
      message({ id: 2, method: "tools/call", params: { name: "remember", arguments: { text: 42 } } }),
      message({ id: 3, method: "tools/call", params: { name: "remember", arguments: { text: "hello" } } }),
    ].join("\n") + "\n",
  );
  const replies = stdout.trim().split("\n").map((line) => JSON.parse(line));
  const reply = (id: number) => replies.find((r) => r.id === id);
  expect(reply(1).result.serverInfo.name).toBe("mempocket");
  expect(reply(2).result.isError).toBe(true);
  expect(JSON.parse(reply(3).result.content[0].text).memory.text).toBe("hello");
  expect(stderr).toContain(db);
  expect(existsSync(db)).toBe(true);
  expect(status).toBe(0);
});

it("explains on stderr why it cannot start", () => {
  const { status, stdout, stderr } = run(folder, "");
  expect(status).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toContain("[mempocket] Could not start");
});
