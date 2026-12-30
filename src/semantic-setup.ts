import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { localModel, type Embedder } from "./embeddings.js";
import { MemoryStore } from "./store.js";

const root = join(homedir(), ".mempocket");
const config = join(root, "semantic.json");

// Only load managed runtimes created under our own home directory, never a
// model path supplied by a shared SQLite database or the working directory.
function settings(): { folder: string; enabled: boolean } | undefined {
  try {
    const value = JSON.parse(readFileSync(config, "utf8"));
    if (typeof value?.runtime !== "string" || !/^minilm-v1-[a-zA-Z0-9]{6}$/.test(value.runtime)
        || typeof value.enabled !== "boolean") throw Error();
    return { folder: join(root, value.runtime), enabled: value.enabled };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.error("[mempocket] Invalid semantic settings. Run --setup-semantic to repair.");
    return undefined;
  }
}

function save(folder: string, enabled: boolean) {
  const temp = mkdtempSync(join(root, ".settings-"));
  try {
    const file = join(temp, "semantic.json");
    writeFileSync(file, JSON.stringify({ runtime: basename(folder), enabled }), { mode: 0o600 });
    renameSync(file, config);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function modelFolder() {
  const override = process.env.MEMPOCKET_MODEL_DIR?.trim();
  if (override) return override;
  const saved = settings();
  return saved?.enabled ? saved.folder : undefined;
}

export function disableSemantic() {
  const saved = settings();
  if (saved?.enabled) save(saved.folder, false);
  console.error("[mempocket] Automatic semantic search disabled. Restart your MCP client.");
  if (process.env.MEMPOCKET_MODEL_DIR)
    console.error("[mempocket] Unset MEMPOCKET_MODEL_DIR to remove the manual override.");
}

function install(folder: string) {
  const args = ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact",
    "@huggingface/tokenizers@0.3.0", "onnxruntime-node@1.22.0",
    "@xcidos/genesis-memory-model@0.1.0-alpha.1"];
  writeFileSync(join(folder, "package.json"), '{"private":true}', { mode: 0o600 });
  const options = { cwd: folder, stdio: ["ignore", 2, 2] as ["ignore", number, number] };
  try {
    // Windows npm is a .cmd wrapper. Only literal arguments reach the shell.
    if (process.platform === "win32")
      execFileSync("cmd.exe", ["/d", "/s", "/c", "npm.cmd", ...args], options);
    else execFileSync("npm", args, options);
  } catch {
    throw Error("Model installation failed. Check npm, network and disk space, then retry --setup-semantic.");
  }
}

async function verify(model: Embedder) {
  const probe = new MemoryStore(":memory:", model);
  try {
    await probe.remember({ user_id: "probe", text: "I like pizza" });
    await probe.remember({ user_id: "probe", text: "deploy databases" });
    const hits = await probe.recall("probe", "food", 2);
    if (hits.length !== 1 || hits[0].text !== "I like pizza")
      throw Error("Local semantic search failed its self-test. Check Node.js and platform support.");
  } finally { probe.close(); }
}

export async function setupSemantic(path: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  let folder = settings()?.folder;
  let model: Embedder | undefined;
  if (folder) {
    try {
      model = localModel(folder);
      await verify(model);
    } catch {
      console.error("[mempocket] Replacing an unavailable runtime.");
      model = undefined;
    }
  }
  let fresh: string | undefined;
  try {
    if (!model || !folder) {
      console.error("[mempocket] Installing local MiniLM runtime with npm...");
      fresh = folder = mkdtempSync(join(root, "minilm-v1-"));
      install(folder);
      model = localModel(folder);
      await verify(model);
    }
    console.error("[mempocket] Self-test passed. Indexing existing memories...");
    const store = new MemoryStore(path, model);
    try {
      const { indexed, failed } = await store.backfill();
      console.error(`[mempocket] Indexed: ${indexed}. Failed: ${failed}.`);
      if (failed) throw Error("Some memories could not be indexed. Retry --setup-semantic.");
    } finally { store.close(); }
    save(folder, true);
    fresh = undefined;
    console.error("[mempocket] Semantic search enabled. Restart your MCP client.");
    if (process.env.MEMPOCKET_MODEL_DIR)
      console.error("[mempocket] Unset MEMPOCKET_MODEL_DIR to use the managed runtime.");
  } finally {
    if (fresh) rmSync(fresh, { recursive: true, force: true, maxRetries: 2 });
  }
}
