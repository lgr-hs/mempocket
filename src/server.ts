import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { words } from "./search.js";
import type { ForgetTarget, MemoryStore } from "./store.js";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

const userId = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .default("default")
  .describe("Whose memories to use. Omit it if there is only one user.");
const tag = z.string().trim().min(1).max(100);
const query = z
  .string()
  .max(1000)
  .refine((value) => words(value).length > 0, "must contain at least one letter or number");

/** Shared by the two whole-database tools, which must never guess their scope. */
const scope = {
  user_id: z.string().trim().min(1).max(200).optional().describe("Only this user's memories"),
  all_users: z.literal(true).optional().describe("Set to true for the memories of every user"),
};

/** An error whose message is safe and useful to show to the agent as is. */
class InputError extends Error {}

function resolveScope(input: { user_id?: string; all_users?: true }): string | undefined {
  if ((input.user_id === undefined) === (input.all_users === undefined)) {
    throw new InputError("Provide exactly one of user_id or all_users: true.");
  }
  return input.user_id;
}

/** Runs a tool, turning any exception into an MCP error result so the server stays up. */
async function respond(tool: string, run: () => unknown): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: JSON.stringify(await run(), null, 2) }] };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (!(error instanceof InputError)) console.error(`[mempocket] ${tool} failed: ${reason}`);
    return { isError: true, content: [{ type: "text", text: `${tool} failed: ${reason}` }] };
  }
}

export function createServer(store: MemoryStore): McpServer {
  const server = new McpServer({ name: "mempocket", version });

  server.registerTool(
    "remember",
    {
      description:
        "Store a memory so it can be recalled in future sessions: preferences, facts, decisions. " +
        "Storing exactly the same text again updates the existing memory instead of duplicating it.",
      inputSchema: z.strictObject({
        user_id: userId,
        text: z.string().trim().min(1).max(10_000).describe("The memory, in plain language"),
        tags: z.array(tag).max(50).optional().describe("Optional tags, e.g. ['preferences', 'work']"),
        metadata: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Optional JSON object with extra details, e.g. { \"source\": \"chat\" }"),
        importance: z.number().int().min(1).max(5).optional().describe("1 (trivial) to 5 (critical), default 3"),
      }),
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (input) => respond("remember", () => store.remember(input)),
  );

  server.registerTool(
    "recall",
    {
      description:
        "Search memories by keyword, ranked by relevance and recency. " +
        "When the optional local model is enabled, related meanings can also match.",
      inputSchema: z.strictObject({
        user_id: userId,
        query: query.describe("Keywords to look for"),
        limit: z.number().int().min(1).max(50).default(10).describe("Maximum number of results"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ user_id, query, limit }) =>
      respond("recall", async () => ({ memories: await store.recall(user_id, query, limit) })),
  );

  server.registerTool(
    "forget",
    {
      description:
        "Permanently delete memories by memory_id, query or tag (provide exactly one). " +
        "A query deletes every memory containing all of its words. Returns what was deleted. " +
        "To erase everything, use delete_all_memories.",
      inputSchema: z.strictObject({
        user_id: userId,
        memory_id: z.number().int().positive().optional().describe("Delete only this memory"),
        query: query.optional().describe("Delete memories containing all of these words"),
        tag: tag.optional().describe("Delete memories with exactly this tag"),
      }),
      annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ user_id, memory_id, query, tag }) =>
      respond("forget", () => {
        const targets: ForgetTarget[] = [];
        if (memory_id !== undefined) targets.push({ memory_id });
        if (query !== undefined) targets.push({ query });
        if (tag !== undefined) targets.push({ tag });
        if (targets.length !== 1) {
          throw new InputError("Provide exactly one of memory_id, query or tag.");
        }
        const deleted = store.forget(user_id, targets[0]);
        return {
          deleted_count: deleted.length,
          deleted: deleted.map(({ id, text }) => ({ id, text })),
        };
      }),
  );

  server.registerTool(
    "list_memories",
    {
      description: "List everything stored about a user, newest first, one page at a time.",
      inputSchema: z.strictObject({
        user_id: userId,
        limit: z.number().int().min(1).max(200).default(50).describe("Page size"),
        offset: z.number().int().min(0).default(0).describe("How many memories to skip"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ user_id, limit, offset }) =>
      respond("list_memories", () => {
        const { total, memories } = store.list(user_id, limit, offset);
        const next = offset + memories.length;
        return { total, next_offset: memories.length > 0 && next < total ? next : null, memories };
      }),
  );

  server.registerTool(
    "memory_stats",
    {
      description: "Total number of memories, count per tag, and oldest, newest and last updated dates.",
      inputSchema: z.strictObject({ user_id: userId }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ user_id }) => respond("memory_stats", () => store.stats(user_id)),
  );

  server.registerTool(
    "export_memories",
    {
      description:
        "Export memories to a JSON file next to the database and return its path. " +
        "Provide exactly one of user_id or all_users: true. The contents are not returned to the chat.",
      inputSchema: z.strictObject(scope),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    (input) => respond("export_memories", () => store.exportToFile(resolveScope(input))),
  );

  server.registerTool(
    "delete_all_memories",
    {
      description:
        "Permanently erase ALL memories of one user or of every user (GDPR right to erasure). " +
        "Cannot be undone. Only call it after the user has explicitly asked for this. " +
        "Provide exactly one of user_id or all_users: true. Exported files are not removed.",
      inputSchema: z.strictObject({
        ...scope,
        confirm: z.literal(true).describe("Must be true, to prevent accidental erasure"),
      }),
      annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (input) =>
      respond("delete_all_memories", () => ({ deleted_count: store.deleteAll(resolveScope(input)) })),
  );

  return server;
}
