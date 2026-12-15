---
name: session-weaver-project-dashboard
description: End-to-end 3-step methodology for building custom domain Project Dashboards and automated incremental review pipelines on top of Session Weaver's domain-agnostic Layer 1 Context Engine. Use when defining a project's Domain IR (Project Artifacts Spec), wiring an incremental `last_cursor` + SSE updater fusing deterministic hard data (e.g. SQLite/benchmark JSON) with semantic context, enforcing `human_locked` overwrite protection and `.contextignore` boundaries, or building a custom Dashboard UI with `ctx://` deep-links back to Paseo.
---

# Session Weaver Project Dashboard — 3-Step Architecture Methodology

Session Weaver separates **generic raw context abstraction** from **project-specific views** into three strict warehouse layers (`ODS → DWD/DWS → ADS`):

```text
Layer 1 (Session Weaver Plugin — 100% Domain-Agnostic)
  Raw Context (Sessions + Git + Files) → L0/L1/L2 + ctx:// + .contextignore + SSE /api/v2/context/*
        │
        ▼  Step 2: Incremental Cursor + SSE Pipeline (read-only mcp token)
Layer 2 (Project Artifacts — Project-Owned Domain IR in repo)
  Validated JSON/YAML artifacts fusing deterministic hard data + semantic context + human_locked
        │
        ▼  Step 3: Stable Contract Read + Human Write-Back
Layer 3 (Custom Project Dashboard App — Project-Owned Web UI)
  Domain-tailored charts/tables + one-click ctx:// jump to Paseo + human lock decisions
```

**Golden Rule:** Never hardcode project-specific business tables, experiment schemas, or benchmark parsers into Session Weaver's plugin kernel. Keep all domain modeling inside the project repository (Layers 2 & 3).

---

## Step 1 — Define the Project Artifacts Spec ("Project Constitution" / Domain IR)

Before writing any UI or sync script, define the project's canonical **Project Artifacts** contract inside the project repository (e.g., `.project-artifacts/`):

```text
.project-artifacts/
  spec.md                 # Human-readable constitution: entities, metrics, fusion & review rules
  schema/
    state.schema.json     # Strict JSON Schema / Zod definitions for every artifact
    decisions.schema.json
    metrics.schema.json
  state.json              # Current milestones, workstreams, hypotheses, blockers, attention
  decisions.json          # Decisions with ctx:// evidence, verification status, and human_locked
  metrics.json            # Deterministic hard-data rollups extracted by scripts (NEVER LLM-invented)
  reviews/                # Periodic synthesis/retrospective snapshots (e.g. 2026-W50.json)
  cursor.json             # Monotonic Session Weaver cursor (`{ "last_cursor": "c:142", ... }`)
```

### 1.1 Hard-Data vs. Semantic-Context Fusion Rules
Explicitly assign **ownership of every field** between deterministic extractors and semantic summarization:

| Field Category | Source | Owner | Rule |
|---|---|---|---|
| **Hard quantitative data** (experiment runs, SQLite tables, eval scores, latencies, costs, artifact counts) | Local `metadata_only` files (`.sqlite`, `.parquet`, large `.json`/`.csv`) | **Deterministic project script** (`sqlite3`, Python, Node) | **NEVER** pass raw DB/large JSON dumps to an LLM. Compute exact values in code and attach the file's `ctx://file/<repo>/<path>@<sha256_12>` URI. |
| **Semantic narrative & reasoning** (why an experiment was tried, architecture choices, root causes, next steps, blockers) | Session Weaver `ctx_overview` → `ctx_map` → `ctx_slice` (sessions, chapters, git commits, docs) | **Incremental semantic updater** | Pull progressively with byte caps; cite exact `ctx://session/...#turn/N` and `ctx://git/...` URIs. |
| **Fused domain entities** (e.g., an Experiment Run linked to its motivating hypothesis & discussion turn) | Join key (commit SHA, run ID, file path, timestamp) | **Pipeline fusion step** | Deterministic numbers win on metrics; semantic stream attaches rationale + `ctx://` provenance. |

### 1.2 Decision Verification & Review Loop
Every decision or milestone claim must carry verifiable provenance and lifecycle state:

```json
{
  "id": "dec-004",
  "title": "Switch search backend to dedicated trigram index",
  "rationale": "Legacy 8-slot rowid index is full; dedicated table isolates domain queries.",
  "status": "verified",
  "evidence": [
    "ctx://session/ab12cd34#turn/12",
    "ctx://git/my-repo@a1b2c3d4:src/server/db.ts#L785-L840"
  ],
  "verified_by": "human",
  "human_locked": true,
  "locked_fields": ["title", "status", "rationale"],
  "locked_at": "2026-12-14T18:00:00Z",
  "stale_evidence": []
}
```

- During each review pass, call `ctx_resolve(uri)` on pinned `@<hash>` citations. If `stale: true`, record the URI in `stale_evidence` so the Dashboard highlights decisions needing re-verification.

### 1.3 Schema Validation & `human_locked` Anti-Overwrite Lock
Automated pipelines **must** uphold two invariants before touching any artifact file:
1. **Strict Schema Validation**: Validate the full candidate JSON against `schema/*.schema.json` (or Zod). If validation fails, abort and leave the previous artifact & `cursor.json` untouched.
2. **Respect `human_locked`**:
   - If a record has `"human_locked": true` (and `locked_fields` is omitted or covers a field), the automated pipeline **must never overwrite** the human-authored values.
   - Instead, append any new evidence URIs or place conflicting automated updates into a non-destructive `suggested_update` field for human review in the Dashboard.
3. **Atomic Write**: Write to `<file>.tmp.<pid>`, flush, and atomically `rename()` over `<file>`. Update `cursor.json` **only after** all artifact files succeed.

### 1.4 Physical `.contextignore` Boundary
Before starting the pipeline, create a repo-root `.contextignore` listing every directory/pattern that must never leak into L0/L1/L2 context or LLM prompts:

```gitignore
# Evaluation / benchmark isolation
tests/
verifier/
held-out/
benchmarks/private/

# Generated artifacts (avoid feedback loop if desired)
.project-artifacts/cursor.json
```

Session Weaver enforces `.contextignore` physically at Layer 0 across file scanning, Git commit indexing, session resource extraction, and `ctx_slice` / `ctx_resolve` (`403 ignored_by_contextignore`).

---

## Step 2 — Connect Downward to Session Weaver (Incremental Update & Review Pipeline)

Replace manual "agent remembers to report progress" workflows with an event-driven incremental pipeline backed by `last_cursor` + SSE:

### 2.1 Event Reaction Matrix

| SSE Event (`GET /api/v2/context/events`) | Pipeline Action |
|---|---|
| `context.file.changed` (`index_mode: "metadata_only"`) | Run deterministic local extractor (e.g. query SQLite / parse benchmark CSV) using `rel_path` + `sha256`; update `metrics.json` with `ctx://file/...` provenance. **Zero LLM calls.** |
| `context.turn.completed` / `context.chapter.updated` | Fetch incremental L2 delta via `GET /api/v2/context/overview?since_cursor=<last>&repo=<repo>`, selectively drill changed sessions with `/map` and bounded `/slice`, update `state.json` & `decisions.json`. |
| `context.repo.committed` | Fetch `/map?ref=ctx://git/<repo>@<sha>&depth=2` (+ bounded diff `/slice` on abstracted code if needed), link commits to milestones/experiments. |
| `context.agent.attention` | Update live `attention[]` banner in `state.json` (`pending` vs `resolved`) so the Dashboard surfaces blocked agents immediately. |

### 2.2 Reference Pipeline Loop (TypeScript / Node)

```ts
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

const SW_URL = process.env.SW_URL!;           // e.g. https://127.0.0.1:4173
const SW_TOKEN = process.env.SW_MCP_TOKEN!;   // least-privilege read-only MCP token
const REPO_ID = process.env.SW_REPO_ID!;      // e.g. my-repo

const headers = { Authorization: `Bearer ${SW_TOKEN}` };

function atomicWriteJson(path: string, data: unknown) {
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
}

async function syncOnce(lastCursor: string): Promise<string> {
  // 1. L2 incremental overview
  const ovRes = await fetch(
    `${SW_URL}/api/v2/context/overview?repo=${encodeURIComponent(REPO_ID)}&since_cursor=${encodeURIComponent(lastCursor)}`,
    { headers },
  );
  if (!ovRes.ok) throw new Error(`overview failed: ${ovRes.status}`);
  const overview = await ovRes.json();

  // 2. Deterministic hard-data refresh when metadata_only files changed
  const hardChanges = overview.changed_files.filter((f: any) => f.index_mode === 'metadata_only');
  if (hardChanges.length > 0) {
    // Invoke deterministic project extractor (e.g. sqlite3 / Python script) -> metrics.json
  }

  // 3. Selective L1/L0 semantic drill-down for changed sessions/repos
  //    Merge into state.json & decisions.json while preserving any `human_locked: true` entries,
  //    validate against JSON Schema, and atomically commit artifacts BEFORE advancing cursor.
  atomicWriteJson('.project-artifacts/cursor.json', {
    last_cursor: overview.next_cursor,
    updated_at: new Date().toISOString(),
  });
  return overview.next_cursor;
}

// Subscribe to SSE with Last-Event-ID automatic catch-up and debounce bursts before running syncOnce()
async function watchLoop() {
  let cursor = JSON.parse(readFileSync('.project-artifacts/cursor.json', 'utf8')).last_cursor ?? 'c:0';
  cursor = await syncOnce(cursor);
  const res = await fetch(
    `${SW_URL}/api/v2/context/events?scope_repo=${encodeURIComponent(REPO_ID)}&since_cursor=${encodeURIComponent(cursor)}`,
    { headers: { ...headers, 'Last-Event-ID': cursor } },
  );
  // Parse SSE frames (`id:`, `event:`, `data:`), debounce 1–2s, and call `cursor = await syncOnce(cursor)`.
}
```

**Crash-Recovery Invariant:** Because `cursor.json` is written *after* validated artifacts are atomically committed, any mid-run failure simply replays from the prior `last_cursor` idempotently on restart.

---

## Step 3 — Build Upward Custom Domain Dashboard App

Build the Dashboard as a clean, project-owned web app (Vite/React, Next.js, SvelteKit, Streamlit, etc.) that reads **only** from `.project-artifacts/`:

### 3.1 Pure Artifact Consumption
- The frontend never queries Session Weaver's internal database or legacy `pm_*` tables.
- Render whatever domain-specific visualizations best fit the project: Pareto frontiers, training/eval curves, experiment lineage trees, failure matrices, cost/latency tables, architecture decision records, and live attention badges.
- Display a staleness pill when `stale_evidence.length > 0` and a lock icon on `human_locked: true` entries.

### 3.2 One-Click `ctx://` Deep-Link Back to Paseo
Every card, chart point, and decision row should render clickable `ctx://` provenance chips that jump straight into the exact Paseo Agent turn or native file view:

```ts
export async function jumpToProvenance(uri: string, swUrl: string, token: string) {
  const res = await fetch(`${swUrl}/api/v2/context/jump`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ uri }),
  });
  if (res.status === 403) {
    throw new Error('Blocked by .contextignore');
  }
  const data = await res.json();
  // When Paseo UI is connected, `data.dispatched === true` focuses the exact turn/file automatically.
  // When headless (`dispatched === false`), render `data.resolved.target` (e.g. `file_url` or agent/turn metadata).
  return data;
}
```

### 3.3 Human Decision Write-Back with `human_locked`
When a human edits a decision, approves a milestone, overrides a priority, or annotates an experiment in the Dashboard:
1. Validate the updated artifact against the same Schema used by the pipeline.
2. Stamp `"human_locked": true`, `"locked_by": "human"`, and `"locked_at": "<ISO8601>"` on the modified record/fields.
3. Atomically write the artifact back to `.project-artifacts/`.
4. Clear any obsolete `suggested_update` once the human confirms their choice.

---

## Pre-Ship Checklist & Anti-Patterns

- [ ] **Zero core pollution**: All domain schemas, extractors, and Dashboard code live in the project repo — zero project tables added to Session Weaver.
- [ ] **Hard data stays deterministic**: Large SQLite/Parquet/JSON/CSV files are queried by deterministic scripts; LLMs only synthesize unstructured semantic context.
- [ ] **`.contextignore` verified**: `tests/`, `verifier/`, `held-out/`, and secrets return `403 ignored_by_contextignore` on `/api/v2/context/slice`.
- [ ] **Monotonic cursor persistence**: `last_cursor` updates atomically *after* Schema validation succeeds.
- [ ] **Human locks respected**: Re-running the pipeline never overwrites `human_locked: true` records.
- [ ] **Every insight traceable**: Clicking any Dashboard citation invokes `POST /api/v2/context/jump` with a canonical `ctx://` URI.
- [ ] **Least-privilege auth**: Pipeline & Dashboard backend use a read-only `mcp` Bearer token (never an admin or collector token).
