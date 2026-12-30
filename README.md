# MemPocket: memory for AI agents, privacy first

**MemPocket** is an open-source [MCP](https://modelcontextprotocol.io) server that gives AI agents persistent memory across sessions and apps, stored in a SQLite file on your own computer.

Your agent forgets everything between conversations. MemPocket fixes that: agents store and recall memories through a few simple tools, and you stay in control. See everything, export everything, delete everything, at any time.

- **Local first.** One SQLite file. No account, API key, telemetry or network calls.
- **Data rights built in.** Export (GDPR Art. 15 and 20) and full erasure (Art. 17) are tools, not support tickets.
- **Works with MCP clients** that support local (stdio) servers, such as Claude Desktop and Cursor.

## Install

Requires [Node.js](https://nodejs.org) 22.12 or later.

```bash
npx mempocket
```

This starts the server, which then waits silently for an MCP client on stdin. It is a quick way to check that it runs (press Ctrl+C to stop). In normal use your client starts it for you, as configured below.

### Claude Desktop

Open **Settings → Developer → Edit Config** and add:

```json
{
  "mcpServers": {
    "mempocket": {
      "command": "npx",
      "args": ["-y", "mempocket"]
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
      "args": ["-y", "mempocket"],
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
| `recall` | Search by keyword, ranked by relevance and recency | `query`, `limit?` (1 to 50, default 10), `user_id?` |
| `forget` | Delete by id, query or tag | exactly one of `memory_id`, `query`, `tag`; `user_id?` |
| `list_memories` | See everything stored, newest first | `limit?` (1 to 200, default 50), `offset?`, `user_id?` |
| `memory_stats` | Total, count per tag, oldest, newest and last updated dates | `user_id?` |
| `export_memories` | Write memories to a JSON file beside the database | exactly one of `user_id`, `all_users: true` |
| `delete_all_memories` | Permanently erase everything | `confirm: true` and exactly one of `user_id`, `all_users: true` |

`user_id` separates the memories of different people. It defaults to `"default"`, so you can ignore it if you are the only user. It is a label, not access control: anyone who can use the server can read every user's memories.

### How search works

`recall` matches words, not meaning: searching for "food" will not find "pizza". It ignores case and accents and accepts partial words of three letters or more. The score is 80% relevance (how many of your words match, with rare words counting more) and 20% recency (halving every 30 days since the last update). `importance` breaks ties.

`forget` by query is stricter on purpose. It deletes only memories containing **every** word of the query as a whole word, and returns what it deleted.

## Privacy

- MemPocket itself makes no network requests. However, whatever a tool returns goes to your MCP client, which normally sends it to its AI provider. That provider's privacy terms apply.
- `export_memories` returns only the file path to the chat, not the contents.
- Deleted memories are overwritten in the database file (SQLite `secure_delete`). Backups, filesystem snapshots, exported files and chat histories are outside MemPocket's control, so delete those separately.
- The database is **not encrypted**. New files are created readable only by your user account on macOS and Linux. Use disk encryption for sensitive data, and do not store passwords or keys.
- MemPocket gives you tools that help with GDPR requests. Using it does not by itself make an application compliant.

## Development

```bash
npm install
npm run build
npm test
```

`npm run dev` runs the server from source. Logs go to stderr, because stdout is reserved for the MCP protocol.

## Roadmap

- [x] v0.1: core memory tools, local SQLite storage, JSON export and full erasure
- [x] Offline semantic search with local embeddings: shipped in the [v1.1.0-rc.1 source build](https://github.com/lgr-hs/mempocket/pull/1), not yet on npm.
- [ ] EU-hosted version with a dashboard for export and deletion
- [ ] Memory verification: "is what my agent remembers still true?"

## License

[MIT](LICENSE)
