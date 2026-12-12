import type {
  AgentSyncStats,
  AgentType,
  AtlasDatabase,
  SyncProgressEvent,
} from '@agent-atlas/core';
import { AntigravityAdapter } from './antigravity-adapter.js';
import { createArtifactRecorder, type AgentAdapter } from './base.js';
import { CodexAdapter } from './codex-adapter.js';
import { runManifestAndHistoricalBackfill } from './extractors/manifest-backfill.js';
import { WorkBuddyAdapter } from './workbuddy-adapter.js';

export class SyncManager {
  private readonly adapters: Map<AgentType, AgentAdapter>;
  private syncing = false;

  constructor(
    private readonly db: AtlasDatabase,
    customAdapters?: AgentAdapter[]
  ) {
    const list: AgentAdapter[] = customAdapters ?? [
      new AntigravityAdapter(),
      new CodexAdapter(),
      new WorkBuddyAdapter(),
    ];
    this.adapters = new Map(list.map((a) => [a.agentType, a]));
  }

  isSyncing(): boolean {
    return this.syncing;
  }

  async detectAll(): Promise<Record<AgentType, { available: boolean; dataDir: string; reason?: string }>> {
    const out = {} as Record<AgentType, { available: boolean; dataDir: string; reason?: string }>;
    for (const [type, adapter] of this.adapters.entries()) {
      out[type] = await adapter.detect();
    }
    return out;
  }

  async syncAll(options?: {
    agents?: AgentType[];
    forceFull?: boolean;
    onProgress?: (event: SyncProgressEvent) => void;
  }): Promise<Record<AgentType, AgentSyncStats>> {
    if (this.syncing) {
      throw new Error('同步正在进行中，请稍候');
    }

    this.syncing = true;
    const touchedArtifactIds = new Set<string>();
    const results = {} as Record<AgentType, AgentSyncStats>;
    const targets: AgentType[] = options?.agents ?? ['antigravity', 'codex', 'workbuddy'];

    try {
      options?.onProgress?.({
        phase: 'starting',
        message: '开始扫描本地 Agent 会话与产出文件…',
      });

      for (const agentType of targets) {
        const adapter = this.adapters.get(agentType);
        if (!adapter) continue;

        const counters = { artifacts: 0, events: 0 };
        const recorder = createArtifactRecorder(this.db, touchedArtifactIds, counters);

        try {
          const stat = await adapter.sync({
            db: this.db,
            forceFull: options?.forceFull,
            onProgress: options?.onProgress,
            recordArtifact: recorder,
          });
          stat.artifactsIndexed = counters.artifacts;
          stat.eventsIndexed = counters.events;
          results[agentType] = stat;
        } catch (err) {
          results[agentType] = {
            agentType,
            available: false,
            projectsIndexed: 0,
            sessionsIndexed: 0,
            artifactsIndexed: counters.artifacts,
            eventsIndexed: counters.events,
            durationMs: 0,
            errorCount: 1,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }

      // Tier 0 manifest & historical README/build-record/script backfill
      const backfillCounters = { artifacts: 0, events: 0 };
      const backfillRecorder = createArtifactRecorder(this.db, touchedArtifactIds, backfillCounters);
      options?.onProgress?.({
        phase: 'scanning',
        message: '正在解析交付清单（artifact-manifest.json）与历史说明文档…',
      });
      const bfStats = runManifestAndHistoricalBackfill(this.db, backfillRecorder, { forceFull: options?.forceFull });
      for (const id of bfStats.removedBatchArtifactIds) touchedArtifactIds.add(id);

      // Lightweight disk existence/mtime/size recheck for recent & delivery-batch artifacts (never downloads cloud placeholders)
      const diskChangedIds = this.db.refreshArtifactsDiskStatus(undefined, { limit: 300 });
      for (const id of diskChangedIds) touchedArtifactIds.add(id);

      const hasSessionChanges = Object.values(results).some(
        (s) => s.projectsIndexed > 0 || s.sessionsIndexed > 0 || s.artifactsIndexed > 0 || s.eventsIndexed > 0
      );
      const hasChanges =
        Boolean(options?.forceFull) ||
        touchedArtifactIds.size > 0 ||
        bfStats.manifestItemsIndexed > 0 ||
        bfStats.historicalItemsRecovered > 0 ||
        hasSessionChanges;

      if (options?.forceFull) {
        options?.onProgress?.({
          phase: 'scanning',
          message: '正在全量重算文件用途角色与多格式聚合分组…',
        });
        this.db.recomputeArtifactRoles();
      } else if (touchedArtifactIds.size > 0) {
        options?.onProgress?.({
          phase: 'scanning',
          message: `正在增量更新文件用途角色 (${touchedArtifactIds.size} 个文件)…`,
        });
        this.db.recomputeArtifactRoles(Array.from(touchedArtifactIds));
      }

      if (touchedArtifactIds.size > 0 || options?.forceFull) {
        options?.onProgress?.({
          phase: 'scanning',
          message: `正在更新全文搜索索引 (${touchedArtifactIds.size} 个文件)…`,
        });
        if (options?.forceFull || touchedArtifactIds.size > 500) {
          this.db.rebuildSearchIndex();
        } else {
          this.db.rebuildSearchIndex(Array.from(touchedArtifactIds));
        }
      }

      const failedAgents: Array<{ agentType: AgentType; error: string; errorCount?: number }> = [];
      const anyAvailable = Object.values(results).some((s) => s.available);
      for (const stat of Object.values(results)) {
        if ((stat.errorCount ?? 0) > 0 || (stat.available && stat.error)) {
          failedAgents.push({
            agentType: stat.agentType,
            error: stat.error || '部分记录同步异常',
            errorCount: stat.errorCount ?? 1,
          });
        } else if (!anyAvailable && stat.error) {
          failedAgents.push({
            agentType: stat.agentType,
            error: stat.error,
            errorCount: 1,
          });
        }
      }

      if (failedAgents.length > 0) {
        const summaryText = failedAgents
          .map((f) => `${f.agentType}${f.errorCount && f.errorCount > 1 ? `(${f.errorCount}项)` : ''}: ${f.error}`)
          .join('；');
        options?.onProgress?.({
          phase: 'error',
          message: `同步部分失败（${summaryText}）`,
          hasChanges,
          stats: results,
          failedAgents,
        });
      } else {
        options?.onProgress?.({
          phase: 'completed',
          message: hasChanges ? `同步完成，本次更新 ${touchedArtifactIds.size} 个文件索引` : '本地索引已是最新',
          hasChanges,
          stats: results,
        });
      }

      return results;
    } finally {
      this.syncing = false;
    }
  }
}
