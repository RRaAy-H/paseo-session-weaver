import type { DatabaseSync } from 'node:sqlite';

import { z } from 'zod';

import {
  acquireLease, applyPaseoSnapshot, bodyHash, commitBatch, getCheckpoint, IngestError, releaseLease,
  type PaseoSource,
} from '../../src/server/ingest-repo.ts';
import {
  BatchV2, LeaseRelease, LeaseRequest, SnapshotV2,
  type BatchAck, type CheckpointResponse, type LeaseReleaseResponse, type LeaseResponse, type SnapshotV2Response,
} from '../../src/shared/ingest-v2.ts';
import { FatalError, RefusedError, type CenterClient } from './collector/client.ts';

export type IngestOpKind = 'lease' | 'release' | 'snapshot' | 'batch' | 'checkpoint';

export type IngestOp =
  | { kind: 'lease'; payload: LeaseRequest }
  | { kind: 'release'; payload: LeaseRelease }
  | { kind: 'snapshot'; payload: SnapshotV2 }
  | { kind: 'batch'; payload: BatchV2 }
  | { kind: 'checkpoint'; agentId: string };

export type ExecuteIngestOptions = {
  now?: Date;
  afterBatch?: () => void;
};

const CheckpointPayloadSchema = z.object({ agentId: z.string().min(1) });

/** Parses an untrusted HTTP collector payload into a typed ingest operation at the transport boundary. */
export function parseIngestPayload(kind: IngestOpKind, payload: unknown): IngestOp {
  switch (kind) {
    case 'lease':
      return { kind, payload: LeaseRequest.parse(payload) };
    case 'release':
      return { kind, payload: LeaseRelease.parse(payload) };
    case 'snapshot':
      return { kind, payload: SnapshotV2.parse(payload) };
    case 'batch':
      return { kind, payload: BatchV2.parse(payload) };
    case 'checkpoint':
      return { kind, agentId: CheckpointPayloadSchema.parse(payload).agentId };
  }
}

export function executeIngestOp(db: DatabaseSync, source: PaseoSource, op: { kind: 'lease'; payload: LeaseRequest }, opts?: ExecuteIngestOptions): LeaseResponse;
export function executeIngestOp(db: DatabaseSync, source: PaseoSource, op: { kind: 'release'; payload: LeaseRelease }, opts?: ExecuteIngestOptions): LeaseReleaseResponse;
export function executeIngestOp(db: DatabaseSync, source: PaseoSource, op: { kind: 'snapshot'; payload: SnapshotV2 }, opts?: ExecuteIngestOptions): SnapshotV2Response;
export function executeIngestOp(db: DatabaseSync, source: PaseoSource, op: { kind: 'batch'; payload: BatchV2 }, opts?: ExecuteIngestOptions): BatchAck;
export function executeIngestOp(db: DatabaseSync, source: PaseoSource, op: { kind: 'checkpoint'; agentId: string }, opts?: ExecuteIngestOptions): CheckpointResponse;
export function executeIngestOp(
  db: DatabaseSync,
  source: PaseoSource,
  op: IngestOp,
  opts?: ExecuteIngestOptions,
): LeaseResponse | LeaseReleaseResponse | SnapshotV2Response | BatchAck | CheckpointResponse;
/** Validates source/daemon identity and executes one v2 ingest operation against SQLite. */
export function executeIngestOp(
  db: DatabaseSync,
  source: PaseoSource,
  op: IngestOp,
  opts: ExecuteIngestOptions = {},
): LeaseResponse | LeaseReleaseResponse | SnapshotV2Response | BatchAck | CheckpointResponse {
  if (op.kind === 'checkpoint') {
    return getCheckpoint(db, source, op.agentId);
  }
  if (op.payload.source_id !== source.sourceId) {
    throw new IngestError(409, 'identity_mismatch', 'source identity mismatch');
  }
  const now = opts.now ?? new Date();
  switch (op.kind) {
    case 'lease':
      return acquireLease(db, source, op.payload, now);
    case 'release':
      return releaseLease(db, source, op.payload, now);
    case 'snapshot':
      if (op.payload.daemon.server_id && op.payload.daemon.server_id !== source.serverId) {
        throw new IngestError(409, 'identity_mismatch', 'daemon identity mismatch');
      }
      return applyPaseoSnapshot(db, source, op.payload, now);
    case 'batch': {
      const ack = commitBatch(db, source, op.payload, bodyHash(op.payload), now);
      opts.afterBatch?.();
      return ack;
    }
  }
}

export function inProcessClient(
  db: DatabaseSync,
  source: PaseoSource,
  now = () => new Date(),
  afterBatch?: () => void,
): CenterClient {
  async function run<T>(execute: () => T): Promise<T> {
    try {
      return execute();
    } catch (err) {
      if (!(err instanceof IngestError)) throw err;
      if (err.status === 409 && err.code !== 'identity_mismatch') {
        throw new RefusedError(err.status, { error: err.code, message: err.message, checkpoint: err.checkpoint });
      }
      throw new FatalError(err.code, { cause: err });
    }
  }

  return {
    lease: (req) => run(() => executeIngestOp(db, source, { kind: 'lease', payload: req }, { now: now() })),
    releaseLease: (writer) => run(() => executeIngestOp(db, source, { kind: 'release', payload: writer }, { now: now() })),
    snapshot: (body) => run(() => executeIngestOp(db, source, { kind: 'snapshot', payload: body }, { now: now() })),
    batch: (body) => run(() => executeIngestOp(db, source, { kind: 'batch', payload: body }, { now: now(), afterBatch })),
    checkpoint: (agentId) => run(() => executeIngestOp(db, source, { kind: 'checkpoint', agentId })),
  };
}
