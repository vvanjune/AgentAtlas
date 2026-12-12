import path from 'node:path';
import {
  AtlasDatabase,
  classifyFile,
  normalizeFilePath,
  shouldIgnoreArtifactPath,
  stableId,
  statAndFingerprint,
  type AgentSyncStats,
  type AgentType,
  type ArtifactActivity,
  type ArtifactEventType,
  type ArtifactOrigin,
  type ArtifactRole,
  type ExtractionTier,
  type SyncProgressEvent,
} from '@agent-atlas/core';

export interface SyncContext {
  db: AtlasDatabase;
  forceFull?: boolean;
  onProgress?: (event: SyncProgressEvent) => void;
  recordArtifact: (params: RecordArtifactParams) => string | null;
}

export interface RecordArtifactParams {
  rawPath: string;
  baseCwd?: string;
  sessionId: string;
  agentType: AgentType;
  eventType: ArtifactEventType;
  extractionTier: ExtractionTier;
  confidence: number;
  activity?: ArtifactActivity;
  eventRole?: ArtifactRole | '';
  reasonCode?: string;
  groupId?: string;
  purpose?: string;
  origin?: ArtifactOrigin;
  promptSnippet?: string;
  agentSummary?: string;
  commandSnippet?: string;
  occurredAtMs: number;
  sessionCreatedAtMs?: number;
  eventDiscriminator?: string;
  batchId?: string;
  turnId?: string;
  sourceEventId?: string;
}

export interface AgentAdapter {
  readonly agentType: AgentType;
  detect(): Promise<{ available: boolean; dataDir: string; reason?: string }>;
  sync(ctx: SyncContext): Promise<AgentSyncStats>;
}

export function createArtifactRecorder(
  db: AtlasDatabase,
  touchedArtifactIds: Set<string>,
  counters: { artifacts: number; events: number }
): (params: RecordArtifactParams) => string | null {
  const seenArtCache = new Map<
    string,
    { id: string; mtimeMs: number; fileSize: number; contentHash: string; isAliasReplay?: boolean }
  >();

  return (params: RecordArtifactParams): string | null => {
    const canonicalPath = normalizeFilePath(params.rawPath, params.baseCwd);
    if (!canonicalPath || shouldIgnoreArtifactPath(canonicalPath)) return null;

    let cached = seenArtCache.get(canonicalPath);
    if (!cached) {
      const existing = db.getArtifactByPath(canonicalPath);
      if (existing) {
        cached = {
          id: existing.id,
          mtimeMs: existing.mtimeMs,
          fileSize: existing.fileSize,
          contentHash: existing.contentHash,
        };
      } else {
        const aliased = db.getArtifactByAlias(canonicalPath);
        if (aliased) {
          const probe = statAndFingerprint(canonicalPath);
          if (!probe.exists) {
            // Historical event replay on an old path after relocation: keep target artifact ID without overwriting its new canonical_path
            cached = {
              id: aliased.id,
              mtimeMs: aliased.mtimeMs,
              fileSize: aliased.fileSize,
              contentHash: aliased.contentHash,
              isAliasReplay: true,
            };
          } else {
            // A brand-new file appeared at the old path: remove stale alias so it is indexed independently
            db.deletePathAlias(canonicalPath);
          }
        }
      }
    }

    const fp = cached?.isAliasReplay
      ? { exists: false, fileSize: cached.fileSize, mtimeMs: cached.mtimeMs, contentHash: cached.contentHash }
      : statAndFingerprint(canonicalPath, cached?.mtimeMs, cached?.fileSize, cached?.contentHash);
    const { ext, category, mimeType } = classifyFile(canonicalPath);

    // If inferred (Tier 3/4/backfill) and file doesn't exist on disk, skip to avoid noisy phantom entries
    if (
      !fp.exists &&
      (params.extractionTier === 'tier3_command' ||
        params.extractionTier === 'tier4_timewindow' ||
        params.extractionTier === 'tier_doc_backfill')
    ) {
      return null;
    }

    let artId: string;
    if (cached?.isAliasReplay) {
      artId = cached.id;
    } else {
      artId = db.upsertArtifact({
        id: cached?.id ?? stableId('art', canonicalPath),
        canonicalPath,
        fileName: path.basename(canonicalPath),
        ext,
        category,
        mimeType,
        fileSize: fp.fileSize,
        mtimeMs: fp.mtimeMs,
        existsOnDisk: fp.exists,
        contentHash: fp.contentHash,
        groupId: params.groupId,
        purpose: params.purpose,
        origin: params.origin,
        firstSeenMs: params.occurredAtMs,
        lastSeenMs: params.occurredAtMs,
      });
    }

    seenArtCache.set(canonicalPath, {
      id: artId,
      mtimeMs: fp.mtimeMs,
      fileSize: fp.fileSize,
      contentHash: fp.contentHash,
      isAliasReplay: cached?.isAliasReplay,
    });

    if (!touchedArtifactIds.has(artId)) {
      touchedArtifactIds.add(artId);
      counters.artifacts++;
    }

    // Temporal causality validation for inferred command outputs and text references:
    // If a file already existed on disk unmodified BEFORE this session even began,
    // this session could not have created or modified it — downgrade to 'viewed' so
    // pre-existing user inputs (reference PDFs, raw spreadsheets, older reports) are
    // never misclassified as AI-produced artifacts of this session.
    let effectiveEventType: ArtifactEventType = params.eventType;
    let effectiveConfidence = params.confidence;
    let effectiveActivity: ArtifactActivity | undefined = params.activity;
    let effectiveReasonCode = params.reasonCode ?? '';
    if (
      fp.exists &&
      fp.mtimeMs > 0 &&
      params.sessionCreatedAtMs &&
      params.sessionCreatedAtMs > 0 &&
      (params.extractionTier === 'tier3_command' || params.extractionTier === 'tier2_tool_ref') &&
      (params.eventType === 'command_output' || params.eventType === 'referenced') &&
      fp.mtimeMs < params.sessionCreatedAtMs - 120_000
    ) {
      effectiveEventType = 'viewed';
      effectiveActivity = 'viewed';
      effectiveConfidence = Math.min(effectiveConfidence, 0.55);
      effectiveReasonCode = effectiveReasonCode || 'mtime_older_than_session';
    }

    const eventId = params.sourceEventId ?? stableId(
      'ev',
      params.agentType,
      params.sessionId,
      artId,
      effectiveEventType,
      params.eventDiscriminator ?? String(Math.floor(params.occurredAtMs / 1000))
    );

    db.upsertArtifactEvent({
      id: eventId,
      artifactId: artId,
      sessionId: params.sessionId,
      agentType: params.agentType,
      eventType: effectiveEventType,
      extractionTier: params.extractionTier,
      confidence: effectiveConfidence,
      activity: effectiveActivity,
      eventRole: params.eventRole,
      reasonCode: effectiveReasonCode,
      promptSnippet: params.promptSnippet ?? '',
      agentSummary: params.agentSummary ?? '',
      commandSnippet: params.commandSnippet ?? '',
      occurredAtMs: params.occurredAtMs,
      batchId: params.batchId,
      turnId: params.turnId,
      deliveryFileStamp: params.batchId && fp.exists ? `${fp.mtimeMs}:${fp.fileSize}` : '',
    });
    counters.events++;

    return artId;
  };
}
