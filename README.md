# MemPocket: memory for AI agents, privacy first

**MemPocket** is an open-source [MCP](https://modelcontextprotocol.io) server that gives AI agents persistent memory across sessions and apps, stored in a SQLite file on your own computer.

Your agent forgets everything between conversations. MemPocket fixes that: agents store and recall memories through a few simple tools, and you stay in control. See everything, export everything, delete everything, at any time.

- **Local first.** One SQLite file. No account, API key, telemetry or network calls.
- **Data rights built in.** Export (GDPR Art. 15 and 20) and full erasure (Art. 17) are tools, not support tickets.
- **Works with MCP clients** that support local (stdio) servers, such as Claude Desktop and Cursor.

## Install

Requires [Node.js](https://nodejs.org) 22.12 or later. The examples below use [MemPocket 1.1.0 on npm](https://www.npmjs.com/package/mempocket/v/1.1.0). See the [GitHub release](https://github.com/lgr-hs/mempocket/releases/tag/v1.1.0) for release notes or the [official MCP Registry listing](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.lgr-hs%2Fmempocket/versions/1.1.0) for client metadata.

```bash
npx -y mempocket@1.1.0
```

This starts the server, which then waits silently for an MCP client on stdin. It is a quick way to check that it runs (press Ctrl+C to stop). In normal use your client starts it for you, as configured below.

### Enable semantic search

**Requires MemPocket 1.1.1 or later.** If `npm view mempocket version` still shows 1.1.0, use the [manual setup for 1.1.0](https://github.com/lgr-hs/mempocket/blob/cc6889c9329e55c2d322b5e8c9f295d4c64166c8c69faa90c5b46b886ac4f3cc/README.md#optional-free-local-semantic-search-110) instead.

Stop your MCP clients and back up your database. If you use a custom `MEMPOCKET_DB`, set it in your terminal too. Run this once:

```bash
npx mempocket --setup-semantic
```

Setup downloads the local model, checks that “food” finds “I like pizza”, and indexes existing memories. Restart your MCP client with MemPocket 1.1.1 or later. Keep the setup flag out of your client configuration.

### Claude Desktop

Open **Settings → Developer → Edit Config** and add:

```json
{
  "mcpServers": {
    "mempocket": {
      "command": "npx",
      "args": ["-y", "mempocket@1.1.0"]
    }
  }
}
```

The file is `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows and `~/.config/Claude/claude_desktop_config.json` on Linux. Quit Claude Desktop completely and reopen it.

### Cursor

Add the same JSON to `~/.cursor/mcp.json` to use MemPocket in every project, or to `.cursor/mcp.json` in one project.

Claude Desktop and Cursor share the same memories by default, because both use the same database file.

### Database location

Memories are stored in `~/.mempocket/mempocket.db`. Set `MEMPOCKET_DB` to use another file. The folder, table and indexes are created automatically.

```json
{
  "mcpServers": {
    "mempocket": {
      "command": "npx",
      "args": ["-y", "mempocket@1.1.0"],
      "env": { "MEMPOCKET_DB": "~/Documents/my-memories.db" }
    }
  }
}
```

## Usage

Talk to your agent normally. For example:

> **You:** Remember that I'm allergic to peanuts and I prefer short answers.
>
> **You, a week later in another app:** Suggest a snack. Check what you remember about me first.
>
> **You:** What do you have stored about me? Forget everything tagged "work".

Agents decide for themselves when to use tools. For consistent results, add something like this to your client's custom instructions:

> At the start of a conversation, use mempocket `recall` to look up relevant context. When I share a lasting preference, fact or decision, save it with `remember`.

### What the agent sends and receives

`remember`

```json
{
  "text": "Allergic to peanuts",
  "tags": ["health", "food"],
  "metadata": { "source": "chat" },
  "importance": 5
}
```

```json
{
  "created": true,
  "memory": {
    "id": 1,
    "user_id": "default",
    "text": "Allergic to peanuts",
    "tags": ["health", "food"],
    "metadata": { "source": "chat" },
    "importance": 5,
    "created_at": "2026-01-15T09:30:00.000Z",
    "updated_at": "2026-01-15T09:30:00.000Z"
  }
}
```

`recall` with `{ "query": "peanuts snack", "limit": 5 }` returns the matching memories, each with a `score`.

`forget` with `{ "tag": "work" }`:

```json
{
  "deleted_count": 1,
  "deleted": [{ "id": 7, "text": "Sprint planning is on Mondays" }]
}
```

## Tools

| Tool | What it does | Inputs |
|---|---|---|
| `remember` | Store a memory. The same text again updates the existing one. | `text`, `tags?`, `metadata?`, `importance?` (1 to 5, default 3), `user_id?` |
| `recall` | Keyword search with optional local semantic ranking | `query`, `limit?` (1 to 50, default 10), `user_id?` |
| `forget` | Delete by id, query or tag | exactly one of `memory_id`, `query`, `tag`; `user_id?` |
| `list_memories` | See everything stored, newest first | `limit?` (1 to 200, default 50), `offset?`, `user_id?` |
| `memory_stats` | Total, count per tag, oldest, newest and last updated dates | `user_id?` |
| `export_memories` | Write memories to a JSON file beside the database | exactly one of `user_id`, `all_users: true` |
| `delete_all_memories` | Permanently erase everything | `confirm: true` and exactly one of `user_id`, `all_users: true` |

`user_id` separates the memories of different people. It defaults to `"default"`, so you can ignore it if you are the only user. It is a label, not access control: anyone who can use the server can read every user's memories.

### How search works

By default, recall uses 80% keyword relevance and 20% recency (30-day half-life). With MiniLM enabled, "food" can find "I like pizza". Cosine similarities of at least 0.30 add up to 75% of the remaining relevance gap. This initial threshold is not a confidence estimate. Missing vectors or inference errors fall back to keywords. Importance breaks ties.

### Optional free local semantic search (1.1.0)

Back up your database with clients stopped before upgrading. The following Bash commands install the model separately from the MCP package. Installation requires internet; inference does not.

```bash
export MEMPOCKET_MODEL_DIR="$HOME/.mempocket/minilm"
npm install --prefix "$MEMPOCKET_MODEL_DIR" --ignore-scripts --no-audit --no-fund @huggingface/tokenizers@0.3.0 onnxruntime-node@1.22.0 @xcidos/genesis-memory-model@0.1.0-alpha.1
# Set MEMPOCKET_DB here if your client uses a custom database.
npx -y mempocket@1.1.0 --backfill
```

In your MCP client use command `npx`, args `["-y", "mempocket@1.1.0"]`, and env with the absolute MEMPOCKET_MODEL_DIR and your usual MEMPOCKET_DB. Use a trusted directory you control: Node loads executable dependencies from it. Restart the client. Remove MEMPOCKET_MODEL_DIR to disable inference. Existing vectors remain in the database until their memories are deleted. Run backfill again after saving with search disabled. It processes all profiles in that file, skips current vectors and preserves timestamps.

MiniLM embeds the beginning of each text (up to 256 tokens including special tokens), not tags. Keyword search still covers the full text and tags. Ranking scans the selected profile, so benchmark large stores before deployment. Vectors are sensitive derived data; they stay out of tool responses and JSON exports.

`forget` by query is stricter on purpose. It deletes only memories containing **every** word of the query as a whole word, and returns what it deleted.

## Privacy

- MemPocket itself makes no network requests. However, whatever a tool returns goes to your MCP client, which normally sends it to its AI provider. That provider's privacy terms apply.
- `export_memories` returns only the file path to the chat, not the contents.
- Deleted memories are overwritten in the database file (SQLite `secure_delete`). Backups, filesystem snapshots, exported files and chat histories are outside MemPocket's control, so delete those separately.
- The database is **not encrypted**. New files are created readable only by your user account on macOS and Linux. Use disk encryption for sensitive data, and do not store passwords or keys.
- MemPocket gives you tools that help with GDPR requests. Using it does not by itself make an application compliant.

## Development

To build the published 1.1.0 release from source, use the `v1.1.0` tag.

```bash
npm install
npm run build
npm test
```

`npm run dev` runs the server from source. Logs go to stderr, because stdout is reserved for the MCP protocol.

## Roadmap

- [x] v0.1: core memory tools, local SQLite storage, JSON export and full erasure
- [x] v1.1.0: offline semantic search with local embeddings and keyword fallback
- [ ] EU-hosted version with a dashboard for export and deletion
- [ ] Memory verification: "is what my agent remembers still true?"

## License

[MIT](LICENSE)
