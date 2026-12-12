import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeUnifiedProjectKey,
  getAgentDataDir,
  isPathWithin,
  normalizeFilePath,
  stableId,
  truncateSnippet,
  type AgentSyncStats,
  type SessionRecord,
} from '@agent-atlas/core';
import type { AgentAdapter, SyncContext } from './base.js';
import {
  extractPathsFromCommand,
  extractPathsFromText,
  extractScriptOutputPathsFromSource,
  scanTimeWindowDeliverables,
} from './extractors/artifact-extractor.js';
import { openExternalSqliteReadOnly, parseTimestampMs } from './sqlite-ro.js';

export interface WorkBuddyAdapterOptions {
  workbuddyDir?: string;
  workbuddyWorkspaceDir?: string;
}

type WorkBuddySession = SessionRecord & { sourceTitle: string };
const UNTITLED_CHAT = '未命名 WorkBuddy 对话';

const FILE_WRITE_TOOL_HINTS = ['write', 'edit', 'create', 'patch', 'save', 'replace', 'multiedit', 'notebook'];
const COMMAND_TOOL_HINTS = ['bash', 'shell', 'command', 'exec', 'terminal', 'run'];

export class WorkBuddyAdapter implements AgentAdapter {
  public readonly agentType = 'workbuddy' as const;
  private readonly wbDir: string;
  private readonly wbWorkDir: string;

  constructor(options?: WorkBuddyAdapterOptions) {
    this.wbDir = options?.workbuddyDir ?? getAgentDataDir('workbuddy');
    this.wbWorkDir = options?.workbuddyWorkspaceDir ?? path.join(os.homedir(), 'WorkBuddy');
  }

  async detect(): Promise<{ available: boolean; dataDir: string; reason?: string }> {
    const dbPath = path.join(this.wbDir, 'workbuddy.db');
    if (fs.existsSync(dbPath) || fs.existsSync(path.join(this.wbDir, 'artifact-index'))) {
      return { available: true, dataDir: this.wbDir };
    }
    return { available: false, dataDir: this.wbDir, reason: `未找到 ${dbPath}` };
  }

  async sync(ctx: SyncContext): Promise<AgentSyncStats> {
    const started = Date.now();
    const stats: AgentSyncStats = {
      agentType: 'workbuddy',
      available: false,
      projectsIndexed: 0,
      sessionsIndexed: 0,
      artifactsIndexed: 0,
      eventsIndexed: 0,
      durationMs: 0,
    };

    const dbPath = path.join(this.wbDir, 'workbuddy.db');
    const wbDb = openExternalSqliteReadOnly(dbPath);
    if (!wbDb && !fs.existsSync(path.join(this.wbDir, 'artifact-index'))) {
      stats.error = `无法访问 WorkBuddy 数据目录 ${this.wbDir}`;
      stats.durationMs = Date.now() - started;
      return stats;
    }

    stats.available = true;
    const sessionMetaMap = new Map<string, WorkBuddySession>();
    const beforeSync = ctx.db.db.prepare("SELECT id, title FROM sessions WHERE agent_type = 'workbuddy'")
      .all() as Array<{ id: string; title: string }>;
    const previousTitles = new Map(beforeSync.map(row => [row.id, row.title]));

    try {
      // 1. Load spaces & sessions from workbuddy.db
      if (wbDb) {
        const spaceProjectMap = new Map<string, string>();
        try {
          const spaces = wbDb
            .prepare('SELECT id, name, primary_folder_path, create_folder_path, created_at, updated_at FROM spaces')
            .all() as Array<Record<string, unknown>>;

          ctx.db.runInTransaction(() => {
            for (const sp of spaces) {
              const extId = String(sp.id);
              const root = String(sp.primary_folder_path || sp.create_folder_path || '');
              const unified = computeUnifiedProjectKey(root);
              const localId = stableId('proj', 'workbuddy', 'space', extId);
              spaceProjectMap.set(extId, localId);
              if (ctx.db.upsertProject({
                id: localId,
                agentType: 'workbuddy',
                externalId: extId,
                name: String(sp.name || unified.displayName || 'WorkBuddy Space'),
                rootPath: unified.rootPath,
                unifiedKey: unified.unifiedKey,
                createdAtMs: parseTimestampMs(sp.created_at, started),
                updatedAtMs: parseTimestampMs(sp.updated_at, started),
              })) {
                stats.projectsIndexed++;
              }
            }
          });
        } catch {
          // Optional
        }

        const sessRows = wbDb
          .prepare(
            `SELECT id, cwd, title, custom_title, model, space_id, created_at, updated_at, last_activity_at, deleted_at
             FROM sessions
             ORDER BY updated_at DESC`
          )
          .all() as Array<Record<string, unknown>>;

        const cwdProjCache = new Map<string, string>();

        ctx.db.runInTransaction(() => {
          for (const r of sessRows) {
            const extId = String(r.id);
            const sessionId = stableId('sess', 'workbuddy', extId);
            const cwd = String(r.cwd ?? '');
            const createdAtMs = parseTimestampMs(r.created_at, started);
            const updatedAtMs = parseTimestampMs(r.last_activity_at ?? r.updated_at, createdAtMs);

            let projectId = r.space_id ? (spaceProjectMap.get(String(r.space_id)) ?? null) : null;
            if (!projectId && cwd) {
              const unified = computeUnifiedProjectKey(cwd);
              projectId = cwdProjCache.get(unified.unifiedKey) ?? null;
              if (!projectId) {
                projectId = stableId('proj', 'workbuddy', 'cwd', unified.unifiedKey);
                cwdProjCache.set(unified.unifiedKey, projectId);
                if (ctx.db.upsertProject({
                  id: projectId,
                  agentType: 'workbuddy',
                  externalId: unified.unifiedKey,
                  name: unified.displayName,
                  rootPath: unified.rootPath,
                  unifiedKey: unified.unifiedKey,
                  createdAtMs,
                  updatedAtMs,
                })) {
                  stats.projectsIndexed++;
                }
              }
            }

            const sourceTitle = cleanChatTitle(r.custom_title) || cleanChatTitle(r.title);
            const previous = ctx.db.getSessionById(sessionId);
            const record: WorkBuddySession = {
              id: sessionId,
              agentType: 'workbuddy',
              externalId: extId,
              projectId,
              parentSessionId: null,
              sourceTitle,
              title: sourceTitle || retainedChatTitle(previous, cwd) || UNTITLED_CHAT,
              preview: previous?.preview ?? '',
              cwd,
              model: String(r.model ?? ''),
              archived: Boolean(r.deleted_at),
              createdAtMs,
              updatedAtMs,
            };
            stats.scannedSessions = (stats.scannedSessions ?? 0) + 1;
            if (ctx.db.upsertSession(record)) {
              stats.sessionsIndexed++;
            }

            sessionMetaMap.set(extId, record);
          }
        });
      }

      // 2. Sync first-class ~/.workbuddy/artifact-index/*.json
      this.syncArtifactIndices(ctx, sessionMetaMap, stats);

      // 3. Sync ~/.workbuddy/changes-index/*.json
      this.syncChangesIndices(ctx, sessionMetaMap, stats);

      // 4. Incrementally parse ~/.workbuddy/projects/*/*.jsonl for prompt context & command/tool outputs
      this.syncProjectJsonls(ctx, sessionMetaMap, stats);

      const artifactIds = new Set<string>();
      const artifactsBySession = ctx.db.db.prepare('SELECT DISTINCT artifact_id FROM artifact_events WHERE session_id = ?');
      for (const session of sessionMetaMap.values()) {
        if (!previousTitles.has(session.id) || previousTitles.get(session.id) === session.title) continue;
        for (const row of artifactsBySession.all(session.id)) artifactIds.add(String(row.artifact_id));
      }
      if (artifactIds.size) ctx.db.rebuildSearchIndex(Array.from(artifactIds));
    } finally {
      wbDb?.close();
    }

    stats.durationMs = Date.now() - started;
    return stats;
  }

  private ensureSession(
    ctx: SyncContext,
    extId: string,
    sessionMetaMap: Map<string, WorkBuddySession>,
    fallbackCwd: string,
    ts: number,
    stats: AgentSyncStats
  ): WorkBuddySession {
    const existing = sessionMetaMap.get(extId);
    if (existing) return existing;

    const sessionId = stableId('sess', 'workbuddy', extId);
    const unified = computeUnifiedProjectKey(fallbackCwd || this.wbWorkDir);
    const projId = stableId('proj', 'workbuddy', 'cwd', unified.unifiedKey);
    if (ctx.db.upsertProject({
      id: projId,
      agentType: 'workbuddy',
      externalId: unified.unifiedKey,
      name: unified.displayName,
      rootPath: unified.rootPath,
      unifiedKey: unified.unifiedKey,
      createdAtMs: ts,
      updatedAtMs: ts,
    })) {
      stats.projectsIndexed++;
    }
    const previous = ctx.db.getSessionById(sessionId);
    const meta: WorkBuddySession = {
      id: sessionId,
      agentType: 'workbuddy',
      externalId: extId,
      projectId: projId,
      parentSessionId: null,
      sourceTitle: '',
      title: retainedChatTitle(previous, fallbackCwd) || UNTITLED_CHAT,
      preview: previous?.preview ?? '',
      cwd: fallbackCwd,
      model: '',
      archived: false,
      createdAtMs: ts,
      updatedAtMs: ts,
    };
    if (ctx.db.upsertSession(meta)) {
      stats.sessionsIndexed++;
    }
    sessionMetaMap.set(extId, meta);
    return meta;
  }

  private syncArtifactIndices(
    ctx: SyncContext,
    sessionMetaMap: Map<string, WorkBuddySession>,
    stats: AgentSyncStats
  ): void {
    const dir = path.join(this.wbDir, 'artifact-index');
    if (!fs.existsSync(dir)) return;

    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    ctx.onProgress?.({
      phase: 'scanning',
      agentType: 'workbuddy',
      message: `WorkBuddy 扫描 artifact-index (${files.length} 个会话)`,
      processed: 0,
      total: files.length,
    });

    ctx.db.runInTransaction(() => {
      for (const file of files) {
        const fullPath = path.join(dir, file);
        let mtimeMs = 0;
        try {
          mtimeMs = Math.floor(fs.statSync(fullPath).mtimeMs);
        } catch {
          continue;
        }

        const wmKey = `wb:artidx:${file}`;
        if (!ctx.forceFull && Number(ctx.db.getWatermark(wmKey) ?? 0) >= mtimeMs) continue;

        let data: { artifacts?: Array<Record<string, unknown>> };
        try {
          data = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as { artifacts?: Array<Record<string, unknown>> };
        } catch {
          continue;
        }

        const extSessionId = file.replace(/\.json$/, '');
        const list = Array.isArray(data.artifacts) ? data.artifacts : [];
        if (list.length === 0) {
          ctx.db.setWatermark(wmKey, String(mtimeMs));
          continue;
        }

        const firstUri = String(list[0]?.uri ?? '');
        const firstFile = normalizeFilePath(firstUri);
        const fallbackCwd = firstFile ? path.dirname(firstFile) : '';
        const sess = this.ensureSession(ctx, extSessionId, sessionMetaMap, fallbackCwd, mtimeMs, stats);

        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const uri = String(item.uri ?? item.path ?? '');
          if (!uri) continue;
          const ts = parseTimestampMs(item.updatedAt ?? item.createdAt, mtimeMs);
          ctx.recordArtifact({
            rawPath: uri,
            baseCwd: sess.cwd,
            sessionId: sess.id,
            agentType: 'workbuddy',
            eventType: 'created',
            extractionTier: 'tier1_explicit',
            confidence: 1.0,
            promptSnippet: sess.title,
            agentSummary: String(item.title ?? item.name ?? ''),
            occurredAtMs: ts,
            eventDiscriminator: `wb_art_${i}_${String(item.name ?? '')}`,
          });
        }

        ctx.db.setWatermark(wmKey, String(mtimeMs));
      }
    });
  }

  private syncChangesIndices(
    ctx: SyncContext,
    sessionMetaMap: Map<string, WorkBuddySession>,
    stats: AgentSyncStats
  ): void {
    const dir = path.join(this.wbDir, 'changes-index');
    if (!fs.existsSync(dir)) return;

    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    ctx.db.runInTransaction(() => {
      for (const file of files) {
        const fullPath = path.join(dir, file);
        let mtimeMs = 0;
        try {
          mtimeMs = Math.floor(fs.statSync(fullPath).mtimeMs);
        } catch {
          continue;
        }

        const wmKey = `wb:chgidx:${file}`;
        if (!ctx.forceFull && Number(ctx.db.getWatermark(wmKey) ?? 0) >= mtimeMs) continue;

        let data: { changes?: Array<Record<string, unknown>> };
        try {
          data = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as { changes?: Array<Record<string, unknown>> };
        } catch {
          continue;
        }

        const extSessionId = file.replace(/\.json$/, '');
        const changes = Array.isArray(data.changes) ? data.changes : [];
        if (changes.length === 0) {
          ctx.db.setWatermark(wmKey, String(mtimeMs));
          continue;
        }

        const sess = this.ensureSession(ctx, extSessionId, sessionMetaMap, '', mtimeMs, stats);
        for (const ch of changes) {
          const summary = String(ch.summary ?? '');
          const ts = parseTimestampMs(ch.createdAt, mtimeMs);
          const changedFiles = Array.isArray(ch.files) ? ch.files : [];
          for (let j = 0; j < changedFiles.length; j++) {
            const fEntry = changedFiles[j];
            const rawPath =
              typeof fEntry === 'string'
                ? fEntry
                : fEntry && typeof fEntry === 'object'
                  ? String((fEntry as Record<string, unknown>).path ?? (fEntry as Record<string, unknown>).filePath ?? '')
                  : '';
            if (!rawPath) continue;
            ctx.recordArtifact({
              rawPath,
              baseCwd: sess.cwd,
              sessionId: sess.id,
              agentType: 'workbuddy',
              eventType: 'modified',
              extractionTier: 'tier1_explicit',
              confidence: 1.0,
              promptSnippet: sess.title,
              agentSummary: summary,
              occurredAtMs: ts,
              eventDiscriminator: `wb_chg_${String(ch.id ?? j)}_${path.basename(rawPath)}`,
            });
          }
        }
        ctx.db.setWatermark(wmKey, String(mtimeMs));
      }
    });
  }

  private syncProjectJsonls(
    ctx: SyncContext,
    sessionMetaMap: Map<string, WorkBuddySession>,
    stats: AgentSyncStats
  ): void {
    const projectsDir = path.join(this.wbDir, 'projects');
    if (!fs.existsSync(projectsDir)) return;

    const jsonlFiles: string[] = [];
    try {
      for (const projEntry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
        if (!projEntry.isDirectory()) continue;
        const pDir = path.join(projectsDir, projEntry.name);
        for (const f of fs.readdirSync(pDir)) {
          if (f.endsWith('.jsonl')) jsonlFiles.push(path.join(pDir, f));
        }
      }
    } catch {
      return;
    }

    const toParse: Array<{ filePath: string; mtimeMs: number; extSessionId: string }> = [];
    for (const fp of jsonlFiles) {
      try {
        const st = fs.statSync(fp);
        if (!st.isFile() || st.size > 20 * 1024 * 1024) continue;
        const mtimeMs = Math.floor(st.mtimeMs);
        const wmKey = `wb:jsonl:v2:${fp}`;
        if (!ctx.forceFull && Number(ctx.db.getWatermark(wmKey) ?? 0) >= mtimeMs) continue;
        toParse.push({ filePath: fp, mtimeMs, extSessionId: path.basename(fp, '.jsonl') });
      } catch {
        continue;
      }
    }

    const total = toParse.length;
    ctx.onProgress?.({
      phase: 'scanning',
      agentType: 'workbuddy',
      message: `WorkBuddy 增量解析 ${total} 个对话轨迹（总计 ${jsonlFiles.length} 个）`,
      processed: 0,
      total,
    });

    const BATCH = 20;
    let processed = 0;

    for (let i = 0; i < toParse.length; i += BATCH) {
      const batch = toParse.slice(i, i + BATCH);
      ctx.db.runInTransaction(() => {
        for (const item of batch) {
          this.parseSingleWorkBuddyJsonl(ctx, item.filePath, item.extSessionId, item.mtimeMs, sessionMetaMap, stats);
          ctx.db.setWatermark(`wb:jsonl:v2:${item.filePath}`, String(item.mtimeMs));
          processed++;
        }
      });

      ctx.onProgress?.({
        phase: 'scanning',
        agentType: 'workbuddy',
        message: `WorkBuddy 轨迹同步中 (${processed}/${total})`,
        processed,
        total,
      });
    }
  }

  private parseSingleWorkBuddyJsonl(
    ctx: SyncContext,
    filePath: string,
    extSessionId: string,
    mtimeMs: number,
    sessionMetaMap: Map<string, WorkBuddySession>,
    stats: AgentSyncStats
  ): void {
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      return;
    }

    const lines = content.split('\n');
    let sess = sessionMetaMap.get(extSessionId);
    let cwd = sess?.cwd || '';
    let lastPrompt = '';
    let firstPrompt = '';
    let aiTitle = '';
    let lastAssistantSummary = '';
    let firstTs = mtimeMs;
    let lastTs = mtimeMs;
    let hadCommand = false;

    const callMap = new Map<string, { name: string; args: Record<string, unknown>; ts: number; prompt: string; cwd: string }>();
    const sessionScripts: Array<{ artId: string; path: string }> = [];
    const userInputPaths = new Set<string>();
    const explicitlyProducedPaths = new Set<string>();

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx].trim();
      if (!line) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (typeof obj.cwd === 'string' && obj.cwd && !cwd) {
        cwd = obj.cwd;
      }
      const ts = parseTimestampMs(obj.timestamp, mtimeMs);
      if (idx === 0) firstTs = ts;
      lastTs = Math.max(lastTs, ts);

      if (!sess) {
        sess = this.ensureSession(ctx, extSessionId, sessionMetaMap, cwd, ts, stats);
      }

      const type = String(obj.type ?? '');
      if (type === 'ai-title') {
        aiTitle = cleanChatTitle(obj.aiTitle) || aiTitle;
      } else if (type === 'message') {
        const role = String(obj.role ?? '');
        const text = extractTextContent(obj.content);
        if (role === 'user' && text) {
          lastPrompt = text;
          firstPrompt ||= cleanChatTitle(text);
          for (const p of extractPathsFromText(text, cwd || sess.cwd, false)) {
            userInputPaths.add(p);
          }
        } else if (role === 'assistant' && text) {
          lastAssistantSummary = text;
          const refs = extractPathsFromText(text, cwd || sess.cwd, true);
          for (const p of refs) {
            const isUserSuppliedInput = userInputPaths.has(p) && !explicitlyProducedPaths.has(p);
            ctx.recordArtifact({
              rawPath: p,
              baseCwd: cwd || sess.cwd,
              sessionId: sess.id,
              agentType: 'workbuddy',
              eventType: isUserSuppliedInput ? 'viewed' : 'referenced',
              extractionTier: 'tier2_tool_ref',
              confidence: isUserSuppliedInput ? 0.55 : 0.85,
              reasonCode: isUserSuppliedInput ? 'user_supplied' : '',
              promptSnippet: lastPrompt || sess.title,
              agentSummary: text,
              occurredAtMs: ts,
              sessionCreatedAtMs: Math.min(sess.createdAtMs, firstTs),
              eventDiscriminator: `wb_msg_${idx}_${path.basename(p)}`,
            });
          }
        }
      } else if (type === 'function_call') {
        const name = String(obj.name ?? '').toLowerCase();
        const callId = String(obj.callId ?? `call_${idx}`);
        let args: Record<string, unknown> = {};
        if (typeof obj.arguments === 'string') {
          try {
            args = JSON.parse(obj.arguments) as Record<string, unknown>;
          } catch {
            args = {};
          }
        } else if (obj.arguments && typeof obj.arguments === 'object') {
          args = obj.arguments as Record<string, unknown>;
        }

        const effectiveCwd = typeof obj.cwd === 'string' && obj.cwd ? obj.cwd : cwd || sess.cwd;
        callMap.set(callId, { name, args, ts, prompt: lastPrompt || sess.title, cwd: effectiveCwd });

        if (FILE_WRITE_TOOL_HINTS.some((h) => name.includes(h))) {
          const targetPath = pickPathArg(args);
          if (targetPath) {
            const artId = ctx.recordArtifact({
              rawPath: targetPath,
              baseCwd: effectiveCwd,
              sessionId: sess.id,
              agentType: 'workbuddy',
              eventType: name.includes('create') || name.includes('write') ? 'created' : 'modified',
              extractionTier: 'tier1_explicit',
              confidence: 1.0,
              promptSnippet: lastPrompt || sess.title,
              agentSummary: lastAssistantSummary,
              occurredAtMs: ts,
              eventDiscriminator: `wb_fc_${callId}`,
            });
            if (artId) {
              const resolved = path.isAbsolute(targetPath) ? targetPath : path.resolve(effectiveCwd || '', targetPath);
              explicitlyProducedPaths.add(resolved);
              sessionScripts.push({ artId, path: resolved });
              const srcText = String(args.content ?? args.new_string ?? args.newText ?? args.Replacement ?? '');
              for (const outPath of extractScriptOutputPathsFromSource(srcText, resolved, effectiveCwd)) {
                const outId = ctx.recordArtifact({
                  rawPath: outPath,
                  baseCwd: effectiveCwd,
                  sessionId: sess.id,
                  agentType: 'workbuddy',
                  eventType: 'command_output',
                  extractionTier: 'tier3_command',
                  confidence: 0.8,
                  promptSnippet: lastPrompt || sess.title,
                  commandSnippet: `Script output from ${path.basename(resolved)}`,
                  occurredAtMs: ts,
                  sessionCreatedAtMs: Math.min(sess.createdAtMs, firstTs),
                  eventDiscriminator: `wb_sc_${callId}_${path.basename(outPath)}`,
                });
                if (outId) {
                  ctx.db.upsertLineage({
                    sourceArtifactId: artId,
                    targetArtifactId: outId,
                    sessionId: sess.id,
                    relationType: 'script_output',
                  });
                }
              }
            }
          }
        } else if (COMMAND_TOOL_HINTS.some((h) => name.includes(h))) {
          hadCommand = true;
        }
      } else if (type === 'function_call_result') {
        const callId = String(obj.callId ?? '');
        const call = callMap.get(callId);
        if (call && COMMAND_TOOL_HINTS.some((h) => call.name.includes(h))) {
          const command = String(call.args.command ?? call.args.cmd ?? call.args.CommandLine ?? '');
          const output = extractTextContent(obj.output);
          const extracted = extractPathsFromCommand(command, output, call.cwd);
          for (const p of extracted) {
            const outId = ctx.recordArtifact({
              rawPath: p,
              baseCwd: call.cwd,
              sessionId: sess.id,
              agentType: 'workbuddy',
              eventType: 'command_output',
              extractionTier: 'tier3_command',
              confidence: 0.78,
              promptSnippet: call.prompt,
              agentSummary: lastAssistantSummary,
              commandSnippet: command,
              occurredAtMs: ts,
              sessionCreatedAtMs: Math.min(sess.createdAtMs, firstTs),
              eventDiscriminator: `wb_cmd_${callId}_${path.basename(p)}`,
            });
            if (outId && sessionScripts.length > 0) {
              const latestScript = sessionScripts[sessionScripts.length - 1];
              ctx.db.upsertLineage({
                sourceArtifactId: latestScript.artId,
                targetArtifactId: outId,
                sessionId: sess.id,
                relationType: 'script_output',
              });
            }
          }
        }
      }
    }

    if (sess) {
      const title = sess.sourceTitle || aiTitle || truncateSnippet(firstPrompt, 60) || sess.title;
      const preview = truncateSnippet(firstPrompt, 200) || sess.preview;
      if (title !== sess.title || preview !== sess.preview) {
        sess.title = title;
        sess.preview = preview;
        ctx.db.upsertSession(sess);
      }
    }

    // Tier 4 fallback for WorkBuddy task folders
    if (sess && (hadCommand || isPathWithin(this.wbWorkDir, cwd))) {
      const effectiveCwd = cwd || sess.cwd;
      if (effectiveCwd) {
        const discovered = scanTimeWindowDeliverables(effectiveCwd, firstTs, lastTs, 2);
        for (const p of discovered) {
          ctx.recordArtifact({
            rawPath: p,
            baseCwd: effectiveCwd,
            sessionId: sess.id,
            agentType: 'workbuddy',
            eventType: 'command_output',
            extractionTier: 'tier4_timewindow',
            confidence: 0.65,
            promptSnippet: lastPrompt || sess.title,
            occurredAtMs: lastTs,
            eventDiscriminator: `wb_tw_${path.basename(p)}`,
          });
        }
      }
    }
  }
}

function cleanChatTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let title = raw.trim();
  if (/^#{1,3}\s*(?:Files mentioned by the user|Referenced chats with Codex):/i.test(title)) {
    const request = /(?:^|\s)#{1,3}\s+My request:\s*/i.exec(title);
    if (!request) return '';
    title = truncateSnippet(title.slice(request.index + request[0].length), 80);
  }
  title = title.replace(/\[([^\]\n]+)\]\(thread:\/\/[^\s)]+\)/g, '$1').trim();
  if (/^(?:WorkBuddy 对话|新建任务|新建对话|未命名(?: WorkBuddy)?(?: 对话)?|New (?:Task|Chat|Conversation))$/i.test(title)) return '';
  return title;
}

function retainedChatTitle(previous: SessionRecord | null, cwd: string): string {
  const title = cleanChatTitle(previous?.title);
  return title === path.basename(cwd) || /^[a-f\d-]{32,}$/i.test(title) ? '' : title;
}

function pickPathArg(args: Record<string, unknown>): string | null {
  for (const key of ['file_path', 'filePath', 'path', 'Path', 'target_file', 'TargetFile', 'filename']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') parts.push(item);
      else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.text === 'string') parts.push(rec.text);
        else if (typeof rec.content === 'string') parts.push(rec.content);
      }
    }
    return parts.join('\n').trim();
  }
  if (content && typeof content === 'object') {
    const rec = content as Record<string, unknown>;
    if (typeof rec.text === 'string') return rec.text;
    if (typeof rec.stdout === 'string') return rec.stdout;
  }
  return '';
}
