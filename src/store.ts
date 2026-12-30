import Database from "better-sqlite3";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { rank, words } from "./search.js";
import { cosine, type Embedder } from "./embeddings.js";

export interface Memory {
  id: number;
  user_id: string;
  text: string;
  tags: string[];
  metadata: Record<string, unknown>;
  importance: number;
  created_at: string;
  updated_at: string;
}

export interface RememberInput {
  user_id: string;
  text: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  importance?: number;
}

export type ForgetTarget = { memory_id: number } | { query: string } | { tag: string };

type Row = Omit<Memory, "tags" | "metadata"> & { tags: string; metadata: string };

type Indexed = Row & { embedding: Buffer | null; embedding_model: string | null };
const toMemory = ({ embedding, embedding_model, ...row }: Indexed): Memory => ({
  ...row,
  tags: JSON.parse(row.tags),
  metadata: JSON.parse(row.metadata),
});

/** MEMPOCKET_DB if set (a leading ~ is expanded), otherwise ~/.mempocket/mempocket.db. */
export function resolveDbPath(configured?: string): string {
  const path = configured?.trim();
  if (!path) return join(homedir(), ".mempocket", "mempocket.db");
  if (path === ":memory:") return path;
  return resolve(path.replace(/^~(?=[/\\])/, () => homedir()));
}

export class MemoryStore {
  private readonly db: Database.Database;

  constructor(private readonly path: string, private readonly model?: Embedder) {
    if (path !== ":memory:") {
      // Memories are personal data: new folders and files are readable by their owner only.
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      closeSync(openSync(path, "a", 0o600));
    }
    this.db = new Database(path);
    // Several MCP clients may share the file, so wait for locks instead of failing.
    this.db.pragma("busy_timeout = 5000");
    // Overwrite deleted rows with zeros, so forgotten text does not linger in the file.
    this.db.pragma("secure_delete = ON");
    this.db.transaction(() => this.migrate()).immediate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        text TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        metadata TEXT NOT NULL DEFAULT '{}',
        importance INTEGER NOT NULL DEFAULT 3,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    // Databases created by the original prototype lack these two columns.
    const columns = this.db.pragma("table_info(memories)") as Array<{ name: string }>;
    const has = (name: string) => columns.some((column) => column.name === name);
    if (!has("embedding")) this.db.exec("ALTER TABLE memories ADD COLUMN embedding BLOB");
    if (!has("embedding_model")) this.db.exec("ALTER TABLE memories ADD COLUMN embedding_model TEXT");
    if (!has("metadata")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN metadata TEXT NOT NULL DEFAULT '{}'");
    }
    if (!has("updated_at")) {
      this.db.exec(`
        ALTER TABLE memories ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
        UPDATE memories SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at);
        UPDATE memories SET updated_at = created_at;
      `);
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id);
      CREATE INDEX IF NOT EXISTS idx_memories_user_created ON memories(user_id, created_at);
    `);
  }

  /**
   * Saves a memory. If this user already has one with exactly the same text, that
   * memory is updated (only the fields provided) instead of being duplicated.
   */
  async remember(input: RememberInput): Promise<{ created: boolean; memory: Memory }> {
    const known = this.model && this.db.prepare(
      "SELECT 1 FROM memories WHERE user_id=? AND text=? AND embedding_model=? AND embedding IS NOT NULL"
    ).get(input.user_id, input.text, this.model.id);
    const vector = known ? null : await this.encode(input.text);
    return this.db
      .transaction(() => {
        const now = new Date().toISOString();
        const existing = this.db
          .prepare("SELECT * FROM memories WHERE user_id = ? AND text = ?")
          .get(input.user_id, input.text) as Indexed | undefined;
        const previous = existing && toMemory(existing);
        const tags = JSON.stringify([...new Set(input.tags ?? previous?.tags ?? [])]);
        const metadata = JSON.stringify(input.metadata ?? previous?.metadata ?? {});
        const importance = input.importance ?? previous?.importance ?? 3;

        const row = previous
          ? this.db
              .prepare(
                `UPDATE memories SET tags = ?, metadata = ?, importance = ?, updated_at = ?
                 WHERE id = ? RETURNING *`,
              )
              .get(tags, metadata, importance, now, previous.id)
          : this.db
              .prepare(
                `INSERT INTO memories (user_id, text, tags, metadata, importance, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
              )
              .get(input.user_id, input.text, tags, metadata, importance, now, now);
        const memory = toMemory(row as Indexed);
        if (vector) this.index(memory.id, memory.text, vector);
        return { created: !previous, memory };
      })
      .immediate();
  }

  private warned = false;
  private async encode(text: string) {
    if (!this.model) return null;
    try {
      const v = await this.model.encode(text);
      if (v.every(Number.isFinite) && v.some(n => n !== 0)) return v;
    } catch { /* Never log input or provider errors containing private text. */ }
    if (!this.warned) console.error("[mempocket] Local embedding unavailable; using keywords.");
    this.warned = true;
    return null;
  }

  private index(id: number, text: string, v: Float32Array) {
    const blob = Buffer.alloc(v.length * 4);
    v.forEach((n, i) => blob.writeFloatLE(n, i * 4));
    return this.db.prepare("UPDATE memories SET embedding=?, embedding_model=? WHERE id=? AND text=?")
      .run(blob, this.model!.id, id, text).changes;
  }

  async backfill() {
    if (!this.model) throw new Error("Run --setup-semantic or set MEMPOCKET_MODEL_DIR first");
    let indexed = 0, failed = 0, cursor = -1;
    const next = this.db.prepare(`SELECT id,text FROM memories WHERE id>?
      AND (embedding IS NULL OR embedding_model IS NOT ?) ORDER BY id LIMIT 64`);
    while (true) {
      const batch = next.all(cursor, this.model.id) as Pick<Row,"id"|"text">[];
      if (!batch.length) return { indexed, failed };
      for (const row of batch) {
        cursor = row.id;
        const v = await this.encode(row.text);
        if (v) indexed += this.index(row.id, row.text, v);
        else failed++;
      }
    }
  }

  async recall(userId: string, query: string, limit: number) {
    const q = await this.encode(query);
    if (!q) return rank(this.all(userId), query).slice(0, limit);
    const rows = this.db.prepare("SELECT * FROM memories WHERE user_id=? ORDER BY id").all(userId) as Indexed[];
    const scores = rows.map(r => r.embedding && r.embedding_model === this.model?.id
      ? cosine(q, r.embedding) : 0);
    return rank(rows.map(toMemory), query, Date.now(), scores).slice(0, limit);
  }

  /**
   * Deletes by id, by tag, or by query. A query deletes only memories that contain
   * every word of it as a whole word, which is deliberately stricter than recall.
   */
  forget(userId: string, target: ForgetTarget): Memory[] {
    return this.db
      .transaction(() => {
        const doomed = this.all(userId).filter((memory) => {
          if ("memory_id" in target) return memory.id === target.memory_id;
          if ("tag" in target) return memory.tags.includes(target.tag);
          const present = new Set(words([memory.text, ...memory.tags].join(" ")));
          const wanted = words(target.query);
          return wanted.length > 0 && wanted.every((word) => present.has(word));
        });
        const remove = this.db.prepare("DELETE FROM memories WHERE id = ?");
        for (const memory of doomed) remove.run(memory.id);
        return doomed;
      })
      .immediate();
  }

  list(userId: string, limit: number, offset: number): { total: number; memories: Memory[] } {
    const { total } = this.db
      .prepare("SELECT COUNT(*) AS total FROM memories WHERE user_id = ?")
      .get(userId) as { total: number };
    const rows = this.db
      .prepare(
        `SELECT * FROM memories WHERE user_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(userId, limit, offset) as Indexed[];
    return { total, memories: rows.map(toMemory) };
  }

  stats(userId: string) {
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS total, MIN(created_at) AS oldest_created_at,
                MAX(created_at) AS newest_created_at, MAX(updated_at) AS last_updated_at
         FROM memories WHERE user_id = ?`,
      )
      .get(userId) as {
      total: number;
      oldest_created_at: string | null;
      newest_created_at: string | null;
      last_updated_at: string | null;
    };
    const by_tag = this.db
      .prepare(
        `SELECT tag.value AS tag, COUNT(*) AS count
         FROM memories, json_each(memories.tags) AS tag
         WHERE user_id = ? GROUP BY tag.value ORDER BY count DESC, tag.value`,
      )
      .all(userId) as Array<{ tag: string; count: number }>;
    return { ...totals, by_tag };
  }

  /** Writes memories to a new JSON file beside the database. No userId means everyone. */
  exportToFile(userId?: string): { file: string; count: number } {
    const memories = this.all(userId);
    const exported_at = new Date().toISOString();
    const folder = this.path === ":memory:" ? process.cwd() : dirname(this.path);
    const file = join(folder, `mempocket-export-${exported_at.replace(/[:.]/g, "-")}.json`);
    const content = { format: "mempocket-export", version: 1, exported_at, count: memories.length, memories };
    writeFileSync(file, JSON.stringify(content, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    return { file, count: memories.length };
  }

  /** Permanently deletes everything about one user. No userId means everyone. */
  deleteAll(userId?: string): number {
    const statement =
      userId === undefined
        ? this.db.prepare("DELETE FROM memories").run()
        : this.db.prepare("DELETE FROM memories WHERE user_id = ?").run(userId);
    return statement.changes;
  }

  close(): void {
    this.db.close();
  }

  private all(userId?: string): Memory[] {
    const rows =
      userId === undefined
        ? this.db.prepare("SELECT * FROM memories ORDER BY id").all()
        : this.db.prepare("SELECT * FROM memories WHERE user_id = ? ORDER BY id").all(userId);
    return (rows as Indexed[]).map(toMemory);
  }
}
