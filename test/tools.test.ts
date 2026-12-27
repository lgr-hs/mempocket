import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import Database from "better-sqlite3";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rank } from "../src/search.js";
import { createServer } from "../src/server.js";
import { MemoryStore, resolveDbPath } from "../src/store.js";

let folder: string;
let dbPath: string;
let store: MemoryStore;
let client: Client;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "mempocket-test-"));
  dbPath = join(folder, "nested", "mempocket.db");
  store = new MemoryStore(dbPath);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([createServer(store).connect(serverSide), client.connect(clientSide)]);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await client.close();
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

async function raw(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as Array<{ text: string }>;
  return { isError: result.isError === true, text: content.text };
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const { isError, text } = await raw(name, args);
  if (isError) throw new Error(text);
  return JSON.parse(text);
}

const texts = (result: { memories: Array<{ text: string }> }) => result.memories.map((m) => m.text);

it("exposes the five core tools and the two GDPR tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    "delete_all_memories",
    "export_memories",
    "forget",
    "list_memories",
    "memory_stats",
    "recall",
    "remember",
  ]);
});

describe("remember", () => {
  it("stores text, tags, metadata, importance and timestamps", async () => {
    const { created, memory } = await call("remember", {
      user_id: "ana",
      text: "Prefers dark mode",
      tags: ["ui", "ui", "preferences"],
      metadata: { source: "chat", nested: { n: 1 } },
      importance: 5,
    });
    expect(created).toBe(true);
    expect(memory).toMatchObject({
      id: 1,
      user_id: "ana",
      text: "Prefers dark mode",
      tags: ["ui", "preferences"],
      metadata: { source: "chat", nested: { n: 1 } },
      importance: 5,
    });
    expect(memory.created_at).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    expect(memory.updated_at).toBe(memory.created_at);
  });

  it("applies defaults", async () => {
    const { memory } = await call("remember", { text: "Lives in Rome" });
    expect(memory).toMatchObject({ user_id: "default", tags: [], metadata: {}, importance: 3 });
  });

  it("updates the existing memory when the same text is stored again", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    await call("remember", { text: "Likes tea", tags: ["drinks"], importance: 4 });
    vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
    const { created, memory } = await call("remember", { text: "Likes tea", metadata: { v: 2 } });
    expect(created).toBe(false);
    expect(memory).toMatchObject({
      id: 1,
      tags: ["drinks"],
      metadata: { v: 2 },
      importance: 4,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-02-01T00:00:00.000Z",
    });
    expect((await call("list_memories")).total).toBe(1);
  });

  it.each([
    ["empty text", { text: "   " }],
    ["missing text", {}],
    ["importance out of range", { text: "x", importance: 9 }],
    ["tags of the wrong type", { text: "x", tags: "work" }],
    ["unknown fields", { text: "x", user: "ana" }],
  ])("rejects %s", async (_, args) => {
    expect((await raw("remember", args)).isError).toBe(true);
    expect((await call("list_memories")).total).toBe(0);
  });
});

describe("recall", () => {
  it("ranks memories matching more keywords first and omits non-matches", async () => {
    await call("remember", { text: "Drinks coffee at work" });
    await call("remember", { text: "Favourite coffee is espresso" });
    await call("remember", { text: "Has a cat" });
    expect(texts(await call("recall", { query: "espresso coffee" }))).toEqual([
      "Favourite coffee is espresso",
      "Drinks coffee at work",
    ]);
  });

  it("ranks the more recent memory first when relevance is equal", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    await call("remember", { text: "Project deadline is March" });
    vi.setSystemTime(new Date("2026-03-01T00:00:00Z"));
    await call("remember", { text: "Project deadline is April" });
    expect(texts(await call("recall", { query: "deadline" }))[0]).toBe("Project deadline is April");
  });

  it("gives rare words more weight and uses importance to break ties", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const item = (text: string, importance = 3) => ({ text, tags: [], importance, updated_at: at });
    const items = [item("the cat"), item("the dog"), item("likes espresso"), item("the bird", 5)];
    const result = rank(items, "the espresso", Date.parse(at));
    expect(result.map((r) => r.text)).toEqual(["likes espresso", "the bird", "the cat", "the dog"]);
  });

  it("ignores case and accents, and searches tags and partial words", async () => {
    await call("remember", { text: "Adora CAFÉ de manhã", tags: ["pequeno-almoço"] });
    for (const query of ["cafe", "Manhã", "almoco", "peque"]) {
      expect((await call("recall", { query })).memories).toHaveLength(1);
    }
  });

  it("respects the limit and keeps users apart", async () => {
    for (let i = 0; i < 12; i++) await call("remember", { text: `note number ${i}` });
    await call("remember", { user_id: "ana", text: "note from ana" });
    expect((await call("recall", { query: "note" })).memories).toHaveLength(10);
    expect((await call("recall", { query: "note", limit: 3 })).memories).toHaveLength(3);
    expect(texts(await call("recall", { user_id: "ana", query: "note" }))).toEqual(["note from ana"]);
  });

  it("returns an empty list when nothing matches and rejects invalid input", async () => {
    expect((await call("recall", { query: "nothing" })).memories).toEqual([]);
    expect((await raw("recall", { query: "?!" })).isError).toBe(true);
    expect((await raw("recall", { query: "x", limit: 0 })).isError).toBe(true);
  });
});

describe("forget", () => {
  beforeEach(async () => {
    await call("remember", { text: "Allergic to peanuts", tags: ["health"] });
    await call("remember", { text: "Art class on Monday", tags: ["hobby"] });
    await call("remember", { text: "Starts work on Monday", tags: ["work"] });
  });

  it("deletes by id, only for the given user", async () => {
    expect((await call("forget", { user_id: "ana", memory_id: 1 })).deleted_count).toBe(0);
    expect(await call("forget", { memory_id: 1 })).toEqual({
      deleted_count: 1,
      deleted: [{ id: 1, text: "Allergic to peanuts" }],
    });
    expect((await call("list_memories")).total).toBe(2);
  });

  it("deletes by query only when every word matches as a whole word", async () => {
    expect((await call("forget", { query: "monday peanuts" })).deleted_count).toBe(0);
    expect((await call("forget", { query: "art" })).deleted).toEqual([
      { id: 2, text: "Art class on Monday" },
    ]);
  });

  it("deletes by exact tag", async () => {
    expect((await call("forget", { tag: "wor" })).deleted_count).toBe(0);
    expect((await call("forget", { tag: "work" })).deleted_count).toBe(1);
  });

  it("requires exactly one target", async () => {
    expect((await raw("forget")).text).toContain("exactly one");
    expect((await raw("forget", { memory_id: 1, query: "art" })).isError).toBe(true);
    expect((await raw("forget", { query: " " })).isError).toBe(true);
    expect((await call("list_memories")).total).toBe(3);
  });
});

describe("list_memories", () => {
  it("pages through everything, newest first", async () => {
    for (let i = 1; i <= 5; i++) await call("remember", { text: `memory ${i}` });
    const first = await call("list_memories", { limit: 2 });
    expect(first).toMatchObject({ total: 5, next_offset: 2 });
    expect(texts(first)).toEqual(["memory 5", "memory 4"]);
    const last = await call("list_memories", { limit: 2, offset: 4 });
    expect(last.next_offset).toBeNull();
    expect(texts(last)).toEqual(["memory 1"]);
    expect(await call("list_memories", { offset: 99 })).toEqual({
      total: 5,
      next_offset: null,
      memories: [],
    });
  });

  it("rejects invalid pages", async () => {
    expect((await raw("list_memories", { offset: -1 })).isError).toBe(true);
    expect((await raw("list_memories", { limit: 201 })).isError).toBe(true);
  });
});

describe("memory_stats", () => {
  it("reports totals, tags and dates", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    await call("remember", { text: "one", tags: ["work", "ai"] });
    vi.setSystemTime(new Date("2026-02-01T00:00:00Z"));
    await call("remember", { text: "two", tags: ["work"] });
    vi.setSystemTime(new Date("2026-03-01T00:00:00Z"));
    await call("remember", { text: "one" });
    expect(await call("memory_stats")).toEqual({
      total: 2,
      oldest_created_at: "2026-01-01T00:00:00.000Z",
      newest_created_at: "2026-02-01T00:00:00.000Z",
      last_updated_at: "2026-03-01T00:00:00.000Z",
      by_tag: [
        { tag: "work", count: 2 },
        { tag: "ai", count: 1 },
      ],
    });
  });

  it("handles a user with no memories", async () => {
    expect(await call("memory_stats")).toMatchObject({ total: 0, oldest_created_at: null, by_tag: [] });
  });
});

describe("GDPR tools", () => {
  beforeEach(async () => {
    await call("remember", { user_id: "ana", text: "xyzzy-secret-of-ana", metadata: { a: 1 } });
    await call("remember", { user_id: "rui", text: "xyzzy-secret-of-rui" });
  });

  it("exports one user or everyone to a JSON file", async () => {
    const one = await call("export_memories", { user_id: "ana" });
    expect(one.count).toBe(1);
    const content = JSON.parse(readFileSync(one.file, "utf8"));
    expect(content).toMatchObject({ format: "mempocket-export", version: 1, count: 1 });
    expect(content.memories[0]).toMatchObject({ text: "xyzzy-secret-of-ana", metadata: { a: 1 } });
    await new Promise((done) => setTimeout(done, 5));
    expect((await call("export_memories", { all_users: true })).count).toBe(2);
  });

  it("erases one user without touching the others", async () => {
    expect(await call("delete_all_memories", { user_id: "ana", confirm: true })).toEqual({
      deleted_count: 1,
    });
    expect((await call("list_memories", { user_id: "rui" })).total).toBe(1);
  });

  it("erases everyone and leaves no trace of the text in the database file", async () => {
    expect(readFileSync(dbPath, "latin1")).toContain("xyzzy-secret");
    expect((await call("delete_all_memories", { all_users: true, confirm: true })).deleted_count).toBe(2);
    expect(readFileSync(dbPath, "latin1")).not.toContain("xyzzy-secret");
    expect(existsSync(`${dbPath}-journal`)).toBe(false);
  });

  it("requires confirmation and an explicit scope", async () => {
    expect((await raw("delete_all_memories", { all_users: true })).isError).toBe(true);
    expect((await raw("delete_all_memories", { confirm: true })).isError).toBe(true);
    expect((await raw("delete_all_memories", { user_id: "ana", all_users: true, confirm: true })).isError).toBe(true);
    expect((await raw("export_memories")).isError).toBe(true);
    expect((await call("memory_stats", { user_id: "ana" })).total).toBe(1);
  });
});

describe("storage", () => {
  it("turns database failures into tool errors and keeps serving", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "stats").mockImplementationOnce(() => {
      throw new Error("disk I/O error");
    });
    expect(await raw("memory_stats")).toEqual({
      isError: true,
      text: "memory_stats failed: disk I/O error",
    });
    expect(log).toHaveBeenCalledOnce();
    expect((await call("memory_stats")).total).toBe(0);
  });

  it("persists across restarts", async () => {
    await call("remember", { text: "still here" });
    const reopened = new MemoryStore(dbPath);
    expect(reopened.list("default", 10, 0).total).toBe(1);
    reopened.close();
  });

  it("upgrades a database created by the original prototype", () => {
    const oldPath = join(folder, "old.db");
    const old = new Database(oldPath);
    old.exec(`
      CREATE TABLE memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, text TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]', importance INTEGER NOT NULL DEFAULT 3,
        created_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO memories (user_id, text, created_at) VALUES ('ana', 'old', '2026-01-02 03:04:05');
    `);
    old.close();
    const upgraded = new MemoryStore(oldPath);
    expect(upgraded.list("ana", 10, 0).memories[0]).toMatchObject({
      metadata: {},
      created_at: "2026-01-02T03:04:05.000Z",
      updated_at: "2026-01-02T03:04:05.000Z",
    });
    upgraded.close();
  });

  it("resolves the database path", () => {
    const fallback = join(homedir(), ".mempocket", "mempocket.db");
    expect(resolveDbPath()).toBe(fallback);
    expect(resolveDbPath("")).toBe(fallback);
    expect(resolveDbPath("~/x.db")).toBe(join(homedir(), "x.db"));
    expect(resolveDbPath("data/x.db")).toBe(resolve("data/x.db"));
  });
});
