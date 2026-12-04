import type { PluginServerContext } from '@getpaseo/plugin/server';

import { answerQuestion, dismissQuestion } from '../../src/domain/answers.ts';
import { executeUserOperation } from '../../src/domain/execute.ts';
import { snoozeReminder } from '../../src/domain/reminders.ts';
import { OpRejected, type DomainDeps, type OpResult } from '../../src/domain/types.ts';
import type { RunningCenter } from '../../src/server/center.ts';
import { requestSync } from '../../src/server/http.ts';
import { mapQueue, queueMapBackfill, retryFailedMaps } from '../../src/understand/chapters.ts';
import {
  boardAnswer, boardApplyMerge, boardDismiss, boardMergePreview, boardOperate, boardPreview, boardSessionMaps, boardSnooze, boardSync,
} from '../shared/board-writes.ts';

type Writer = Pick<RunningCenter, 'db' | 'previews' | 'scheduler'> & { deps: DomainDeps; sources: Parameters<typeof snoozeReminder>[4] };

export function registerBoardWrites(server: Pick<PluginServerContext, 'handle'>, ready: () => Promise<Writer>): void {
  function wakeReview(center: Writer, outcome: OpResult): OpResult {
    if (outcome.status === 'applied' && outcome.project_review_queued) center.scheduler?.requestProjectReview();
    return outcome;
  }
  server.handle(boardOperate, async ({ op, args }) => {
    const center = await ready();
    return wakeReview(center, executeUserOperation(center.db, center.deps, op, args));
  });
  server.handle(boardAnswer, async ({ id, answer }) => {
    const center = await ready();
    return wakeReview(center, answerQuestion(center.db, center.deps, id, answer));
  });
  server.handle(boardDismiss, async ({ id }) => {
    const { db, deps } = await ready();
    return dismissQuestion(db, deps, id);
  });
  server.handle(boardSnooze, async ({ key, hours }) => {
    const { db, deps, sources } = await ready();
    if (!snoozeReminder(db, deps.now(), key, hours, sources)) return { status: 'rejected' as const, code: 'not_found', message: 'This reminder no longer exists.' };
    return { ok: true as const };
  });
  server.handle(boardSync, async () => {
    const sync = requestSync((await ready()).scheduler);
    if ('error' in sync) return { status: 'rejected' as const, code: sync.error, message: 'Enable analysis to sync.' };
    return sync;
  });
  server.handle(boardSessionMaps, async (request) => {
    const { db, deps, scheduler } = await ready();
    let changed = 0;
    if (request.action === 'backfill') {
      changed = queueMapBackfill(db, deps.now(), request.limit);
      scheduler?.requestManualWeave?.();
    } else if (request.action === 'retry') {
      changed = retryFailedMaps(db);
      scheduler?.resetErrors?.();
      scheduler?.requestManualWeave?.();
    } else if (request.action === 'set_mode') {
      scheduler?.setWeavingMode?.(request.mode);
    } else if (request.action === 'resume') {
      scheduler?.resumeNow?.();
    }
    return { changed, ...mapQueue(db), weavingMode: scheduler?.getWeavingMode?.() };
  });
  server.handle(boardPreview, async ({ source, ...selection }) => {
    const { previews } = await ready();
    try {
      const preview = previews.create(source, selection);
      return 'status' in preview ? preview : { status: 'rejected' as const, code: preview.error, message: preview.message };
    } catch (error) {
      if (error instanceof OpRejected) return { status: 'rejected' as const, code: error.code, message: error.message };
      throw error;
    }
  });
  server.handle(boardMergePreview, async ({ id }) => {
    const preview = (await ready()).previews.read(id);
    if (!preview) throw new Error('Merge preview not found.');
    return preview;
  });
  server.handle(boardApplyMerge, async ({ id, overwrite_locked }) => {
    const center = await ready();
    const outcome = center.previews.apply(id, overwrite_locked ?? []);
    if (!outcome) return { status: 'rejected' as const, code: 'not_found', message: 'Merge preview not found.' };
    return wakeReview(center, outcome);
  });
}
