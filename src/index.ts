#!/usr/bin/env node
/**
 * MemPocket: persistent memory for AI agents, privacy first.
 * Entry point: opens the local database and serves MCP over stdio.
 *
 * stdout belongs to the MCP protocol. Anything meant for humans goes to stderr.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";
import { MemoryStore, resolveDbPath } from "./store.js";

const dbPath = resolveDbPath(process.env.MEMPOCKET_DB);

try {
  const store = new MemoryStore(dbPath);
  await createServer(store).connect(new StdioServerTransport());
  console.error(`[mempocket] MCP server ready on stdio. Database: ${dbPath}`);
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`[mempocket] Could not start with database ${dbPath}: ${reason}`);
  process.exit(1);
}
