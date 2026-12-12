import fs from 'node:fs';
import path from 'node:path';
import {
  DELIVERABLE_CATEGORIES,
  classifyFile,
  computeUnifiedProjectKey,
  getAgentDataDir,
  isPathWithin,
  isAcquiredReferencePath,
  isProcessOrIntermediateArtifact,
  normalizeFilePath,
  stableId,
  truncateSnippet,
  type AgentSyncStats,
} from '@agent-atlas/core';
import type { AgentAdapter, SyncContext } from './base.js';
import {
  extractMarkdownFilePaths,
  extractPathsFromCommand,
  extractPathsFromText,
  extractScriptOutputPathsFromSource,
} from './extractors/artifact-extractor.js';
import { openExternalSqliteReadOnly, parseTimestampMs } from './sqlite-ro.js';

export interface CodexAdapterOptions {
  codexDir?: string;
}

export class CodexAdapter implements AgentAdapter {
  public readonly agentType = 'codex' as const;
  private readonly codexDir: string;

  constructor(options?: CodexAdapterOptions) {
    this.codexDir = options?.codexDir ?? getAgentDataDir('codex');
  }

  async detect(): Promise<{ available: boolean; dataDir: string; reason?: string }> {
    const statePath = path.join(this.codexDir, 'state_5.sqlite');
    if (fs.existsSync(statePath)) {
      return { available: true, dataDir: this.codexDir };
    }
    return { available: false, dataDir: this.codexDir, reason: `未找到 ${statePath}` };
  }

  async sync(ctx: SyncContext): Promise<AgentSyncStats> {
    const started = Date.now();
    const stats: AgentSyncStats = {
      agentType: 'codex',
      available: false,
      projectsIndexed: 0,
      sessionsIndexed: 0,
      artifactsIndexed: 0,
      eventsIndexed: 0,
      durationMs: 0,
    };

    const statePath = path.join(this.codexDir, 'state_5.sqlite');
    const historyPath = path.join(this.codexDir, 'thread_history_1.sqlite');
    const globalStatePath = path.join(this.codexDir, '.codex-global-state.sqlite');
    const sessionIndexPath = path.join(this.codexDir, 'session_index.jsonl');
    const stateDb = openExternalSqliteReadOnly(statePath);
    if (!stateDb) {
      stats.error = `无法只读打开 ${statePath}`;
      if (fs.existsSync(statePath)) stats.errorCount = 1;
      stats.durationMs = Date.now() - started;
      return stats;
    }

    stats.available = true;
    const historyDb = openExternalSqliteReadOnly(historyPath);
    const globalState = loadCodexGlobalStateMeta(globalStatePath, sessionIndexPath);

    try {
      const historyHasRevision = historyDb && hasTableColumn(historyDb, 'thread_items', 'updated_at_ordinal');
      const historyCheckpoint = historyDb && hasTableColumn(historyDb, 'thread_items', 'rollout_ordinal')
        ? historyDb.prepare(`SELECT COUNT(*) AS count, MAX(rollout_ordinal) AS last_item,
            ${historyHasRevision ? 'MAX(updated_at_ordinal)' : 'NULL'} AS last_revision
            FROM thread_items WHERE thread_id = ?`)
        : null;
      const checkpointFor = (threadId: string, updatedAtMs: number, rolloutPath: string): string => {
        const history = historyCheckpoint?.get(threadId);
        if (history?.count) return JSON.stringify([updatedAtMs, history.count, history.last_item, history.last_revision]);
        try {
          const stat = fs.statSync(rolloutPath);
          return JSON.stringify([updatedAtMs, stat.size, stat.mtimeMs]);
        } catch {
          return JSON.stringify([updatedAtMs]);
        }
      };
      const legacyTimeWindow = ctx.db.db.prepare(
        "DELETE FROM artifact_events WHERE agent_type = 'codex' AND extraction_tier = 'tier4_timewindow' RETURNING artifact_id"
      ).all() as Array<{artifact_id: string}>;
      if (legacyTimeWindow.length) {
        const ids = Array.from(new Set(legacyTimeWindow.map(row => row.artifact_id)));
        ctx.db.recomputeArtifactRoles(ids);
        ctx.db.rebuildSearchIndex(ids);
      }
      // 1. Load projects & project_roots (from both state_5.sqlite and .codex-global-state.sqlite local-projects)
      const projectRoots = new Map<string, string[]>();
      try {
        const rootRows = stateDb
          .prepare('SELECT project_id, path FROM project_roots ORDER BY position ASC')
          .all() as Array<{ project_id: string; path: string }>;
        for (const r of rootRows) {
          if (!r.path) continue;
          const list = projectRoots.get(r.project_id) ?? [];
          list.push(r.path);
          projectRoots.set(r.project_id, list);
        }
      } catch {
        // Optional table
      }

      const projectIdMap = new Map<string, string>();
      const rootPathToProjectId = new Map<string, string>();

      ctx.db.runInTransaction(() => {
        // 1a. state_5.sqlite formal projects (exact Codex UI project names!)
        try {
          const projRows = stateDb
            .prepare('SELECT id, name, created_at_ms, updated_at_ms FROM projects')
            .all() as Array<Record<string, unknown>>;

          for (const r of projRows) {
            const extId = String(r.id);
            const roots = projectRoots.get(extId) ?? [];
            const primaryRoot = roots[0] || '';
            const unified = computeUnifiedProjectKey(primaryRoot);
            const localId = stableId('proj', 'codex', extId);
            const displayName = String(r.name || unified.displayName || 'Codex Project').trim();
            projectIdMap.set(extId, localId);
            for (const rp of roots) {
              rootPathToProjectId.set(pathLookupKey(rp), localId);
            }
            if (ctx.db.upsertProject({
              id: localId,
              agentType: 'codex',
              externalId: extId,
              name: displayName,
              rootPath: primaryRoot || unified.rootPath,
              unifiedKey: primaryRoot ? unified.unifiedKey : `codex_project:${extId}`,
              createdAtMs: parseTimestampMs(r.created_at_ms, started),
              updatedAtMs: parseTimestampMs(r.updated_at_ms, started),
            })) {
              stats.projectsIndexed++;
            }
          }
        } catch {
          // Optional table
        }

        // 1b. .codex-global-state.sqlite local-projects (maps local-* & g-p-* IDs -> human names like "画图", "日常对话", "重大专项数据整理")
        for (const lp of globalState.localProjects.values()) {
          const primaryRoot = lp.rootPaths[0] || '';
          const normalizedPrimary = primaryRoot ? pathLookupKey(primaryRoot) : '';
          // Reuse existing formal project if sharing the same rootPath
          const existingByRoot = normalizedPrimary ? rootPathToProjectId.get(normalizedPrimary) : undefined;
          if (existingByRoot) {
            projectIdMap.set(lp.id, existingByRoot);
            if (lp.chatGptProjectId) projectIdMap.set(lp.chatGptProjectId, existingByRoot);
            for (const rp of lp.rootPaths) rootPathToProjectId.set(pathLookupKey(rp), existingByRoot);
            continue;
          }

          const unified = computeUnifiedProjectKey(primaryRoot);
          const localId = stableId('proj', 'codex', lp.id);
          projectIdMap.set(lp.id, localId);
          if (lp.chatGptProjectId) projectIdMap.set(lp.chatGptProjectId, localId);
          for (const rp of lp.rootPaths) {
            rootPathToProjectId.set(pathLookupKey(rp), localId);
          }
          if (ctx.db.upsertProject({
            id: localId,
            agentType: 'codex',
            externalId: lp.id,
            name: lp.name || unified.displayName,
            rootPath: primaryRoot || unified.rootPath,
            unifiedKey: primaryRoot ? unified.unifiedKey : `codex_project:${lp.id}`,
            createdAtMs: lp.createdAtMs || started,
            updatedAtMs: lp.updatedAtMs || started,
          })) {
            stats.projectsIndexed++;
          }
        }
      });

      // 2. Load spawn edges (parent -> child)
      const parentMap = new Map<string, string>();
      try {
        const edgeRows = stateDb
          .prepare('SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges')
          .all() as Array<{ parent_thread_id: string; child_thread_id: string }>;
        for (const e of edgeRows) {
          parentMap.set(e.child_thread_id, stableId('sess', 'codex', e.parent_thread_id));
        }
      } catch {
        // Optional
      }

      // 3. Load threads (include `name` & `source` columns to match Codex Desktop UI 1:1 and merge subagent spawns into parent)
      const hasNameColumn = hasTableColumn(stateDb, 'threads', 'name');
      const hasSourceColumn = hasTableColumn(stateDb, 'threads', 'source');
      const threadRows = stateDb
        .prepare(
          `SELECT id, rollout_path, created_at, updated_at, created_at_ms, updated_at_ms,
                  cwd, ${hasNameColumn ? 'name,' : "'' AS name,"} ${hasSourceColumn ? 'source,' : "'' AS source,"}
                  title, first_user_message, preview, model, archived, project_id, attached_thread_parent_id
           FROM threads
           ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC`
        )
        .all() as Array<Record<string, unknown>>;

      // Build external parent lookup from both thread_spawn_edges and source.subagent.thread_spawn.parent_thread_id
      const subagentParentExt = new Map<string, string>();
      try {
        const edgeRows = stateDb
          .prepare('SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges')
          .all() as Array<{ parent_thread_id: string; child_thread_id: string }>;
        for (const e of edgeRows) {
          subagentParentExt.set(e.child_thread_id, e.parent_thread_id);
        }
      } catch {
        // Optional
      }
      for (const r of threadRows) {
        const extId = String(r.id);
        const srcStr = String(r.source ?? '');
        if (srcStr.includes('thread_spawn')) {
          try {
            const parsed = JSON.parse(srcStr) as { subagent?: { thread_spawn?: { parent_thread_id?: string } } };
            const pId = parsed.subagent?.thread_spawn?.parent_thread_id;
            if (pId) subagentParentExt.set(extId, pId);
          } catch {
            // ignore
          }
        }
      }

      const resolveRootParentExt = (extId: string): string | null => {
        let cur = subagentParentExt.get(extId) ?? null;
        const guard = new Set<string>([extId]);
        while (cur && subagentParentExt.has(cur) && !guard.has(cur)) {
          guard.add(cur);
          cur = subagentParentExt.get(cur)!;
        }
        return cur;
      };

      const threadIdSet = new Set(threadRows.map((r) => String(r.id)));
      const threadCreatedAtByExtId = new Map<string, number>();
      for (const r of threadRows) {
        threadCreatedAtByExtId.set(String(r.id), parseTimestampMs(r.created_at_ms ?? r.created_at, started));
      }

      const threadsToSync: Array<{
        externalId: string;
        sessionId: string;
        cwd: string;
        rolloutPath: string;
        title: string;
        firstPrompt: string;
        createdAtMs: number;
        updatedAtMs: number;
        checkpoint: string;
      }> = [];

      const cwdProjectCache = new Map<string, string>();
      const sortedKnownRoots = Array.from(rootPathToProjectId.entries()).sort((a, b) => b[0].length - a[0].length);

      ctx.db.runInTransaction(() => {
        for (const r of threadRows) {
          const extId = String(r.id);
          const rawName = String(r.name ?? '').trim();
          const rawTitle = String(r.title ?? '').trim();

          // Skip Codex internal automatic approval sub-threads ("Guardian review")
          if (rawName === 'Guardian review' || rawTitle === 'Guardian review') {
            continue;
          }

          const cwd = String(r.cwd ?? '');
          const createdAtMs = parseTimestampMs(r.created_at_ms ?? r.created_at, started);
          const updatedAtMs = parseTimestampMs(r.updated_at_ms ?? r.updated_at, createdAtMs);
          const rolloutPath = String(r.rollout_path ?? '');
          const checkpoint = checkpointFor(extId, updatedAtMs, rolloutPath);
          const prevWm = ctx.forceFull ? null : ctx.db.getWatermark(`codex:thread:${extId}`);

          // If this is a Codex background subagent spawned by a parent thread, merge its artifacts into the parent session
          // instead of cluttering the tree with "未命名 Codex 对话"
          const rootParentExt = resolveRootParentExt(extId);
          if (rootParentExt && threadIdSet.has(rootParentExt) && !rawName && !rawTitle) {
            const parentSessionId = stableId('sess', 'codex', rootParentExt);
            const parentCreatedAt = threadCreatedAtByExtId.get(rootParentExt) ?? createdAtMs;
            const effectiveCreatedAtMs = Math.min(parentCreatedAt, createdAtMs);
            if (prevWm !== checkpoint) {
              threadsToSync.push({
                externalId: extId,
                sessionId: parentSessionId,
                cwd,
                rolloutPath,
                title: '',
                firstPrompt: String(r.first_user_message || r.preview || ''),
                createdAtMs: effectiveCreatedAtMs,
                updatedAtMs,
                checkpoint,
              });
            }
            continue;
          }

          const sessionId = stableId('sess', 'codex', extId);
          const normCwd = cwd ? path.normalize(cwd) : '';

          // Resolve Codex project using exact UI priority:
          // 1) state_5.threads.project_id -> 2) global-state thread-project-assignments -> 3) matching known project root -> 4) cwd fallback + workspace labels
          let projectId: string | null = r.project_id ? (projectIdMap.get(String(r.project_id)) ?? null) : null;
          if (!projectId) {
            const assigned = globalState.threadProjectAssignments.get(extId);
            if (assigned) {
              projectId = projectIdMap.get(assigned) ?? null;
            }
          }
          if (!projectId && normCwd) {
            for (const [knownRoot, knownProjId] of sortedKnownRoots) {
              if (isPathWithin(knownRoot, normCwd)) {
                projectId = knownProjId;
                break;
              }
            }
          }
          if (!projectId && cwd) {
            const unified = computeUnifiedProjectKey(cwd);
            projectId = cwdProjectCache.get(unified.unifiedKey) ?? null;
            if (!projectId) {
              projectId = stableId('proj', 'codex', 'cwd', unified.unifiedKey);
              cwdProjectCache.set(unified.unifiedKey, projectId);
              const customLabel =
                globalState.workspaceRootLabels.get(pathLookupKey(unified.rootPath)) ||
                globalState.workspaceRootLabels.get(pathLookupKey(normCwd));
              if (ctx.db.upsertProject({
                id: projectId,
                agentType: 'codex',
                externalId: unified.unifiedKey,
                name: customLabel || unified.displayName,
                rootPath: unified.rootPath,
                unifiedKey: unified.unifiedKey,
                createdAtMs,
                updatedAtMs,
              })) {
                stats.projectsIndexed++;
              }
            }
          }

          const parentSessionId =
            (r.attached_thread_parent_id ? stableId('sess', 'codex', String(r.attached_thread_parent_id)) : null) ??
            parentMap.get(extId) ??
            null;

          // Match Codex Desktop UI title 1:1:
          // 1) state_5.threads.name -> 2) session_index.jsonl thread_name -> 3) global-state thread-descriptions-v1 -> 4) cleaned prompt fallback
          const indexedName = globalState.sessionIndexNames.get(extId) || '';
          const descTitle = globalState.threadDescriptions.get(extId) || '';
          const title =
            rawName ||
            indexedName ||
            (descTitle ? truncateSnippet(descTitle, 52) : '') ||
            cleanCodexTitle(rawTitle, String(r.first_user_message || ''), String(r.preview || ''));

          stats.scannedSessions = (stats.scannedSessions ?? 0) + 1;
          if (ctx.db.upsertSession({
            id: sessionId,
            agentType: 'codex',
            externalId: extId,
            projectId,
            parentSessionId,
            title,
            preview: cleanCodexPreview(String(r.preview || r.first_user_message || '')),
            cwd,
            model: String(r.model ?? ''),
            archived: Boolean(r.archived),
            createdAtMs,
            updatedAtMs,
          })) {
            stats.sessionsIndexed++;
          }

          if (prevWm !== checkpoint) {
            threadsToSync.push({
              externalId: extId,
              sessionId,
              cwd,
              rolloutPath,
              title,
              firstPrompt: String(r.first_user_message || r.preview || ''),
              createdAtMs,
              updatedAtMs,
              checkpoint,
            });
          }
        }
      });

      // 4. Incrementally sync thread items in batches
      const total = threadsToSync.length;
      ctx.onProgress?.({
        phase: 'scanning',
        agentType: 'codex',
        message: `Codex 发现 ${total} 条需同步对话（总计 ${threadRows.length} 条）`,
        processed: 0,
        total,
      });

      const selectItemsStmt = historyDb
        ? historyDb.prepare(
            `SELECT turn_id, item_id, item_type, created_at_ms,
                    json_valid(item_json) AS item_valid,
                    CASE WHEN json_valid(item_json) = 1 THEN COALESCE(json_extract(item_json, '$.phase'), '') ELSE '' END AS phase,
                    CASE WHEN json_valid(item_json) = 1 THEN COALESCE(json_extract(item_json, '$.status'), '') ELSE '' END AS status,
                    CASE WHEN json_valid(item_json) = 1 THEN
                      CASE item_type
                        WHEN 'userMessage' THEN COALESCE(json_extract(item_json, '$.content[0].text'), '')
                        WHEN 'agentMessage' THEN COALESCE(json_extract(item_json, '$.text'), '')
                        WHEN 'imageView' THEN COALESCE(json_extract(item_json, '$.path'), '')
                        WHEN 'imageGeneration' THEN COALESCE(json_extract(item_json, '$.savedPath'), '')
                        WHEN 'commandExecution' THEN COALESCE(json_extract(item_json, '$.command'), '')
                        WHEN 'fileChange' THEN item_json
                        ELSE ''
                      END
                    ELSE '' END AS primary_val,
                    CASE WHEN json_valid(item_json) = 1 THEN
                      CASE item_type
                        WHEN 'imageGeneration' THEN COALESCE(substr(json_extract(item_json, '$.revisedPrompt'), 1, 600), '')
                        WHEN 'commandExecution' THEN COALESCE(json_extract(item_json, '$.cwd'), '')
                        ELSE ''
                      END
                    ELSE '' END AS extra1,
                    CASE WHEN json_valid(item_json) = 1 THEN
                      CASE item_type
                        WHEN 'commandExecution' THEN COALESCE(substr(json_extract(item_json, '$.aggregatedOutput'), 1, 6000), '') || char(10) || COALESCE(substr(json_extract(item_json, '$.aggregatedOutput'), -6000), '')
                        ELSE ''
                      END
                    ELSE '' END AS extra2
             FROM thread_items
             WHERE thread_id = ?
               AND item_type IN ('userMessage', 'agentMessage', 'fileChange', 'commandExecution', 'imageGeneration', 'imageView')
             ORDER BY rollout_ordinal ASC`
          )
        : null;

      let processed = 0;
      let totalItemErrors = 0;
      const errorMessages: string[] = [];
      const BATCH_SIZE = 40;

      for (let i = 0; i < threadsToSync.length; i += BATCH_SIZE) {
        const batch = threadsToSync.slice(i, i + BATCH_SIZE);

        ctx.db.runInTransaction(() => {
          for (const thread of batch) {
            ctx.db.db.exec('SAVEPOINT codex_thread');
            let threadCorruptCount = 0;
            let threadErrorMsg: string | null = null;
            try {
              let itemCount = 0;
              if (selectItemsStmt) {
                const rawItems = selectItemsStmt.all(thread.externalId) as Array<{
                  turn_id: string;
                  item_id: string;
                  item_type: string;
                  created_at_ms: number;
                  item_valid: number;
                  primary_val: string;
                  extra1: string;
                  extra2: string;
                  phase: string;
                  status: string;
                }>;
                itemCount = rawItems.length;
                const validItems = rawItems.filter((it) => {
                  if (it.item_valid !== 1) {
                    threadCorruptCount++;
                    return false;
                  }
                  return true;
                });
                if (validItems.length > 0) {
                  threadCorruptCount += this.processHistoryItems(ctx, thread, validItems, stats);
                }
              }

              // Fallback to rollout jsonl if history sqlite had no projection for this thread
              if (itemCount === 0 && thread.rolloutPath && fs.existsSync(thread.rolloutPath)) {
                this.processRolloutJsonl(ctx, thread, stats);
              }

              ctx.db.db.exec('RELEASE SAVEPOINT codex_thread');
            } catch (err) {
              try {
                ctx.db.db.exec('ROLLBACK TO SAVEPOINT codex_thread');
                ctx.db.db.exec('RELEASE SAVEPOINT codex_thread');
              } catch {
                // ignore savepoint cleanup failure
              }
              threadCorruptCount++;
              threadErrorMsg = err instanceof Error ? err.message : String(err);
            }

            if (threadCorruptCount === 0 && !threadErrorMsg) {
              ctx.db.setWatermark(`codex:thread:${thread.externalId}`, thread.checkpoint);
            } else {
              totalItemErrors += threadCorruptCount;
              errorMessages.push(
                threadErrorMsg
                  ? `${thread.externalId}: ${threadErrorMsg}`
                  : `${thread.externalId}: ${threadCorruptCount} 条损坏记录`
              );
            }
            processed++;
          }
        });

        ctx.onProgress?.({
          phase: 'scanning',
          agentType: 'codex',
          message: `Codex 增量同步中 (${processed}/${total})`,
          processed,
          total,
        });
      }

      if (totalItemErrors > 0) {
        stats.errorCount = totalItemErrors;
        stats.error = `Codex 遇到 ${totalItemErrors} 条损坏或异常记录（${errorMessages.slice(0, 3).join('；')}）`;
      }

      // 5. Scan standalone generated_images directory for anything unlinked
      this.syncGeneratedImagesDir(ctx, stats);
    } finally {
      stateDb.close();
      historyDb?.close();
    }

    stats.durationMs = Date.now() - started;
    return stats;
  }

  private processHistoryItems(
    ctx: SyncContext,
    thread: {
      externalId: string;
      sessionId: string;
      cwd: string;
      firstPrompt: string;
      createdAtMs: number;
      updatedAtMs: number;
    },
    items: Array<{
      turn_id: string;
      item_id: string;
      item_type: string;
      created_at_ms: number;
      primary_val: string;
      extra1: string;
      extra2: string;
      phase: string;
      status: string;
    }>,
    stats: AgentSyncStats
  ): number {
    const turnPrompts = new Map<string, string>();
    const turnSummaries = new Map<string, string>();
    const userInputPaths = new Set<string>();
    const explicitlyProducedPaths = new Set<string>();
    const normPath = (raw: string): string =>
      normalizeFilePath(raw, thread.cwd) ??
      (path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(thread.cwd || '', raw));

    let hasUserMessages = false;
    for (const row of items) {
      if (row.item_type === 'userMessage') {
        const text = String(row.primary_val ?? '').trim();
        if (text) {
          hasUserMessages = true;
          if (!turnPrompts.has(row.turn_id)) {
            turnPrompts.set(row.turn_id, text);
          }
        }
      } else if (row.item_type === 'agentMessage' && row.phase !== 'commentary') {
        const text = String(row.primary_val ?? '').trim();
        if (text) {
          turnSummaries.set(row.turn_id, text);
        }
      }
    }

    // Seed initial user inputs from firstPrompt only when no userMessage items exist (otherwise chronological loop handles them)
    if (!hasUserMessages && thread.firstPrompt) {
      for (const p of extractPathsFromText(thread.firstPrompt, thread.cwd, false)) {
        userInputPaths.add(normPath(p));
      }
    }

    let lastPrompt = thread.firstPrompt;
    let corruptCount = 0;
    const sessionScriptsByTurn = new Map<string, Array<{ artId: string; path: string }>>();

    for (const row of items) {
      if (row.item_type === 'userMessage') {
        const text = String(row.primary_val ?? '').trim();
        if (text) {
          lastPrompt = text;
          // Chronologically record user-provided paths ONLY if not already produced/delivered earlier in this session
          for (const p of extractPathsFromText(text, thread.cwd, false)) {
            const np = normPath(p);
            if (!explicitlyProducedPaths.has(np)) {
              userInputPaths.add(np);
            }
          }
        }
        continue;
      }

      const ts = parseTimestampMs(row.created_at_ms, thread.updatedAtMs);
      const prompt = turnPrompts.get(row.turn_id) || lastPrompt;
      if (turnPrompts.has(row.turn_id)) lastPrompt = turnPrompts.get(row.turn_id)!;
      const summary = turnSummaries.get(row.turn_id) || '';

      if (row.item_type === 'fileChange' && (!row.status || row.status === 'completed')) {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(row.primary_val) as Record<string, unknown>;
        } catch {
          corruptCount++;
          continue;
        }
        const changes = Array.isArray(data.changes) ? (data.changes as Array<Record<string, unknown>>) : [];
        for (let idx = 0; idx < changes.length; idx++) {
          const ch = changes[idx];
          const rawPath = typeof ch.path === 'string' ? ch.path : '';
          if (!rawPath) continue;
          const kindObj = ch.kind as { type?: string; move_path?: string | null } | string | undefined;
          const kindType = typeof kindObj === 'string' ? kindObj : kindObj?.type ?? 'update';
          const effectivePath =
            typeof kindObj === 'object' && kindObj?.move_path ? String(kindObj.move_path) : rawPath;

          const artId = ctx.recordArtifact({
            rawPath: effectivePath,
            baseCwd: thread.cwd,
            sessionId: thread.sessionId,
            agentType: 'codex',
            eventType: kindType === 'add' ? 'created' : kindType === 'delete' ? 'deleted' : 'modified',
            extractionTier: 'tier1_explicit',
            confidence: 1.0,
            promptSnippet: prompt,
            agentSummary: summary,
            occurredAtMs: ts,
            eventDiscriminator: `${row.item_id}_${idx}`,
            turnId: row.turn_id,
          });

          if (artId) {
            stats.eventsIndexed++;
            const resolved = normPath(effectivePath);
            explicitlyProducedPaths.add(resolved);
            const list = sessionScriptsByTurn.get(row.turn_id) ?? [];
            list.push({ artId, path: resolved });
            sessionScriptsByTurn.set(row.turn_id, list);

            const diffText = typeof ch.diff === 'string' ? ch.diff : '';
            const outputs = extractScriptOutputPathsFromSource(diffText, resolved, thread.cwd);
            for (const outPath of outputs) {
              const outId = ctx.recordArtifact({
                rawPath: outPath,
                baseCwd: thread.cwd,
                sessionId: thread.sessionId,
                agentType: 'codex',
                eventType: 'command_output',
                extractionTier: 'tier3_command',
                confidence: 0.8,
                promptSnippet: prompt,
                agentSummary: summary,
                commandSnippet: `Script output from ${path.basename(resolved)}`,
                occurredAtMs: ts,
                sessionCreatedAtMs: thread.createdAtMs,
                eventDiscriminator: `script_${row.item_id}_${path.basename(outPath)}`,
              });
              if (outId) {
                explicitlyProducedPaths.add(normPath(outPath));
                ctx.db.upsertLineage({
                  sourceArtifactId: artId,
                  targetArtifactId: outId,
                  sessionId: thread.sessionId,
                  relationType: 'script_output',
                });
              }
            }
          }
        }
      } else if (row.item_type === 'imageGeneration') {
        const savedPath = String(row.primary_val ?? '').trim();
        if (savedPath) {
          const genId = ctx.recordArtifact({
            rawPath: savedPath,
            baseCwd: thread.cwd,
            sessionId: thread.sessionId,
            agentType: 'codex',
            eventType: 'generated_image',
            extractionTier: 'tier1_explicit',
            confidence: 1.0,
            promptSnippet: prompt || String(row.extra1 ?? ''),
            agentSummary: String(row.extra1 ?? summary),
            occurredAtMs: ts,
            eventDiscriminator: row.item_id,
          });
          if (genId) explicitlyProducedPaths.add(normPath(savedPath));
        }
      } else if (row.item_type === 'imageView') {
        const imgPath = String(row.primary_val ?? '').trim();
        if (imgPath) {
          ctx.recordArtifact({
            rawPath: imgPath,
            baseCwd: thread.cwd,
            sessionId: thread.sessionId,
            agentType: 'codex',
            eventType: 'viewed',
            extractionTier: 'tier2_tool_ref',
            confidence: 0.88,
            promptSnippet: prompt,
            agentSummary: summary,
            occurredAtMs: ts,
            eventDiscriminator: row.item_id,
          });
        }
      } else if (row.item_type === 'commandExecution' && (!row.status || row.status === 'completed')) {
        const command = String(row.primary_val ?? '');
        const cmdCwd = String(row.extra1 ?? '') || thread.cwd;
        const output = String(row.extra2 ?? '');
        const extracted = extractPathsFromCommand(command, output, cmdCwd);
        const turnScripts = sessionScriptsByTurn.get(row.turn_id) ?? [];

        for (const p of extracted) {
          const outId = ctx.recordArtifact({
            rawPath: p,
            baseCwd: cmdCwd,
            sessionId: thread.sessionId,
            agentType: 'codex',
            eventType: 'command_output',
            extractionTier: 'tier3_command',
            confidence: 0.78,
            promptSnippet: prompt,
            agentSummary: summary,
            commandSnippet: command,
            occurredAtMs: ts,
            sessionCreatedAtMs: thread.createdAtMs,
            eventDiscriminator: `cmd_${row.item_id}_${path.basename(p)}`,
            turnId: row.turn_id,
          });
          if (outId) explicitlyProducedPaths.add(normPath(p));
          if (outId && turnScripts.length > 0) {
            for (const sc of turnScripts) {
              ctx.db.upsertLineage({
                sourceArtifactId: sc.artId,
                targetArtifactId: outId,
                sessionId: thread.sessionId,
                relationType: 'script_output',
              });
            }
          }
        }
      } else if (row.item_type === 'agentMessage') {
        const text = String(row.primary_val ?? '');
        const deliveredReplyPaths =
          row.phase === 'final_answer'
            ? this.recordReplyDelivery(ctx, thread, {
                turnId: row.turn_id,
                itemId: row.item_id,
                text,
                prompt,
                ts,
                userInputPaths,
                explicitlyProducedPaths,
              })
            : new Set<string>();
        for (const dp of deliveredReplyPaths) {
          explicitlyProducedPaths.add(normPath(dp));
        }
        const refs = extractPathsFromText(text, thread.cwd, true);
        for (const p of refs) {
          const np = normPath(p);
          // Files already recorded as final-reply delivery attachments do not need a duplicate generic ref event.
          if (deliveredReplyPaths.has(p) || deliveredReplyPaths.has(np)) continue;
          // If the user themselves supplied this path in a prompt and the agent never explicitly wrote it,
          // treat the mention in agentMessage as 'viewed' (input material), not an AI-generated artifact.
          const isUserSuppliedInput = userInputPaths.has(np) && !explicitlyProducedPaths.has(np);
          const onlyMentioned = row.phase === 'commentary' || isUserSuppliedInput;
          const discriminator = `ref_${row.item_id}_${path.basename(p)}`;
          const artifactId = ctx.recordArtifact({
            rawPath: p,
            baseCwd: thread.cwd,
            sessionId: thread.sessionId,
            agentType: 'codex',
            eventType: onlyMentioned ? 'viewed' : 'referenced',
            extractionTier: 'tier2_tool_ref',
            confidence: onlyMentioned ? 0.55 : 0.85,
            reasonCode: isUserSuppliedInput ? 'user_supplied' : '',
            promptSnippet: prompt,
            agentSummary: text,
            occurredAtMs: ts,
            sessionCreatedAtMs: thread.createdAtMs,
            eventDiscriminator: discriminator,
            turnId: row.turn_id,
          });
          if (onlyMentioned && artifactId) {
            const oldReference = stableId('ev', 'codex', thread.sessionId, artifactId, 'referenced', discriminator);
            ctx.db.db.prepare("DELETE FROM artifact_events WHERE id = ? AND batch_id = ''").run(oldReference);
          }
        }
      }
    }

    return corruptCount;
  }

  private recordReplyDelivery(
    ctx: SyncContext,
    thread: { externalId: string; sessionId: string; cwd: string },
    reply: {
      turnId: string; itemId: string; text: string; prompt: string; ts: number;
      userInputPaths: Set<string>; explicitlyProducedPaths: Set<string>;
    }
  ): Set<string> {
    const batchId = stableId('delivery', 'codex_reply', thread.externalId, reply.turnId || reply.itemId);
    const paths = extractMarkdownFilePaths(reply.text, thread.cwd, false);
    const keep = new Set<string>();
    const deliveredPaths = new Set<string>();
    const roles = new Map<string, 'deliverable' | 'support'>();
    const normPath = (raw: string): string =>
      normalizeFilePath(raw, thread.cwd) ??
      (path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(thread.cwd || '', raw));

    for (const file of paths) {
      const nf = normPath(file);
      if ((reply.userInputPaths.has(file) || reply.userInputPaths.has(nf)) && !reply.explicitlyProducedPaths.has(file) && !reply.explicitlyProducedPaths.has(nf)) continue;
      const art = ctx.db.getArtifactByPath(file);
      if (!art && !fs.existsSync(file)) continue;
      const { category } = classifyFile(file);
      if (isAcquiredReferencePath(file, path.basename(file), category) ||
          isProcessOrIntermediateArtifact(file, path.basename(file), category)) continue;
      if (category === 'code') roles.set(file, 'support');
      else if (DELIVERABLE_CATEGORIES.has(category)) roles.set(file, 'deliverable');
    }
    if (roles.size) ctx.db.upsertDeliveryBatch({
      id: batchId, source: 'codex_reply', title: truncateSnippet(reply.prompt, 64) || 'Codex 回复交付',
      generatedAtMs: reply.ts,
    });
    for (const [file, role] of roles) {
      const id = ctx.recordArtifact({
        rawPath: file, baseCwd: thread.cwd, sessionId: thread.sessionId, agentType: 'codex',
        eventType: 'referenced', extractionTier: 'tier2_tool_ref', confidence: 0.85,
        eventRole: role, reasonCode: 'final_reply_link', promptSnippet: reply.prompt,
        agentSummary: reply.text, occurredAtMs: reply.ts, turnId: reply.turnId, batchId,
        sourceEventId: stableId('ev', batchId, file),
      });
      if (id) {
        keep.add(id);
        deliveredPaths.add(file);
      }
    }
    ctx.db.removeBatchItems(batchId, keep);
    return deliveredPaths;
  }

  private processRolloutJsonl(
    ctx: SyncContext,
    thread: {
      sessionId: string;
      cwd: string;
      rolloutPath: string;
      firstPrompt: string;
      createdAtMs: number;
      updatedAtMs: number;
    },
    _stats: AgentSyncStats
  ): void {
    try {
      const st = fs.statSync(thread.rolloutPath);
      if (st.size > 15 * 1024 * 1024) return; // avoid parsing massive legacy files synchronously
      const content = fs.readFileSync(thread.rolloutPath, 'utf8');
      const lines = content.split(/\r?\n/);
      let lastPrompt = thread.firstPrompt;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const payload = (obj.payload as Record<string, unknown>) || obj;
        const ts = parseTimestampMs(obj.timestamp ?? payload.timestamp, thread.updatedAtMs);
        const type = String(payload.type ?? obj.type ?? '');
        if (type === 'user_message' && typeof payload.message === 'string') {
          lastPrompt = payload.message;
        }
        if (typeof payload.output === 'string' || typeof payload.text === 'string') {
          const text = String(payload.output ?? payload.text ?? '');
          for (const p of extractPathsFromText(text, thread.cwd, true)) {
            ctx.recordArtifact({
              rawPath: p,
              baseCwd: thread.cwd,
              sessionId: thread.sessionId,
              agentType: 'codex',
              eventType: 'referenced',
              extractionTier: 'tier2_tool_ref',
              confidence: 0.8,
              promptSnippet: lastPrompt,
              occurredAtMs: ts,
              sessionCreatedAtMs: thread.createdAtMs,
              eventDiscriminator: `jsonl_${i}_${path.basename(p)}`,
            });
          }
        }
      }
    } catch {
      // Ignore malformed rollout files
    }
  }

  private syncGeneratedImagesDir(ctx: SyncContext, _stats: AgentSyncStats): void {
    const genDir = path.join(this.codexDir, 'generated_images');
    if (!fs.existsSync(genDir)) return;

    const wmKey = 'codex:generated_images_dir';
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(genDir, { withFileTypes: true, recursive: true });
    } catch {
      return;
    }

    const fallbackProjId = stableId('proj', 'codex', 'generated_images');
    const fallbackSessId = stableId('sess', 'codex', 'generated_images_bucket');
    let createdFallback = false;
    let recordedAny = false;

    ctx.db.runInTransaction(() => {
      for (const e of entries) {
        if (!e.isFile() || e.name.startsWith('.')) continue;
        const fullPath = path.join(e.parentPath || genDir, e.name);
        if (ctx.db.getArtifactByPath(fullPath)) continue; // already linked to a real session
        if (classifyFile(fullPath).category !== 'image') continue;
        const owningThread = path.relative(genDir, fullPath).split(path.sep)[0];
        const candidateSession = stableId('sess', 'codex', owningThread);
        const linked = Boolean(ctx.db.getOriginalChatLink(candidateSession));

        let mtime = Date.now();
        try {
          mtime = Math.floor(fs.statSync(fullPath).mtimeMs);
        } catch {
          continue;
        }

        if (!linked && !createdFallback) {
          if (ctx.db.upsertProject({
            id: fallbackProjId,
            agentType: 'codex',
            externalId: 'generated_images',
            name: 'Codex 生成图像库',
            rootPath: genDir,
            unifiedKey: genDir,
            createdAtMs: mtime,
            updatedAtMs: mtime,
          })) {
            _stats.projectsIndexed++;
          }
          if (ctx.db.upsertSession({
            id: fallbackSessId,
            agentType: 'codex',
            externalId: 'generated_images_bucket',
            projectId: fallbackProjId,
            parentSessionId: null,
            title: 'Codex 图像生成历史目录',
            preview: '~/.codex/generated_images 中的历史生成图像',
            cwd: genDir,
            model: '',
            archived: false,
            createdAtMs: mtime,
            updatedAtMs: mtime,
          })) {
            _stats.sessionsIndexed++;
          }
          createdFallback = true;
        }

        const artId = ctx.recordArtifact({
          rawPath: fullPath,
          baseCwd: genDir,
          sessionId: linked ? candidateSession : fallbackSessId,
          agentType: 'codex',
          eventType: 'generated_image',
          extractionTier: 'tier1_explicit',
          confidence: 0.95,
          promptSnippet: 'Codex 图像生成目录产出',
          occurredAtMs: mtime,
          eventDiscriminator: `genimg_${e.name}`,
        });
        if (artId) recordedAny = true;
      }
      if (recordedAny || !ctx.db.getWatermark(wmKey)) {
        ctx.db.setWatermark(wmKey, String(Date.now()));
      }
    });
  }
}

function hasTableColumn(db: { prepare: (sql: string) => { all: () => unknown[] } }, table: string, col: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return rows.some((r) => r.name === col);
  } catch {
    return false;
  }
}

interface CodexGlobalStateMeta {
  localProjects: Map<
    string,
    { id: string; name: string; rootPaths: string[]; chatGptProjectId?: string; createdAtMs: number; updatedAtMs: number }
  >;
  threadProjectAssignments: Map<string, string>;
  workspaceRootLabels: Map<string, string>;
  threadDescriptions: Map<string, string>;
  sessionIndexNames: Map<string, string>;
}

function loadCodexGlobalStateMeta(globalStatePath: string, sessionIndexPath: string): CodexGlobalStateMeta {
  const meta: CodexGlobalStateMeta = {
    localProjects: new Map(),
    threadProjectAssignments: new Map(),
    workspaceRootLabels: new Map(),
    threadDescriptions: new Map(),
    sessionIndexNames: new Map(),
  };

  // 1. session_index.jsonl (id -> thread_name)
  if (fs.existsSync(sessionIndexPath)) {
    try {
      const lines = fs.readFileSync(sessionIndexPath, 'utf8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed) as { id?: string; thread_name?: string };
          if (obj.id && obj.thread_name && obj.thread_name.trim()) {
            meta.sessionIndexNames.set(obj.id, obj.thread_name.trim());
          }
        } catch {
          // ignore malformed line
        }
      }
    } catch {
      // ignore
    }
  }

  // 2. .codex-global-state.sqlite (local-projects, thread-project-assignments, labels, descriptions)
  const gDb = openExternalSqliteReadOnly(globalStatePath);
  if (!gDb) return meta;

  try {
    const rows = gDb
      .prepare(
        `SELECT key, value FROM settings
         WHERE key IN ('local-projects', 'thread-project-assignments', 'thread-descriptions-v1')
            OR key LIKE '%electron-workspace-root-labels%'`
      )
      .all() as Array<{ key: string; value: string }>;

    for (const r of rows) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(r.value);
      } catch {
        continue;
      }

      if (r.key === 'local-projects' && parsed && typeof parsed === 'object') {
        for (const [id, rawVal] of Object.entries(parsed as Record<string, unknown>)) {
          if (!rawVal || typeof rawVal !== 'object') continue;
          const v = rawVal as Record<string, unknown>;
          const rootPaths = Array.isArray(v.rootPaths)
            ? (v.rootPaths.filter((x) => typeof x === 'string') as string[])
            : [];
          const backing = v.chatGptBacking as Record<string, unknown> | undefined;
          meta.localProjects.set(id, {
            id,
            name: String(v.name ?? '').trim(),
            rootPaths,
            chatGptProjectId: typeof backing?.projectId === 'string' ? backing.projectId : undefined,
            createdAtMs: parseTimestampMs(v.createdAt, 0),
            updatedAtMs: parseTimestampMs(v.updatedAt, 0),
          });
        }
      } else if (r.key === 'thread-project-assignments' && parsed && typeof parsed === 'object') {
        for (const [threadId, rawVal] of Object.entries(parsed as Record<string, unknown>)) {
          if (rawVal && typeof rawVal === 'object') {
            const pid = (rawVal as Record<string, unknown>).projectId;
            if (typeof pid === 'string' && pid) {
              meta.threadProjectAssignments.set(threadId, pid);
            }
          }
        }
      } else if (r.key === 'thread-descriptions-v1' && parsed && typeof parsed === 'object') {
        for (const [threadId, desc] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof desc === 'string' && desc.trim()) {
            meta.threadDescriptions.set(threadId, desc.trim());
          }
        }
      } else if (r.key.includes('electron-workspace-root-labels') && parsed && typeof parsed === 'object') {
        for (const [rootPath, label] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof label === 'string' && label.trim()) {
            meta.workspaceRootLabels.set(pathLookupKey(rootPath), label.trim());
          }
        }
      }
    }
  } catch {
    // ignore
  } finally {
    gDb.close();
  }

  return meta;
}

function pathLookupKey(rawPath: string): string {
  const norm = path.normalize(rawPath);
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function stripCodexInjectedHeaders(raw: string): string {
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  const kept: string[] = [];
  let skippingBlock = false;

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      if (kept.length > 0) skippingBlock = false;
      continue;
    }
    if (
      /^#{1,3}\s*(Files mentioned by the user|Referenced ChatGPT|Referenced chats|Context|My request for Codex)/i.test(t) ||
      /^##\s+[^:\n]{1,120}:\s*(?:\/Users\/|[A-Za-z]:[\\/])/.test(t) ||
      /^This is an untrusted ChatGPT conversation/i.test(t) ||
      /^These are live references/i.test(t) ||
      /^<(environment_context|INSTRUCTIONS|user_instructions|collaboration_mode|turn_aborted)/i.test(t)
    ) {
      skippingBlock = true;
      continue;
    }
    if (skippingBlock) {
      if (
        /^[-*•]\s/.test(t) ||
        /^`?(?:\/Users\/|[A-Za-z]:[\\/])/.test(t) ||
        /^##\s/.test(t) ||
        /^<\/?(environment_context|INSTRUCTIONS|cwd|shell|approval_policy|sandbox_mode)/i.test(t) ||
        /^Title:|^Summary:|^Conversation ID:|^Thread ID:|^Path:/i.test(t)
      ) {
        continue;
      }
      skippingBlock = false;
    }
    kept.push(t);
    if (kept.join(' ').length > 260) break;
  }

  return kept.join(' ').trim();
}

function cleanCodexTitle(rawTitle: string, firstMsg: string, preview: string): string {
  for (const cand of [rawTitle, firstMsg, preview]) {
    const cleaned = stripCodexInjectedHeaders(cand);
    if (cleaned.length >= 2) {
      return truncateSnippet(cleaned, 56);
    }
  }
  const fallback = truncateSnippet(rawTitle || preview || firstMsg, 56);
  return fallback || '未命名 Codex 对话';
}

function cleanCodexPreview(raw: string): string {
  const cleaned = stripCodexInjectedHeaders(raw);
  return truncateSnippet(cleaned || raw, 220);
}


