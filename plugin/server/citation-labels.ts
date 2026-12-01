import type { DatabaseSync } from 'node:sqlite';

import { ContextAddressError, parseAddress, parseChapterAddress, type Address } from '../../src/context/address.ts';
import { MAX_MERGE_HOPS } from '../../src/server/sessions-repo.ts';
import { shortIdSource } from '../../src/shared/session-key.ts';
import { opLabel } from '../client/labels.ts';

// Each query looks up primary keys and returns only the metadata needed by a link.
const ids = '(SELECT value FROM json_each(?))';
const work = (table: string, field: string) => `SELECT w.id, w.${field} AS label FROM ${table} w
  JOIN projects p ON p.id=w.project_id WHERE w.id IN ${ids} AND w.deleted_at IS NULL AND p.deleted_at IS NULL`;
const queries = {
  p: `SELECT id, title AS label FROM projects WHERE id IN ${ids} AND deleted_at IS NULL`,
  t: work('todos', 'title'), m: work('milestones', 'title'), b: work('blockers', 'text'), d: work('decisions', 'text'),
  q: `SELECT id, prompt AS label FROM questions WHERE id IN ${ids}`,
  event: `SELECT e.id, e.op, p.title FROM events e LEFT JOIN projects p ON p.id=e.project_id AND p.deleted_at IS NULL WHERE e.id IN ${ids}`,
  digest: `SELECT id, session_key FROM digests WHERE id IN ${ids}`,
  chunk: `SELECT id, session_key, kind FROM chunks WHERE id IN ${ids}`,
};
type Kind = keyof typeof queries;
type Session = { key: string; title: string | null; merged_into: string | null };
type CitedSession = { ref: string; address: Address };

function sessionDirectory(db: DatabaseSync) {
  const rows = db.prepare('SELECT key, title, merged_into FROM sessions').all() as Session[];
  const byKey = new Map(rows.map(s => [s.key, s]));
  const sources = rows.map(s => ({ session: s, id: shortIdSource(s.key) }));
  function current(key: string) {
    let row = byKey.get(key);
    for (let hop = 0; hop < MAX_MERGE_HOPS && row?.merged_into; hop++) row = byKey.get(row.merged_into);
    return row?.merged_into ? undefined : row;
  }
  function byPrefix(prefix: string) {
    // Prefixes can become ambiguous when another session arrives. Aliases which have
    // merged into the same row still identify one session, as in resolveSession.
    let match: Session | undefined;
    for (const { session, id } of sources) {
      if (!id.startsWith(prefix)) continue;
      const resolved = current(session.key);
      if (!resolved || (match && match.key !== resolved.key)) return;
      match = resolved;
    }
    return match;
  }
  return { current, byPrefix };
}

function addSessionLabels(db: DatabaseSync, directory: ReturnType<typeof sessionDirectory>, sessions: CitedSession[], labels: Record<string, string>) {
  const byPrefix = new Map([...new Set(sessions.map(s => s.address.session))].map(id => [id, directory.byPrefix(id)]));
  const turns = [];
  for (const { ref, address } of sessions) {
    const session = byPrefix.get(address.session);
    if (!session?.title) continue;
    if (address.kind === 'session') labels[ref] = session.title;
    else turns.push({ ref, key: session.key, n: address.turn, item: address.kind === 'item' ? address.item : 1,
      label: session.title + ' · Turn ' + address.turn + (address.kind === 'item' ? ' · Item ' + address.item : '') });
  }
  if (!turns.length) return;
  // An ordinal is a position within the turn's visible items. Count through the
  // same view as readTurn, without selecting text, tool input or transcript data.
  const rows = db.prepare(`SELECT r.value ->> 'ref' AS ref, r.value ->> 'label' AS label
    FROM json_each(?) r WHERE r.value ->> 'item' <=
      (SELECT count(*) FROM context_turn_events i WHERE i.session_key=r.value ->> 'key' AND i.n=r.value ->> 'n')`)
    .all(JSON.stringify(turns));
  for (const row of rows) labels[String(row.ref)] = String(row.label);
}

export function citationLabels(db: DatabaseSync, refs: string[]): Record<string, string> {
  const groups = new Map<Kind, { ref: string; id: string }[]>();
  const sessions: CitedSession[] = [];
  const chapters: { ref: string; session: string; chapter: number }[] = [];
  for (const ref of new Set(refs)) {
    const chapter = parseChapterAddress(ref);
    if (chapter) { chapters.push({ ref, ...chapter }); continue; }
    if (ref.startsWith('s:')) {
      try { sessions.push({ ref, address: parseAddress(ref) }); }
      catch (error) { if (!(error instanceof ContextAddressError)) throw error; }
      continue;
    }
    const ledgerId = ref.replace(/^question:(?=q_)/, '');
    const ledger = /^([ptmbdq])_[\w-]+$/.exec(ledgerId);
    const source = /^(event|digest|chunk):([1-9]\d*)(#L[1-9]\d*(?:-L[1-9]\d*)?)?$/.exec(ref);
    if (!ledger && (!source || (source[1] === 'event' && source[3]))) continue;
    const id = ledger ? ledgerId : source![2];
    const kind = (ledger ?? source)![1] as Kind;
    const group = groups.get(kind) ?? [];
    group.push({ ref, id });
    groups.set(kind, group);
  }
  const labels: Record<string, string> = {};
  const directory = sessions.length || chapters.length || groups.has('chunk') || groups.has('digest') ? sessionDirectory(db) : undefined;
  if (directory && sessions.length) addSessionLabels(db, directory, sessions, labels);
  if (directory && chapters.length) {
    const chapterTitle = db.prepare('SELECT title FROM session_chapters WHERE session_key=? AND position=?');
    for (const { ref, session, chapter } of chapters) {
      const cited = directory.byPrefix(session);
      const title = cited && chapterTitle.get(cited.key, chapter)?.title;
      if (cited?.title && typeof title === 'string') labels[ref] = cited.title + ' · ' + title;
    }
  }
  for (const [kind, group] of groups) {
    const rows = db.prepare(queries[kind]).all(JSON.stringify(group.map(r => r.id)));
    const byId = new Map(rows.map(row => [String(row.id), row]));
    for (const { ref, id } of group) {
      const row = byId.get(id);
      if (!row) continue;
      if (kind === 'event') {
        labels[ref] = [opLabel(String(row.op), 'Project change'), row.title].filter(Boolean).join(' · ');
      } else if (kind === 'chunk' || kind === 'digest') {
        const title = directory?.current(String(row.session_key))?.title;
        // A report can be filed under no session; it is still a named thing.
        const name = row.kind === 'report' ? 'Report ' : kind === 'chunk' ? 'Excerpt ' : 'Digest ';
        if (title || row.kind === 'report') labels[ref] = [title, name + id, ref.split('#')[1]].filter(Boolean).join(' · ');
      } else if (typeof row.label === 'string' && row.label.trim()) labels[ref] = row.label;
    }
  }
  return labels;
}
