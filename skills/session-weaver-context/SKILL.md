---
name: session-weaver-context
description: Use Session Weaver's Layer 1 progressive context APIs (`ctx_*` MCP tools and `/api/v2/context/*` REST/SSE endpoints) to retrieve prior Agent turns/chapters, Git history/diffs, and project files via low-cost L2→L1→L0 disclosure with mandatory immutable `ctx://` provenance citations and strict `.contextignore` / `metadata_only` boundaries. Trigger whenever you need context from earlier sessions, other machines, repo history, or project artifacts, or need to cite/jump to exact source evidence.
---

# Session Weaver Context — Progressive Disclosure & Provenance Protocol

Session Weaver's Layer 1 Context Engine passively indexes **three domain-agnostic raw sources** across connected hosts:
1. **Agent history** — live & historical Paseo sessions, turns, chapters, key moments, and denoised resources
2. **Repo & Git history** — branches, commits, commit files, bounded diffs, and optional L1 commit summaries
3. **Project files & artifacts** — text/code files (`abstracted`) and structured/binary hard data (`metadata_only`)

Never dump entire transcripts or full files into your context window. Always follow **L2 → L1 → L0 progressive disclosure**, respect the **`metadata_only` smart abstraction boundary**, honor **`.contextignore`**, and attach **immutable `ctx://` URIs** to every factual claim.

---

## 1. Progressive Disclosure Workflow (`L2 → L1 → L0`)

### Step 1 — Start at L2 (`ctx_overview`)
Get a compact situational overview across sessions, repos, changed files, and pending attention:

```json
// MCP tool: ctx_overview
{
  "scope": { "repo": "my-repo" },
  "since_cursor": "c:120",
  "limit": 30
}
```

- Omit `since_cursor` on a cold start; persist the returned `next_cursor` (e.g. `"c:145"`) for subsequent incremental checks.
- Scan `sessions[]`, `repos[]`, `changed_files[]`, and `attention[]` to choose **only** the 1–3 references worth drilling into.

### Step 2 — Drill down to L1 (`ctx_map` or `ctx_search`)
Load the structural map of a specific session, repository, or directory:

```json
// Session L1 map (header + chapters + causal topology + key moments + resources)
{ "ref": "ctx://session/ab12cd34" }

// Git L1 map (commits + summary_l1 + redacted_files_count; depth=2 includes file list)
{ "ref": "ctx://git/my-repo", "depth": 2, "limit": 20 }

// File/directory L1 map (subdirectories + abstracted vs metadata_only counts)
{ "ref": "ctx://file/my-repo/src", "depth": 1 }
```

When you know keywords rather than locations, run a bounded cross-source search first:

```json
// MCP tool: ctx_search
{
  "query": "checkpoint migration",
  "scope": { "repo": "my-repo" },
  "kinds": ["chapter", "git", "file"],
  "since_cursor": "c:100",
  "limit": 15
}
```

### Step 3 — Fetch Bounded L0 Evidence (`ctx_slice`)
Read raw text, diffs, or exact turns **only** after L1 tells you where to look. `ctx_slice` enforces hard byte budgets (`default: 4096`, `max: 16384`):

```json
// Exact session turn or single item
{ "uri": "ctx://session/ab12cd34#turn/14", "max_bytes": 4096 }
{ "uri": "ctx://session/ab12cd34#turn/14.3", "offset": 0, "max_bytes": 4096 }

// Exact file line range pinned to a content hash
{ "uri": "ctx://file/my-repo/src/engine.ts@a1b2c3d4e5f6#L40-L85" }

// Git commit diff or historical file snapshot
{ "uri": "ctx://git/my-repo@deadbeef", "include_diff": true, "max_bytes": 8192 }
{ "uri": "ctx://git/my-repo@deadbeef:src/engine.ts#L1-L50", "include_diff": false }
```

If `truncated: true`, request the next page only if truly needed using `offset: next_offset`.

---

## 2. Smart Abstraction Boundary (`metadata_only` Hard Data)

Session Weaver **never** feeds large structured or binary artifacts to an LLM:
- Always `metadata_only`: `.sqlite`, `.sqlite3`, `.db`, `.parquet`, `.arrow`, `.npy`, `.pt`, `.safetensors`, lockfiles, images, PDFs, archives, binaries.
- Size-gated `metadata_only`: `.json`, `.jsonl`, `.ndjson`, `.csv`, `.tsv`, `.xml`, `.yaml` larger than **64 KB** (or plain text > **256 KB**).

**How to handle `metadata_only` files:**
1. Watch for `index_mode: "metadata_only"` in `ctx_overview`, `ctx_map`, or `context.file.changed` events.
2. Do **not** ask an LLM to guess or summarize raw contents from partial byte dumps.
3. Call `ctx_resolve(uri)` or `ctx_slice(uri)` to obtain `local_path`, `current_hash`, and `size_bytes`, then query the file **deterministically** (e.g., `sqlite3 -readonly`, Python `sqlite3`/`pandas`/`duckdb`, or `jq`).
4. Still cite the file's immutable `ctx://file/<repo>/<path>@<sha256_12>` URI alongside the exact metrics you computed.

---

## 3. Mandatory Provenance Citations (`ctx://`) & Navigation

Every decision, root cause, metric source, or historical fact you report **must** include its canonical `ctx://` URI:

| Source | Canonical URI | Granularity |
|---|---|---|
| Agent session | `ctx://session/<short>` | L2 session |
| Session chapter | `ctx://session/<short>#chapter/<pos>` | L1 chapter |
| Session turn / item | `ctx://session/<short>#turn/<n>` · `#turn/<n>.<item>` | L0 raw turn/message |
| Git repo / commit | `ctx://git/<repo>` · `ctx://git/<repo>@<sha>` | L2 repo / L1 commit |
| Git file / range | `ctx://git/<repo>@<sha>:<rel_path>#L<a>-L<b>` | L0 diff or snapshot |
| Project file / range | `ctx://file/<repo>/<rel_path>@<sha256_12>#L<a>-L<b>` | L0 immutable file revision |

*(Legacy `s:<short>#<n>` and `s:<short>#c<pos>` addresses are accepted as input aliases and normalize to `ctx://session/...`.)*

### Resolving, Checking Staleness, and Jumping to Paseo
- **`ctx_resolve(uri)`** (read-only): Returns `{ exists, stale, ignored, target }`. When citing a hash-pinned file URI (`@<sha256_12>`), check `stale: true` before relying on cached conclusions.
- **`ctx_jump(uri)`**: Navigates a connected Paseo UI directly to the exact Agent turn/Session Map or opens the local file target; degrades cleanly to returning `resolved` when run headless.

---

## 4. Physical `.contextignore` Zero-Leakage Discipline

Repositories may define a root `.contextignore` (gitignore syntax) to physically isolate evaluation suites, verifiers, held-out datasets, or private directories (e.g., `tests/`, `verifier/`, `held-out/`). Built-in non-negatable security rules always block `.git/`, `.env`, `.env.*` (except `.env.example`/`.sample`/`.template`), and private keys.

- If any `ctx_*` call returns `error: "ignored_by_contextignore"` (HTTP `403`), **stop immediately and treat that path as strictly out-of-bounds**.
- **Never** circumvent `.contextignore` using shell commands (`cat`, `rg`, `git show`, `python`) to read ignored paths.
- Report `redacted_files_count` from git commits honestly without speculating about redacted contents.

---

## 5. REST & SSE Quick Reference (for Scripts & Pipelines)

All Layer 1 endpoints accept either an **`mcp` Bearer Token** (recommended, read-only least privilege) or an **`admin` Bearer Token**:

```bash
AUTH="Authorization: Bearer $SW_MCP_TOKEN"

# L2 incremental overview
curl -sS -H "$AUTH" "$SW_URL/api/v2/context/overview?repo=my-repo&since_cursor=c:42"

# L1 map & L0 slice
curl -sS -H "$AUTH" "$SW_URL/api/v2/context/map?ref=ctx://git/my-repo&depth=2"
curl -sS -H "$AUTH" "$SW_URL/api/v2/context/slice?uri=ctx://file/my-repo/src/app.ts%23L1-L40&max_bytes=4096"

# Cross-source search & resolve/jump
curl -sS -H "$AUTH" "$SW_URL/api/v2/context/search?query=migration&kinds=chapter,git,file"
curl -sS -H "$AUTH" "$SW_URL/api/v2/context/resolve?uri=ctx://session/ab12cd34%23turn/5"
curl -sS -X POST -H "$AUTH" -H "Content-Type: application/json" \
  -d '{"uri":"ctx://session/ab12cd34#turn/5"}' "$SW_URL/api/v2/context/jump"

# Real-time SSE event stream (supports ?since_cursor and Last-Event-ID reconnect)
curl -N -H "$AUTH" -H "Last-Event-ID: c:42" \
  "$SW_URL/api/v2/context/events?scope_repo=my-repo"
```

SSE event types: `context.turn.completed`, `context.chapter.updated`, `context.repo.committed`, `context.file.changed`, `context.agent.attention`.
