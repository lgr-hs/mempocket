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

import { localModel } from "./embeddings.js";
import { disableSemantic, modelFolder, setupSemantic } from "./semantic-setup.js";
const dbPath = resolveDbPath(process.env.MEMPOCKET_DB);

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--setup-semantic") || args.includes("--disable-semantic")) {
    if (args.length !== 1) throw Error("Run one setup command at a time.");
    if (args[0] === "--disable-semantic") return disableSemantic();
    return setupSemantic(dbPath);
  }
  const folder = modelFolder();
  const store = new MemoryStore(dbPath, folder ? localModel(folder) : undefined);
  if (process.argv.includes("--backfill")) {
    try {
      const result = await store.backfill();
      console.error(result);
      if (result.failed) process.exitCode = 1;
    } finally { store.close(); }
  } else {
    await createServer(store).connect(new StdioServerTransport());
    console.error(`[mempocket] MCP server ready on stdio. Database: ${dbPath}`);
  }
}

try {
  await main();
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`[mempocket] Could not start or complete command: ${reason}`);
  process.exit(1);
}
