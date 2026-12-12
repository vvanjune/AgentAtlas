import fs from 'node:fs';
import path from 'node:path';
import {
  DELIVERABLE_CATEGORIES,
  classifyFile,
  computeUnifiedProjectKey,
  getAgentDataDir,
  normalizeFilePath,
  shouldIgnoreArtifactPath,
  stableId,
  truncateSnippet,
  type AgentSyncStats,
} from '@agent-atlas/core';
import type { AgentAdapter, SyncContext } from './base.js';
import {
  extractPathsFromCommand,
  extractPathsFromText,
  extractScriptOutputPathsFromSource,
  scanTimeWindowDeliverables,
} from './extractors/artifact-extractor.js';
import { openExternalSqliteReadOnly, parseTimestampMs } from './sqlite-ro.js';

export interface AntigravityAdapterOptions {
  antigravityDir?: string;
}

export class AntigravityAdapter implements AgentAdapter {
  public readonly agentType = 'antigravity' as const;
  private readonly agyDir: string;

  constructor(options?: AntigravityAdapterOptions) {
    this.agyDir = options?.antigravityDir ?? getAgentDataDir('antigravity');
  }

  async detect(): Promise<{ available: boolean; dataDir: string; reason?: string }> {
    const dbPath = path.join(this.agyDir, 'conversation_summaries.db');
    if (fs.existsSync(dbPath) || fs.existsSync(path.join(this.agyDir, 'brain'))) {
      return { available: true, dataDir: this.agyDir };
    }
    return { available: false, dataDir: this.agyDir, reason: `未找到 ${dbPath}` };
  }

  async sync(ctx: SyncContext): Promise<AgentSyncStats> {
    const started = Date.now();
    const stats: AgentSyncStats = {
      agentType: 'antigravity',
      available: false,
      projectsIndexed: 0,
      sessionsIndexed: 0,
      artifactsIndexed: 0,
      eventsIndexed: 0,
      durationMs: 0,
    };

    const dbPath = path.join(this.agyDir, 'conversation_summaries.db');
    const brainRoot = path.join(this.agyDir, 'brain');
    const summaryDb = openExternalSqliteReadOnly(dbPath);
    if (!summaryDb && !fs.existsSync(brainRoot)) {
      stats.error = `无法访问 Antigravity 目录 ${this.agyDir}`;
      stats.durationMs = Date.now() - started;
      return stats;
    }

    stats.available = true;

    try {
      const parentMap = new Map<string, string>();
      const conversations: Array<{
        convId: string;
        sessionId: string;
        title: string;
        preview: string;
        workspaceDir: string;
        projectIdRaw: string;
        updatedAtMs: number;
      }> = [];

      if (summaryDb) {
        try {
          const pRows = summaryDb
            .prepare('SELECT conversation_id, parent_id FROM conversation_parents')
            .all() as Array<{ conversation_id: string; parent_id: string }>;
          for (const r of pRows) {
            parentMap.set(r.conversation_id, stableId('sess', 'antigravity', r.parent_id));
          }
        } catch {
          // Optional
        }

        const rows = summaryDb
          .prepare(
            `SELECT conversation_id, title, preview, last_modified_time, workspace_uris,
                    project_id, parent_conversation_id, agent_name
             FROM conversation_summaries
             ORDER BY last_modified_time DESC`
          )
          .all() as Array<Record<string, unknown>>;

        const projCache = new Map<string, string>();

        ctx.db.runInTransaction(() => {
          for (const r of rows) {
            const convId = String(r.conversation_id);
            const sessionId = stableId('sess', 'antigravity', convId);
            const updatedAtMs = parseTimestampMs(r.last_modified_time, started);
            const workspaceDir = parseFirstWorkspaceUri(String(r.workspace_uris ?? ''));
            const projectIdRaw = String(r.project_id ?? '');

            const projKeyBase =
              workspaceDir ||
              (projectIdRaw && projectIdRaw !== 'outside-of-project' ? projectIdRaw : path.join(this.agyDir, 'scratch'));
            const unified = computeUnifiedProjectKey(projKeyBase);
            let projId = projCache.get(unified.unifiedKey);
            if (!projId) {
              projId = stableId('proj', 'antigravity', unified.unifiedKey);
              projCache.set(unified.unifiedKey, projId);
              if (ctx.db.upsertProject({
                id: projId,
                agentType: 'antigravity',
                externalId: unified.unifiedKey,
                name: workspaceDir ? unified.displayName : 'Antigravity 独立会话',
                rootPath: unified.rootPath,
                unifiedKey: unified.unifiedKey,
                createdAtMs: updatedAtMs,
                updatedAtMs,
              })) {
                stats.projectsIndexed++;
              }
            }

            const parentSessionId =
              (r.parent_conversation_id ? stableId('sess', 'antigravity', String(r.parent_conversation_id)) : null) ??
              parentMap.get(convId) ??
              null;

            const title =
              String(r.title ?? '').trim() ||
              truncateSnippet(String(r.preview ?? ''), 64) ||
              `Antigravity ${convId.slice(0, 8)}`;

            stats.scannedSessions = (stats.scannedSessions ?? 0) + 1;
            if (ctx.db.upsertSession({
              id: sessionId,
              agentType: 'antigravity',
              externalId: convId,
              projectId: projId,
              parentSessionId,
              title,
              preview: truncateSnippet(String(r.preview ?? ''), 200),
              cwd: workspaceDir,
              model: String(r.agent_name ?? 'Antigravity'),
              archived: false,
              createdAtMs: updatedAtMs,
              updatedAtMs,
            })) {
              stats.sessionsIndexed++;
            }

            conversations.push({
              convId,
              sessionId,
              title,
              preview: String(r.preview ?? ''),
              workspaceDir,
              projectIdRaw,
              updatedAtMs,
            });
          }
        });
      }

      ctx.onProgress?.({
        phase: 'scanning',
        agentType: 'antigravity',
        message: `Antigravity 扫描 ${conversations.length} 条对话与 Brain 产出`,
        processed: 0,
        total: conversations.length,
      });

      let processed = 0;
      for (const conv of conversations) {
        const convBrainDir = path.join(brainRoot, conv.convId);
        const transcriptPath = path.join(convBrainDir, '.system_generated', 'logs', 'transcript.jsonl');

        let latestSourceMtime = conv.updatedAtMs;
        if (fs.existsSync(transcriptPath)) {
          try {
            latestSourceMtime = Math.max(latestSourceMtime, Math.floor(fs.statSync(transcriptPath).mtimeMs));
          } catch {
            // ignore
          }
        }

        const wmKey = `agy:conv:${conv.convId}`;
        const prevWm = ctx.forceFull ? 0 : Number(ctx.db.getWatermark(wmKey) ?? 0);

        if (prevWm < latestSourceMtime || ctx.forceFull) {
          ctx.db.runInTransaction(() => {
            // 1. Scan brain/<convId> user-facing artifacts & scratch outputs
            if (fs.existsSync(convBrainDir)) {
              this.scanBrainArtifacts(ctx, convBrainDir, conv);
            }
            // 2. Parse transcript.jsonl for external file writes, edits, reads, commands & prompts
            if (fs.existsSync(transcriptPath)) {
              this.parseTranscript(ctx, transcriptPath, conv);
            }
            ctx.db.setWatermark(wmKey, String(latestSourceMtime));
          });
        }

        processed++;
        ctx.onProgress?.({
          phase: 'scanning',
          agentType: 'antigravity',
          message: `Antigravity 同步中 (${processed}/${conversations.length})`,
          processed,
          total: conversations.length,
        });
      }
    } finally {
      summaryDb?.close();
    }

    stats.durationMs = Date.now() - started;
    return stats;
  }

  private scanBrainArtifacts(
    ctx: SyncContext,
    brainDir: string,
    conv: { sessionId: string; title: string; preview: string; updatedAtMs: number }
  ): void {
    const walk = (dir: string, depth: number) => {
      if (depth > 3) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (entry.name === '.system_generated' || entry.name === 'browser_sandbox') continue;
        const fullPath = path.join(dir, entry.name);
        if (shouldIgnoreArtifactPath(fullPath)) continue;

        if (entry.isDirectory()) {
          walk(fullPath, depth + 1);
        } else if (entry.isFile()) {
          let mtimeMs = conv.updatedAtMs;
          try {
            mtimeMs = Math.floor(fs.statSync(fullPath).mtimeMs);
          } catch {
            continue;
          }
          ctx.recordArtifact({
            rawPath: fullPath,
            sessionId: conv.sessionId,
            agentType: 'antigravity',
            eventType: 'created',
            extractionTier: 'tier1_explicit',
            confidence: 1.0,
            promptSnippet: conv.title || conv.preview,
            agentSummary: 'Antigravity 对话产出 Artifact',
            occurredAtMs: mtimeMs,
            eventDiscriminator: `agy_brain_${path.relative(brainDir, fullPath)}`,
          });
        }
      }
    };
    walk(brainDir, 0);
  }

  private parseTranscript(
    ctx: SyncContext,
    transcriptPath: string,
    conv: { sessionId: string; title: string; workspaceDir: string; updatedAtMs: number }
  ): void {
    let content: string;
    try {
      const st = fs.statSync(transcriptPath);
      if (st.size > 25 * 1024 * 1024) return;
      content = fs.readFileSync(transcriptPath, 'utf8');
    } catch {
      return;
    }

    const lines = content.split('\n');
    let lastPrompt = conv.title;
    let firstTs = conv.updatedAtMs;
    let lastTs = conv.updatedAtMs;
    let hadCommand = false;
    const scripts: Array<{ artId: string; path: string }> = [];
    const userInputPaths = new Set<string>();
    const explicitlyProducedPaths = new Set<string>();

    // Find true session start timestamp from the earliest step in transcript
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx].trim();
      if (!line) continue;
      try {
        const s0 = JSON.parse(line) as Record<string, unknown>;
        if (s0.created_at) {
          firstTs = Math.min(firstTs, parseTimestampMs(s0.created_at, conv.updatedAtMs));
          break;
        }
      } catch {
        continue;
      }
    }

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx].trim();
      if (!line) continue;
      let step: Record<string, unknown>;
      try {
        step = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const ts = parseTimestampMs(step.created_at, conv.updatedAtMs);
      if (idx === 0) firstTs = ts;
      lastTs = Math.max(lastTs, ts);

      const stepType = String(step.type ?? '');
      if (stepType === 'USER_INPUT') {
        const text = typeof step.content === 'string' ? step.content : '';
        if (text.trim()) {
          lastPrompt = text.trim();
          for (const p of extractPathsFromText(text, conv.workspaceDir, false)) {
            userInputPaths.add(p);
          }
        }
      } else if (stepType === 'PLANNER_RESPONSE') {
        const summary = typeof step.content === 'string' ? step.content : '';
        const toolCalls = Array.isArray(step.tool_calls) ? (step.tool_calls as Array<Record<string, unknown>>) : [];

        for (let tcIdx = 0; tcIdx < toolCalls.length; tcIdx++) {
          const tc = toolCalls[tcIdx];
          const name = String(tc.name ?? '');
          const args = (tc.args ?? tc.arguments ?? {}) as Record<string, unknown>;

          if (name === 'write_file' || name === 'edit_file') {
            const p = typeof args.Path === 'string' ? args.Path : '';
            if (!p) continue;
            const artId = ctx.recordArtifact({
              rawPath: p,
              baseCwd: conv.workspaceDir,
              sessionId: conv.sessionId,
              agentType: 'antigravity',
              eventType: name === 'write_file' ? 'created' : 'modified',
              extractionTier: 'tier1_explicit',
              confidence: 1.0,
              promptSnippet: lastPrompt,
              agentSummary: summary,
              occurredAtMs: ts,
              eventDiscriminator: `agy_tc_${idx}_${tcIdx}`,
            });
            if (artId) {
              explicitlyProducedPaths.add(path.isAbsolute(p) ? p : path.resolve(conv.workspaceDir || '', p));
              scripts.push({ artId, path: p });
              const srcText = String(args.Content ?? args.Replacement ?? '');
              for (const outPath of extractScriptOutputPathsFromSource(srcText, p, conv.workspaceDir)) {
                const outId = ctx.recordArtifact({
                  rawPath: outPath,
                  baseCwd: conv.workspaceDir,
                  sessionId: conv.sessionId,
                  agentType: 'antigravity',
                  eventType: 'command_output',
                  extractionTier: 'tier3_command',
                  confidence: 0.8,
                  promptSnippet: lastPrompt,
                  commandSnippet: `Script output from ${path.basename(p)}`,
                  occurredAtMs: ts,
                  sessionCreatedAtMs: firstTs,
                  eventDiscriminator: `agy_sc_${idx}_${path.basename(outPath)}`,
                });
                if (outId) {
                  ctx.db.upsertLineage({
                    sourceArtifactId: artId,
                    targetArtifactId: outId,
                    sessionId: conv.sessionId,
                    relationType: 'script_output',
                  });
                }
              }
            }
          } else if (name === 'read_file') {
            const p = typeof args.Path === 'string' ? args.Path : '';
            if (p && DELIVERABLE_CATEGORIES.has(classifyFile(p).category)) {
              ctx.recordArtifact({
                rawPath: p,
                baseCwd: conv.workspaceDir,
                sessionId: conv.sessionId,
                agentType: 'antigravity',
                eventType: 'viewed',
                extractionTier: 'tier2_tool_ref',
                confidence: 0.85,
                promptSnippet: lastPrompt,
                agentSummary: summary,
                occurredAtMs: ts,
                eventDiscriminator: `agy_read_${idx}_${tcIdx}`,
              });
            }
          } else if (name === 'run_command') {
            hadCommand = true;
            const cmd = typeof args.CommandLine === 'string' ? args.CommandLine : '';
            const extracted = extractPathsFromCommand(cmd, '', conv.workspaceDir);
            for (const p of extracted) {
              const outId = ctx.recordArtifact({
                rawPath: p,
                baseCwd: conv.workspaceDir,
                sessionId: conv.sessionId,
                agentType: 'antigravity',
                eventType: 'command_output',
                extractionTier: 'tier3_command',
                confidence: 0.78,
                promptSnippet: lastPrompt,
                agentSummary: summary,
                commandSnippet: cmd,
                occurredAtMs: ts,
                sessionCreatedAtMs: firstTs,
                eventDiscriminator: `agy_cmd_${idx}_${tcIdx}_${path.basename(p)}`,
              });
              if (outId && scripts.length > 0) {
                ctx.db.upsertLineage({
                  sourceArtifactId: scripts[scripts.length - 1].artId,
                  targetArtifactId: outId,
                  sessionId: conv.sessionId,
                  relationType: 'script_output',
                });
              }
            }
          }
        }

        if (summary) {
          for (const p of extractPathsFromText(summary, conv.workspaceDir, true)) {
            const isUserSuppliedInput = userInputPaths.has(p) && !explicitlyProducedPaths.has(p);
            ctx.recordArtifact({
              rawPath: p,
              baseCwd: conv.workspaceDir,
              sessionId: conv.sessionId,
              agentType: 'antigravity',
              eventType: isUserSuppliedInput ? 'viewed' : 'referenced',
              extractionTier: 'tier2_tool_ref',
              confidence: isUserSuppliedInput ? 0.55 : 0.85,
              reasonCode: isUserSuppliedInput ? 'user_supplied' : '',
              promptSnippet: lastPrompt,
              agentSummary: summary,
              occurredAtMs: ts,
              sessionCreatedAtMs: firstTs,
              eventDiscriminator: `agy_ref_${idx}_${path.basename(p)}`,
            });
          }
        }
      }
    }

    if (hadCommand && conv.workspaceDir) {
      for (const p of scanTimeWindowDeliverables(conv.workspaceDir, firstTs, lastTs, 2)) {
        ctx.recordArtifact({
          rawPath: p,
          baseCwd: conv.workspaceDir,
          sessionId: conv.sessionId,
          agentType: 'antigravity',
          eventType: 'command_output',
          extractionTier: 'tier4_timewindow',
          confidence: 0.62,
          promptSnippet: lastPrompt,
          occurredAtMs: lastTs,
          eventDiscriminator: `agy_tw_${path.basename(p)}`,
        });
      }
    }
  }
}

function parseFirstWorkspaceUri(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed) as unknown[];
      if (arr.length > 0 && typeof arr[0] === 'string') {
        return normalizeFilePath(arr[0]) ?? '';
      }
    } catch {
      // fallthrough
    }
  }
  const first = trimmed.split(/[\n,]/)[0]?.trim() ?? '';
  return normalizeFilePath(first) ?? '';
}
