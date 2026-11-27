import { stageLabels } from './labels.ts';
import type { BoardDetail } from '../shared/board.ts';

export const timelineSeries = ['Milestones', 'Tasks', 'Sessions', 'Stages'] as const;
export type TimelineSeries = typeof timelineSeries[number];
type MarkerType = 'Added' | 'Status changed' | 'Verified' | 'Window start' | 'Window end' | 'Linked' | 'Recorded';
export type TimelineMarker = { time: number; label: MarkerType; address?: string };
export type TimelineRow = {
  key: string; title: string; status: string; address?: string; markers: TimelineMarker[]; span: boolean;
};

function marker(label: MarkerType, value: string | null | undefined, address?: string): TimelineMarker[] {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? [{ label, time, address }] : [];
}

function snapshotField(snapshot: unknown, entity: string, field: string): unknown {
  if (!snapshot || typeof snapshot !== 'object' || !Object.hasOwn(snapshot, entity)) return;
  const patch = (snapshot as Record<string, unknown>)[entity];
  return patch && typeof patch === 'object' && Object.hasOwn(patch, field) ? (patch as Record<string, unknown>)[field] : undefined;
}

/** Only a recorded session with both endpoints has a duration. Ledger markers are individual observations. */
export function projectTimeline(project: Pick<BoardDetail, 'id' | 'created_at' | 'milestones' | 'todos' | 'contributions' | 'events'>, series: TimelineSeries): TimelineRow[] {
  let rows: TimelineRow[];
  if (series === 'Stages') {
    rows = project.events.filter(e => e.op === 'create_project' || e.op === 'transition_stage').map(event => {
      const stage = snapshotField(event.after, 'projects:' + project.id, 'stage');
      const name = typeof stage === 'string' && Object.hasOwn(stageLabels, stage) ? stageLabels[stage as keyof typeof stageLabels] : undefined;
      const title = event.op === 'create_project' ? 'Project created' : name ? 'Moved to ' + name : 'Stage changed';
      return { key: 'event:' + event.id, title: event.reverted_by ? title + ' · Reverted' : title, status: '',
        address: 'event:' + event.id, markers: marker('Recorded', event.occurred_at), span: false };
    });
    if (!project.events.some(e => e.op === 'create_project')) rows.push({ key: project.id,
      title: 'Project created', status: '', markers: marker('Recorded', project.created_at), span: false });
  } else if (series === 'Sessions') {
    rows = project.contributions.map(c => {
      const start = marker('Window start', c.ts_start), end = marker('Window end', c.ts_end);
      // Discard inverted ranges from old imports; their link creation time is still usable.
      const ordered = !start.length || !end.length || start[0].time <= end[0].time;
      const interval = ordered ? [...start, ...end] : [];
      return { key: c.id, title: c.session?.title || c.session_key, status: '', address: c.session ? 's:' + c.session.short_id : undefined,
        markers: start.length && end.length && start[0].time === end[0].time ? marker('Recorded', c.ts_start)
          : interval.length ? interval : marker('Linked', c.created_at), span: interval.length === 2 && interval[0].time < interval[1].time };
    });
  } else {
    const table = series === 'Milestones' ? 'milestones' : 'todos';
    const lastChanges = new Map<string, { status: unknown; event: BoardDetail['events'][number] }>();
    for (const event of project.events) {
      const entity = event.entity;
      if (!entity?.startsWith(table + ':') || event.reverted_by !== null) continue;
      const status = snapshotField(event.after, entity, 'status');
      // Insertions set an initial status. Only subsequent status transitions earn a separate marker.
      if (!status || !snapshotField(event.before, entity, 'status')) continue;
      const previous = lastChanges.get(entity);
      if (!previous || event.id > previous.event.id) lastChanges.set(entity, { status, event });
    }
    rows = project[table].map(item => {
      const change = lastChanges.get(table + ':' + item.id);
      const markers = [...marker('Added', item.created_at), ...marker('Verified', item.checked_at, item.checked_ref ?? undefined)];
      if (change?.status === item.status) markers.push(...marker('Status changed', change.event.occurred_at, 'event:' + change.event.id));
      return { key: item.id, title: item.title, status: item.status, address: item.id, markers, span: false };
    });
  }
  for (const row of rows) row.markers.sort((a, b) => a.time - b.time);
  return rows.filter(r => r.markers.length).sort((a, b) =>
    b.markers[b.markers.length - 1].time - a.markers[a.markers.length - 1].time || a.key.localeCompare(b.key));
}

export function timelineBounds(rows: TimelineRow[]) {
  let first = Infinity, last = -Infinity;
  for (const { markers } of rows) {
    first = Math.min(first, markers[0].time);
    last = Math.max(last, markers[markers.length - 1].time);
  }
  return { first, last };
}

export function timelinePosition(time: number, first: number, last: number): number {
  return first === last ? 50 : (time - first) * 100 / (last - first);
}
