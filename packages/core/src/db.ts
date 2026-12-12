import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DELIVERABLE_CATEGORIES,
  classifyFile,
  computeVisualStemKey,
  getDefaultAtlasDir,
  isAcquiredReferencePath,
  isCloudDatalessFile,
  isMetaInstructionDoc,
  isProcessOrIntermediateArtifact,
  isVisualImageExt,
  stableId,
  truncateSnippet,
} from './file-utils.js';
import { analyzeArtifactFileName, buildVersionLabel, findArtifactVersionCandidates } from './version-matcher.js';
import type {
  AgentType,
  ArtifactActivity,
  ArtifactCategory,
  ArtifactEventRecord,
  ArtifactLineageRecord,
  ArtifactOrigin,
  ArtifactProvenanceDTO,
  ArtifactRecord,
  ArtifactRole,
  ArtifactStatus,
  ArtifactWithContext,
  BranchArtifactGroupDTO,
  BranchArtifactsPageDTO,
  BranchArtifactsQueryOptions,
  CollectionItemRecord,
  CollectionNodeRecord,
  CollectionRecord,
  DeliveryBatchDTO,
  DeliveryBatchRecord,
  ExportArtifactBundleItem,
  OverviewStatsDTO,
  ProjectRecord,
  SearchArtifactsOptions,
  SearchResultDTO,
  SessionRecord,
  TreeFilterOptions,
  TreeNodeDTO,
  TreeOverflowRequest,
  TreeOverflowResultDTO,
} from './types.js';

const zhCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

const FORMAT_PRIORITY: Record<string, number> = {
  '.png': 1,
  '.webp': 2,
  '.jpg': 3,
  '.jpeg': 4,
  '.svg': 5,
  '.pdf': 6,
  '.tiff': 7,
  '.tif': 8,
  '.eps': 9,
};

function getFormatRank(ext: string): number {
  return FORMAT_PRIORITY[ext.toLowerCase()] ?? 50;
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function chunkArray<T>(items: T[], size = 400): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function inferActivityFromEventType(eventType: ArtifactEventRecord['eventType']): ArtifactActivity {
  if (eventType === 'created' || eventType === 'generated_image' || eventType === 'command_output') return 'generated';
  if (eventType === 'modified') return 'modified';
  if (eventType === 'viewed') return 'viewed';
  return 'unknown';
}

function parseReasonCodes(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export class AtlasDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath?: string) {
    this.dbPath = dbPath ?? path.join(getDefaultAtlasDir(), 'atlas.db');
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        agent_type TEXT NOT NULL,
        external_id TEXT NOT NULL,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        unified_key TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_projects_agent ON projects(agent_type);
      CREATE INDEX IF NOT EXISTS idx_projects_unified ON projects(unified_key);

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        agent_type TEXT NOT NULL,
        external_id TEXT NOT NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        parent_session_id TEXT,
        title TEXT NOT NULL DEFAULT '',
        preview TEXT NOT NULL DEFAULT '',
        cwd TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        archived INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_agent_updated ON sessions(agent_type, updated_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_session_id);

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        canonical_path TEXT NOT NULL UNIQUE,
        file_name TEXT NOT NULL,
        ext TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'other',
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        file_size INTEGER NOT NULL DEFAULT 0,
        mtime_ms INTEGER NOT NULL DEFAULT 0,
        exists_on_disk INTEGER NOT NULL DEFAULT 1,
        content_hash TEXT NOT NULL DEFAULT '',
        status_flag TEXT NOT NULL DEFAULT 'none',
        user_note TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'unknown',
        user_role_override TEXT NOT NULL DEFAULT '',
        reason_codes TEXT NOT NULL DEFAULT '[]',
        group_id TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT '',
        origin TEXT NOT NULL DEFAULT 'unknown',
        first_seen_ms INTEGER NOT NULL,
        last_seen_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifacts_category ON artifacts(category);
      CREATE INDEX IF NOT EXISTS idx_artifacts_status ON artifacts(status_flag);
      CREATE INDEX IF NOT EXISTS idx_artifacts_last_seen ON artifacts(last_seen_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_artifacts_hash ON artifacts(content_hash) WHERE content_hash <> '';

      CREATE TABLE IF NOT EXISTS artifact_events (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        agent_type TEXT NOT NULL,
        event_type TEXT NOT NULL,
        extraction_tier TEXT NOT NULL,
        confidence REAL NOT NULL,
        activity TEXT NOT NULL DEFAULT 'unknown',
        event_role TEXT NOT NULL DEFAULT '',
        reason_code TEXT NOT NULL DEFAULT '',
        prompt_snippet TEXT NOT NULL DEFAULT '',
        agent_summary TEXT NOT NULL DEFAULT '',
        command_snippet TEXT NOT NULL DEFAULT '',
        occurred_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_artifact ON artifact_events(artifact_id, occurred_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_events_session ON artifact_events(session_id, occurred_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_events_agent ON artifact_events(agent_type);
      CREATE INDEX IF NOT EXISTS idx_events_art_agent ON artifact_events(artifact_id, agent_type);
      CREATE INDEX IF NOT EXISTS idx_events_art_sess ON artifact_events(artifact_id, session_id);

      CREATE TABLE IF NOT EXISTS artifact_lineage (
        source_artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        target_artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        relation_type TEXT NOT NULL,
        PRIMARY KEY (source_artifact_id, target_artifact_id, session_id, relation_type)
      );
      CREATE INDEX IF NOT EXISTS idx_lineage_target ON artifact_lineage(target_artifact_id);

      CREATE TABLE IF NOT EXISTS collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '#6366f1',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS collection_nodes (
        id TEXT PRIMARY KEY,
        collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
        parent_node_id TEXT REFERENCES collection_nodes(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_collection_nodes_col ON collection_nodes(collection_id, sort_order);

      CREATE TABLE IF NOT EXISTS collection_items (
        id TEXT PRIMARY KEY,
        collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
        node_id TEXT REFERENCES collection_nodes(id) ON DELETE SET NULL,
        item_type TEXT NOT NULL CHECK (item_type IN ('artifact', 'session')),
        ref_id TEXT NOT NULL,
        custom_label TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        UNIQUE (collection_id, node_id, item_type, ref_id)
      );
      CREATE INDEX IF NOT EXISTS idx_collection_items_col ON collection_items(collection_id, sort_order);
      CREATE INDEX IF NOT EXISTS idx_collection_items_ref ON collection_items(item_type, ref_id);

      CREATE TABLE IF NOT EXISTS sync_watermarks (
        scope_key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        artifact_id UNINDEXED,
        file_name,
        canonical_path,
        project_names,
        session_titles,
        prompts,
        summaries,
        user_note,
        tokenize = 'trigram'
      );
    `);

    // Idempotent column migrations for existing databases created before role/groupId schema
    this.ensureColumn('artifacts', 'role', "TEXT NOT NULL DEFAULT 'unknown'");
    this.ensureColumn('artifacts', 'user_role_override', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('artifacts', 'reason_codes', "TEXT NOT NULL DEFAULT '[]'");
    this.ensureColumn('artifacts', 'group_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('artifacts', 'purpose', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('artifacts', 'origin', "TEXT NOT NULL DEFAULT 'unknown'");
    this.ensureColumn('artifact_events', 'activity', "TEXT NOT NULL DEFAULT 'unknown'");
    this.ensureColumn('artifact_events', 'event_role', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('artifact_events', 'reason_code', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('artifact_events', 'batch_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('artifact_events', 'turn_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('artifact_events', 'delivery_file_stamp', "TEXT NOT NULL DEFAULT ''");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_artifacts_role ON artifacts(role);
      CREATE INDEX IF NOT EXISTS idx_artifacts_group ON artifacts(group_id) WHERE group_id <> '';
      CREATE INDEX IF NOT EXISTS idx_events_batch ON artifact_events(batch_id) WHERE batch_id <> '';
      CREATE TABLE IF NOT EXISTS delivery_batches (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        title TEXT NOT NULL,
        generated_at_ms INTEGER NOT NULL,
        manifest_path TEXT NOT NULL DEFAULT '',
        claimed_thread_id TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS artifact_path_aliases (
        alias_path TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifact_aliases_art ON artifact_path_aliases(artifact_id);
      CREATE TABLE IF NOT EXISTS search_fts_docids (
        doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
        artifact_id TEXT NOT NULL UNIQUE REFERENCES artifacts(id) ON DELETE CASCADE
      );
    `);

    // Ensure existing databases seamlessly migrate to 1:1 rowid-mapped search_fts_docids
    const artCount = (this.db.prepare('SELECT COUNT(*) AS c FROM artifacts').get() as { c: number }).c;
    const docIdCount = (this.db.prepare('SELECT COUNT(*) AS c FROM search_fts_docids').get() as { c: number }).c;
    const ftsCount = (this.db.prepare('SELECT COUNT(*) AS c FROM search_fts').get() as { c: number }).c;
    if (artCount > 0 && (docIdCount !== artCount || ftsCount !== docIdCount)) {
      this.rebuildSearchIndex();
    }
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  close(): void {
    this.db.close();
  }

  runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getWatermark(scopeKey: string): string | null {
    const row = this.db
      .prepare('SELECT value FROM sync_watermarks WHERE scope_key = ?')
      .get(scopeKey) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setWatermark(scopeKey: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO sync_watermarks (scope_key, value, updated_at_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(scope_key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`
      )
      .run(scopeKey, value, Date.now());
  }

  upsertProject(project: ProjectRecord): boolean {
    const res = this.db
      .prepare(
        `INSERT INTO projects (id, agent_type, external_id, name, root_path, unified_key, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE projects.name END,
           root_path = excluded.root_path,
           unified_key = excluded.unified_key,
           updated_at_ms = MAX(projects.updated_at_ms, excluded.updated_at_ms)
         WHERE (excluded.name <> '' AND projects.name <> excluded.name)
            OR projects.root_path <> excluded.root_path
            OR projects.unified_key <> excluded.unified_key
            OR excluded.updated_at_ms > projects.updated_at_ms`
      )
      .run(
        project.id,
        project.agentType,
        project.externalId,
        project.name,
        project.rootPath,
        project.unifiedKey,
        project.createdAtMs,
        project.updatedAtMs
      );
    return Number(res.changes ?? 0) > 0;
  }

  upsertSession(session: SessionRecord): boolean {
    const res = this.db
      .prepare(
        `INSERT INTO sessions (
           id, agent_type, external_id, project_id, parent_session_id,
           title, preview, cwd, model, archived, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           project_id = COALESCE(excluded.project_id, sessions.project_id),
           parent_session_id = COALESCE(excluded.parent_session_id, sessions.parent_session_id),
           title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE sessions.title END,
           preview = CASE WHEN excluded.preview <> '' THEN excluded.preview ELSE sessions.preview END,
           cwd = CASE WHEN excluded.cwd <> '' THEN excluded.cwd ELSE sessions.cwd END,
           model = CASE WHEN excluded.model <> '' THEN excluded.model ELSE sessions.model END,
           archived = excluded.archived,
           updated_at_ms = MAX(sessions.updated_at_ms, excluded.updated_at_ms)
         WHERE (excluded.project_id IS NOT NULL AND sessions.project_id IS NOT excluded.project_id)
            OR (excluded.parent_session_id IS NOT NULL AND sessions.parent_session_id IS NOT excluded.parent_session_id)
            OR (excluded.title <> '' AND sessions.title <> excluded.title)
            OR (excluded.preview <> '' AND sessions.preview <> excluded.preview)
            OR (excluded.cwd <> '' AND sessions.cwd <> excluded.cwd)
            OR (excluded.model <> '' AND sessions.model <> excluded.model)
            OR sessions.archived <> excluded.archived
            OR excluded.updated_at_ms > sessions.updated_at_ms`
      )
      .run(
        session.id,
        session.agentType,
        session.externalId,
        session.projectId,
        session.parentSessionId,
        session.title,
        session.preview,
        session.cwd,
        session.model,
        session.archived ? 1 : 0,
        session.createdAtMs,
        session.updatedAtMs
      );
    return Number(res.changes ?? 0) > 0;
  }

  getSessionById(id: string): SessionRecord | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
    return row ? this.mapSessionRow(row) : null;
  }

  getArtifactByPath(canonicalPath: string): ArtifactRecord | null {
    const row = this.db
      .prepare('SELECT * FROM artifacts WHERE canonical_path = ?')
      .get(canonicalPath) as Record<string, unknown> | undefined;
    return row ? this.mapArtifactRow(row) : null;
  }

  getArtifactById(id: string): ArtifactRecord | null {
    const row = this.db
      .prepare('SELECT * FROM artifacts WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapArtifactRow(row) : null;
  }

  getArtifactByAlias(aliasPath: string): ArtifactRecord | null {
    const row = this.db
      .prepare(
        `SELECT a.* FROM artifact_path_aliases apa
         JOIN artifacts a ON a.id = apa.artifact_id
         WHERE apa.alias_path = ?`
      )
      .get(aliasPath) as Record<string, unknown> | undefined;
    return row ? this.mapArtifactRow(row) : null;
  }

  addPathAlias(aliasPath: string, artifactId: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO artifact_path_aliases (alias_path, artifact_id, created_at_ms)
         VALUES (?, ?, ?)`
      )
      .run(aliasPath, artifactId, Date.now());
  }

  deletePathAlias(aliasPath: string): void {
    this.db.prepare('DELETE FROM artifact_path_aliases WHERE alias_path = ?').run(aliasPath);
  }

  getSessionDeliveryFiles(sessionId: string): ArtifactRecord[] {
    const rows = this.db.prepare(`
      SELECT a.* FROM artifacts a WHERE EXISTS (
        SELECT 1 FROM artifact_events e WHERE e.artifact_id = a.id AND e.session_id = ?
          AND (
            (e.batch_id <> '' AND COALESCE(NULLIF(a.user_role_override, ''), e.event_role) IN ('deliverable', 'support'))
            OR (e.batch_id = '' AND a.role IN ('deliverable', 'support')
              AND e.event_type IN ('created', 'modified', 'generated_image', 'command_output')
              AND e.extraction_tier IN ('tier0_manifest', 'tier1_explicit', 'tier3_command', 'tier_doc_backfill'))
          )
      ) ORDER BY a.file_name COLLATE NOCASE, a.id
    `).all(sessionId) as Array<Record<string, unknown>>;
    return rows.map(row => this.mapArtifactRow(row));
  }

  upsertArtifact(
    artifact: Omit<
      ArtifactRecord,
      'statusFlag' | 'userNote' | 'role' | 'userRoleOverride' | 'reasonCodes' | 'groupId' | 'purpose' | 'origin'
    > &
      Partial<
        Pick<
          ArtifactRecord,
          'statusFlag' | 'userNote' | 'role' | 'userRoleOverride' | 'reasonCodes' | 'groupId' | 'purpose' | 'origin'
        >
      >
  ): string {
    const existing = this.db
      .prepare('SELECT id, first_seen_ms FROM artifacts WHERE canonical_path = ?')
      .get(artifact.canonicalPath) as { id: string; first_seen_ms: number } | undefined;

    let id = existing?.id ?? artifact.id;
    if (!existing) {
      const idCollision = this.db.prepare('SELECT id FROM artifacts WHERE id = ?').get(id) as { id: string } | undefined;
      if (idCollision) {
        id = stableId('art', artifact.canonicalPath, String(Date.now()), crypto.randomBytes(4).toString('hex'));
      }
    }
    const firstSeen = existing ? Math.min(existing.first_seen_ms, artifact.firstSeenMs) : artifact.firstSeenMs;

    this.db
      .prepare(
        `INSERT INTO artifacts (
           id, canonical_path, file_name, ext, category, mime_type,
           file_size, mtime_ms, exists_on_disk, content_hash,
           status_flag, user_note, role, user_role_override, reason_codes,
           group_id, purpose, origin, first_seen_ms, last_seen_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(canonical_path) DO UPDATE SET
           file_name = excluded.file_name,
           ext = excluded.ext,
           category = excluded.category,
           mime_type = excluded.mime_type,
           file_size = excluded.file_size,
           mtime_ms = excluded.mtime_ms,
           exists_on_disk = excluded.exists_on_disk,
           content_hash = CASE WHEN excluded.content_hash <> '' THEN excluded.content_hash ELSE artifacts.content_hash END,
           group_id = CASE WHEN excluded.group_id <> '' AND NOT excluded.group_id LIKE 'auto::%' THEN excluded.group_id ELSE artifacts.group_id END,
           purpose = CASE WHEN excluded.purpose <> '' THEN excluded.purpose ELSE artifacts.purpose END,
           origin = CASE WHEN excluded.origin <> 'unknown' THEN excluded.origin ELSE artifacts.origin END,
           first_seen_ms = MIN(artifacts.first_seen_ms, excluded.first_seen_ms),
           last_seen_ms = MAX(artifacts.last_seen_ms, excluded.last_seen_ms)
         WHERE artifacts.file_name <> excluded.file_name
            OR artifacts.ext <> excluded.ext
            OR artifacts.category <> excluded.category
            OR artifacts.mime_type <> excluded.mime_type
            OR artifacts.file_size <> excluded.file_size
            OR artifacts.mtime_ms <> excluded.mtime_ms
            OR artifacts.exists_on_disk <> excluded.exists_on_disk
            OR (excluded.content_hash <> '' AND artifacts.content_hash <> excluded.content_hash)
            OR (excluded.group_id <> '' AND NOT excluded.group_id LIKE 'auto::%' AND artifacts.group_id <> excluded.group_id)
            OR (excluded.purpose <> '' AND artifacts.purpose <> excluded.purpose)
            OR (excluded.origin <> 'unknown' AND artifacts.origin <> excluded.origin)
            OR excluded.first_seen_ms < artifacts.first_seen_ms
            OR excluded.last_seen_ms > artifacts.last_seen_ms`
      )
      .run(
        id,
        artifact.canonicalPath,
        artifact.fileName,
        artifact.ext,
        artifact.category,
        artifact.mimeType,
        artifact.fileSize,
        artifact.mtimeMs,
        artifact.existsOnDisk ? 1 : 0,
        artifact.contentHash,
        artifact.statusFlag ?? 'none',
        artifact.userNote ?? '',
        artifact.role ?? 'unknown',
        artifact.userRoleOverride ?? '',
        JSON.stringify(artifact.reasonCodes ?? []),
        artifact.groupId ?? '',
        artifact.purpose ?? '',
        artifact.origin ?? 'unknown',
        firstSeen,
        artifact.lastSeenMs
      );
    return id;
  }

  upsertArtifactEvent(event: ArtifactEventRecord): void {
    const activity = event.activity ?? inferActivityFromEventType(event.eventType);
    this.db
      .prepare(
        `INSERT INTO artifact_events (
           id, artifact_id, session_id, agent_type, event_type,
           extraction_tier, confidence, activity, event_role, reason_code,
           prompt_snippet, agent_summary, command_snippet, occurred_at_ms, batch_id, turn_id, delivery_file_stamp
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           session_id = excluded.session_id,
           agent_type = excluded.agent_type,
           event_type = excluded.event_type,
           extraction_tier = excluded.extraction_tier,
           occurred_at_ms = excluded.occurred_at_ms,
           batch_id = excluded.batch_id,
           turn_id = excluded.turn_id,
           delivery_file_stamp = COALESCE(NULLIF(artifact_events.delivery_file_stamp, ''), excluded.delivery_file_stamp),
           confidence = CASE WHEN excluded.batch_id <> '' THEN excluded.confidence
                        ELSE MAX(artifact_events.confidence, excluded.confidence) END,
           activity = CASE WHEN excluded.activity <> 'unknown' THEN excluded.activity ELSE artifact_events.activity END,
           event_role = CASE WHEN excluded.event_role <> '' THEN excluded.event_role ELSE artifact_events.event_role END,
           reason_code = CASE WHEN excluded.reason_code <> '' THEN excluded.reason_code ELSE artifact_events.reason_code END,
           prompt_snippet = CASE WHEN length(excluded.prompt_snippet) > length(artifact_events.prompt_snippet) THEN excluded.prompt_snippet ELSE artifact_events.prompt_snippet END,
           agent_summary = CASE WHEN excluded.batch_id <> '' OR length(excluded.agent_summary) > length(artifact_events.agent_summary) THEN excluded.agent_summary ELSE artifact_events.agent_summary END,
           command_snippet = CASE WHEN length(excluded.command_snippet) > length(artifact_events.command_snippet) THEN excluded.command_snippet ELSE artifact_events.command_snippet END`
      )
      .run(
        event.id,
        event.artifactId,
        event.sessionId,
        event.agentType,
        event.eventType,
        event.extractionTier,
        event.confidence,
        activity,
        event.eventRole ?? '',
        event.reasonCode ?? '',
        truncateSnippet(event.promptSnippet, 600),
        truncateSnippet(event.agentSummary, 600),
        truncateSnippet(event.commandSnippet, 400),
        event.occurredAtMs,
        event.batchId ?? '',
        event.turnId ?? '',
        event.deliveryFileStamp ?? ''
      );

    // Keep single artifact role up to date immediately (supports standalone DB usage & unit tests)
    this.recomputeSingleArtifactRole(event.artifactId);
  }

  upsertDeliveryBatch(batch: DeliveryBatchRecord): void {
    this.db.prepare(`
      INSERT INTO delivery_batches (id, source, title, generated_at_ms, manifest_path, claimed_thread_id)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, generated_at_ms = excluded.generated_at_ms,
        manifest_path = excluded.manifest_path, claimed_thread_id = excluded.claimed_thread_id
    `).run(batch.id, batch.source, batch.title, batch.generatedAtMs, batch.manifestPath ?? '', batch.claimedThreadId ?? '');
  }

  removeBatchItems(batchId: string, keep: Set<string>): string[] {
    const rows = this.db.prepare('SELECT id, artifact_id FROM artifact_events WHERE batch_id = ?')
      .all(batchId) as Array<{id: string; artifact_id: string}>;
    const remove = this.db.prepare('DELETE FROM artifact_events WHERE id = ?');
    const changed = rows.filter(row => !keep.has(row.artifact_id));
    for (const row of changed) {
      remove.run(row.id);
      this.recomputeSingleArtifactRole(row.artifact_id);
    }
    return changed.map(row => row.artifact_id);
  }

  getOriginalChatLink(sessionId: string): string | null {
    const row = this.db.prepare('SELECT agent_type, external_id FROM sessions WHERE id = ?')
      .get(sessionId);
    return this.buildOriginalChatLink(row?.agent_type, row?.external_id);
  }

  private buildOriginalChatLink(agent: unknown, id: unknown): string | null {
    if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return null;
    if (agent === 'codex') return `codex://threads/${id}`;
    if (agent === 'workbuddy') return `workbuddy://chat/${id}`;
    return null;
  }

  listDeliveryBatches(options: {
    projectKey?: string;
    projectId?: string;
    enabledAgents?: AgentType[];
    agentFilter?: AgentType | 'all';
  } = {}): DeliveryBatchDTO[] {
    const agents = this.resolveEffectiveAgents(options.agentFilter, options.enabledAgents);
    if (agents.length === 0) return [];
    const conditions = [`e.agent_type IN (${agents.map(() => '?').join(',')})`, "e.batch_id <> ''"];
    const params: string[] = [...agents];
    if (options.projectId) {
      conditions.push('s.project_id = ?');
      params.push(options.projectId);
    } else if (options.projectKey) {
      conditions.push("COALESCE(NULLIF(p.unified_key, ''), NULLIF(s.cwd, ''), 'unassigned') = ?");
      params.push(options.projectKey);
    }
    const rows = this.db.prepare(`
      SELECT a.*, b.id AS batch_id, b.source, b.title AS batch_title, b.generated_at_ms,
        b.manifest_path, b.claimed_thread_id, s.id AS session_id, s.title AS session_title,
        s.external_id AS thread_id, s.agent_type, COALESCE(p.name, '未归属项目') AS project_name,
        e.event_role, e.agent_summary, e.delivery_file_stamp
      FROM artifact_events e
      JOIN delivery_batches b ON b.id = e.batch_id
      JOIN artifacts a ON a.id = e.artifact_id
      JOIN sessions s ON s.id = e.session_id
      LEFT JOIN projects p ON p.id = s.project_id
      WHERE ${conditions.join(' AND ')}
        AND COALESCE(NULLIF(a.user_role_override, ''), e.event_role) IN ('deliverable', 'support')
        AND (
          b.source = 'manifest' OR NOT EXISTS (
            SELECT 1 FROM artifact_events registered
            JOIN delivery_batches manifest ON manifest.id = registered.batch_id AND manifest.source = 'manifest'
            WHERE registered.artifact_id = e.artifact_id AND registered.session_id = e.session_id
              AND ABS(manifest.generated_at_ms - b.generated_at_ms) <= 300000
          )
        )
      ORDER BY b.generated_at_ms DESC, b.id, a.file_name COLLATE NOCASE, a.id
    `).all(...params) as Array<Record<string, unknown>>;
    const batches = new Map<string, DeliveryBatchDTO>();
    for (const row of rows) {
      const id = String(row.batch_id);
      let batch = batches.get(id);
      if (!batch) {
        const agentType = row.agent_type as AgentType;
        const threadId = String(row.thread_id ?? '');
        const isSynthetic = threadId.startsWith('manifest_backfill::') || threadId.startsWith('doc_backfill::');
        const canOpenChat = Boolean(this.buildOriginalChatLink(agentType, threadId));
        const linked = agentType === 'codex' ? canOpenChat : !isSynthetic && threadId.length > 0;
        batch = {
          id,
          agentType,
          source: row.source as DeliveryBatchRecord['source'],
          title: String(row.batch_title),
          generatedAtMs: Number(row.generated_at_ms),
          manifestPath: String(row.manifest_path),
          claimedThreadId: String(row.claimed_thread_id),
          projectName: String(row.project_name),
          sessionId: linked ? String(row.session_id) : null,
          sessionTitle: linked ? String(row.session_title) : '',
          canOpenChat,
          files: [],
        };
        batches.set(id, batch);
      }
      const artifact = this.mapArtifactRow(row);
      batch.files.push({
        artifact,
        role: (artifact.userRoleOverride || row.event_role) as ArtifactRole,
        purpose: row.source === 'manifest' ? String(row.agent_summary) : artifact.purpose,
        changedSinceIndexed: Boolean(artifact.existsOnDisk && row.delivery_file_stamp &&
          row.delivery_file_stamp !== `${artifact.mtimeMs}:${artifact.fileSize}`),
      });
    }
    return Array.from(batches.values());
  }

  /**
   * Computes canonical `role`, `reason_codes`, and `origin` for one artifact from its
   * accumulated events, user override, and path/format signals (priority: user > manifest > evidence).
   */
  private recomputeSingleArtifactRole(artifactId: string): void {
    const a = this.db
      .prepare(
        `SELECT id, canonical_path, file_name, ext, category, status_flag, role, reason_codes, user_role_override, origin
         FROM artifacts WHERE id = ?`
      )
      .get(artifactId) as
      | {
          id: string;
          canonical_path: string;
          file_name: string;
          ext: string;
          category: ArtifactCategory;
          status_flag: ArtifactStatus;
          role: ArtifactRole;
          reason_codes: string;
          user_role_override: ArtifactRole | '';
          origin: ArtifactOrigin;
        }
      | undefined;
    if (!a) return;

    const events = this.db
      .prepare(
        `SELECT event_type, extraction_tier, activity, event_role, reason_code, occurred_at_ms
         FROM artifact_events
         WHERE artifact_id = ?
         ORDER BY occurred_at_ms DESC`
      )
      .all(artifactId) as Array<{
      event_type: ArtifactEventRecord['eventType'];
      extraction_tier: ArtifactEventRecord['extractionTier'];
      activity: ArtifactActivity;
      event_role: ArtifactRole | '';
      reason_code: string;
      occurred_at_ms: number;
    }>;

    const { role, reasonCodes, origin } = this.evaluateArtifactRole(a, events);
    const reasonJson = JSON.stringify(reasonCodes);
    if (a.role !== role || a.reason_codes !== reasonJson || a.origin !== origin) {
      this.db
        .prepare('UPDATE artifacts SET role = ?, reason_codes = ?, origin = ? WHERE id = ?')
        .run(role, reasonJson, origin, artifactId);
    }
  }

  private evaluateArtifactRole(
    a: {
      canonical_path: string;
      file_name: string;
      category: ArtifactCategory;
      status_flag: ArtifactStatus;
      user_role_override: ArtifactRole | '';
      origin: ArtifactOrigin;
    },
    events: Array<{
      event_type: ArtifactEventRecord['eventType'];
      extraction_tier: ArtifactEventRecord['extractionTier'];
      activity: ArtifactActivity;
      event_role: ArtifactRole | '';
      reason_code: string;
    }>
  ): { role: ArtifactRole; reasonCodes: string[]; origin: ArtifactOrigin } {
    const reasons = new Set<string>();
    let origin: ArtifactOrigin = a.origin || 'unknown';

    // Collect informative warning/context codes from manifest events
    for (const ev of events) {
      if (ev.reason_code === 'manifest_hash_mismatch') {
        reasons.add('manifest_hash_mismatch');
      }
    }

    // Priority 1: Explicit user override (or starred final without negative override)
    if (a.user_role_override) {
      reasons.add('user_override');
      return { role: a.user_role_override, reasonCodes: Array.from(reasons), origin };
    }
    if (a.status_flag === 'final') {
      reasons.add('user_starred_final');
      return { role: 'deliverable', reasonCodes: Array.from(reasons), origin: origin === 'unknown' ? 'ai' : origin };
    }

    // Priority 2: Trusted structured manifest / build record JSON (Tier 0)
    const manifestEv = events.find((e) => e.extraction_tier === 'tier0_manifest' && e.event_role);
    if (manifestEv && manifestEv.event_role) {
      reasons.add(manifestEv.reason_code || 'manifest_delivery');
      const mOrigin: ArtifactOrigin =
        manifestEv.activity === 'acquired' ? 'external' : origin === 'unknown' ? 'ai' : origin;
      return { role: manifestEv.event_role, reasonCodes: Array.from(reasons), origin: mOrigin };
    }

    const hasTier1Write = events.some(
      (e) =>
        e.extraction_tier === 'tier1_explicit' &&
        (e.event_type === 'created' || e.event_type === 'modified' || e.event_type === 'generated_image')
    );
    const finalReply = events.find(e => e.reason_code === 'final_reply_link' && e.event_role);
    const hasCommandOutput = events.some((e) => e.event_type === 'command_output');
    const hasDocBackfill = events.some((e) => e.extraction_tier === 'tier_doc_backfill');
    const hasRef = events.some((e) => e.event_type === 'referenced');
    const hasAnyProductionEvidence = hasTier1Write || hasCommandOutput || hasDocBackfill || hasRef;

    const isProcessHint = isProcessOrIntermediateArtifact(a.canonical_path, a.file_name, a.category);
    const isMetaDoc = isMetaInstructionDoc(a.canonical_path, a.file_name);
    const isAcquiredRef = isAcquiredReferencePath(a.canonical_path, a.file_name, a.category);

    // Priority 3a: Only viewed / user-supplied inputs (never written or delivered)
    if (!hasAnyProductionEvidence) {
      if (a.category === 'image' && isProcessHint) {
        reasons.add('viewed_process_media');
        return { role: 'process', reasonCodes: Array.from(reasons), origin: 'unknown' };
      }
      const hasUserSuppliedReason = events.some((e) => e.reason_code === 'user_supplied');
      const hasOlderReason = events.some((e) => e.reason_code === 'mtime_older_than_session');
      if (hasUserSuppliedReason) reasons.add('user_supplied');
      if (hasOlderReason) reasons.add('mtime_older_than_session');
      if (reasons.size === 0) reasons.add('only_viewed');
      return { role: 'reference', reasonCodes: Array.from(reasons), origin: 'user' };
    }

    // Priority 3b: Raw input / acquired external literature folders
    if (isAcquiredRef) {
      reasons.add('acquired_reference_path');
      return { role: 'reference', reasonCodes: Array.from(reasons), origin: 'external' };
    }

    // Priority 3c: Scripts & code -> support
    if (a.category === 'code') {
      reasons.add(hasTier1Write ? 'tier1_script_support' : 'analysis_script_support');
      return { role: 'support', reasonCodes: Array.from(reasons), origin: 'ai' };
    }

    // Priority 3d: Meta instructions & build logs -> support
    if (isMetaDoc) {
      reasons.add('meta_or_build_doc');
      return { role: 'support', reasonCodes: Array.from(reasons), origin: 'ai' };
    }

    // Priority 3e: Process / intermediate working hints (soft signals when no manifest/user override)
    if (isProcessHint) {
      if (a.category === 'data') {
        reasons.add('working_support_table');
        return { role: 'support', reasonCodes: Array.from(reasons), origin: 'ai' };
      }
      reasons.add(a.category === 'image' ? 'qa_render_or_screenshot' : 'process_cache_or_intermediate');
      return { role: 'process', reasonCodes: Array.from(reasons), origin: 'ai' };
    }

    if (finalReply?.event_role) {
      reasons.add('final_reply_link');
      return { role: finalReply.event_role, reasonCodes: Array.from(reasons), origin };
    }

    // Priority 4: Genuine deliverable categories with production/backfill evidence
    if (DELIVERABLE_CATEGORIES.has(a.category)) {
      const backfillEv = events.find((e) => e.extraction_tier === 'tier_doc_backfill' && e.event_role);
      if (backfillEv?.event_role === 'support' && !hasTier1Write && !hasRef) {
        reasons.add('readme_backfill_support');
        return { role: 'support', reasonCodes: Array.from(reasons), origin: 'ai' };
      }
      if (hasDocBackfill) reasons.add('readme_backfill');
      if (hasTier1Write) reasons.add('tier1_explicit_write');
      if (hasCommandOutput) reasons.add('command_or_script_output');
      if (hasRef) reasons.add('delivery_reference');
      return { role: 'deliverable', reasonCodes: Array.from(reasons), origin: 'ai' };
    }

    // Priority 5: Other files or insufficient evidence
    if (hasTier1Write) {
      reasons.add('other_generated_file');
      return { role: 'support', reasonCodes: Array.from(reasons), origin: 'ai' };
    }
    reasons.add('insufficient_evidence');
    return { role: 'unknown', reasonCodes: Array.from(reasons), origin: 'unknown' };
  }

  /**
   * Recomputes `role`, `reason_codes`, `origin`, and multi-format visual `group_id` across
   * the entire database (or specified artifact IDs plus their auto visual group siblings).
   */
  recomputeArtifactRoles(artifactIds?: string[]): void {
    this.runInTransaction(() => {
      type ArtRoleRow = {
        id: string;
        canonical_path: string;
        file_name: string;
        ext: string;
        category: ArtifactCategory;
        status_flag: ArtifactStatus;
        role: ArtifactRole;
        reason_codes: string;
        user_role_override: ArtifactRole | '';
        group_id: string;
        origin: ArtifactOrigin;
      };
      type EvRoleRow = {
        artifact_id: string;
        event_type: ArtifactEventRecord['eventType'];
        extraction_tier: ArtifactEventRecord['extractionTier'];
        activity: ArtifactActivity;
        event_role: ArtifactRole | '';
        reason_code: string;
      };

      if (artifactIds && artifactIds.length > 0) {
        const seedIds = Array.from(new Set(artifactIds));
        const seedRows: ArtRoleRow[] = [];
        for (const chunk of chunkArray(seedIds, 400)) {
          const ph = chunk.map(() => '?').join(',');
          seedRows.push(
            ...(this.db
              .prepare(
                `SELECT id, canonical_path, file_name, ext, category, status_flag, role, reason_codes, user_role_override, group_id, origin
                 FROM artifacts WHERE id IN (${ph})`
              )
              .all(...chunk) as ArtRoleRow[])
          );
        }
        if (seedRows.length === 0) return;

        // Expand scope to siblings sharing the same auto visual stem or old auto:: groupId
        const scopeMap = new Map<string, ArtRoleRow>();
        const targetAutoGroups = new Set<string>();
        const targetDirs = new Set<string>();
        for (const row of seedRows) {
          scopeMap.set(row.id, row);
          if (row.group_id.startsWith('auto::')) {
            targetAutoGroups.add(row.group_id);
          }
          const stemKey = computeVisualStemKey(row.canonical_path, row.ext);
          if (stemKey) {
            targetAutoGroups.add(stemKey);
            targetDirs.add(path.dirname(row.canonical_path));
          }
        }

        if (targetAutoGroups.size > 0) {
          for (const chunk of chunkArray(Array.from(targetAutoGroups), 400)) {
            const ph = chunk.map(() => '?').join(',');
            const groupPeers = this.db
              .prepare(
                `SELECT id, canonical_path, file_name, ext, category, status_flag, role, reason_codes, user_role_override, group_id, origin
                 FROM artifacts WHERE group_id IN (${ph})`
              )
              .all(...chunk) as ArtRoleRow[];
            for (const p of groupPeers) scopeMap.set(p.id, p);
          }
        }

        for (const dir of targetDirs) {
          const dirPrefix = dir + path.sep;
          const dirRows = this.db
            .prepare(
              `SELECT id, canonical_path, file_name, ext, category, status_flag, role, reason_codes, user_role_override, group_id, origin
               FROM artifacts WHERE canonical_path LIKE ? ESCAPE '\\'`
            )
            .all(`${escapeLikePattern(dirPrefix)}%`) as ArtRoleRow[];
          for (const r of dirRows) {
            if (path.dirname(r.canonical_path) !== dir) continue;
            const sk = computeVisualStemKey(r.canonical_path, r.ext);
            if (sk && targetAutoGroups.has(sk)) {
              scopeMap.set(r.id, r);
            }
          }
        }

        const scopedIds = Array.from(scopeMap.keys());
        const eventsByArt = new Map<string, EvRoleRow[]>();
        for (const chunk of chunkArray(scopedIds, 400)) {
          const ph = chunk.map(() => '?').join(',');
          const evRows = this.db
            .prepare(
              `SELECT artifact_id, event_type, extraction_tier, activity, event_role, reason_code
               FROM artifact_events
               WHERE artifact_id IN (${ph})
               ORDER BY occurred_at_ms DESC`
            )
            .all(...chunk) as EvRoleRow[];
          for (const ev of evRows) {
            const list = eventsByArt.get(ev.artifact_id);
            if (list) list.push(ev);
            else eventsByArt.set(ev.artifact_id, [ev]);
          }
        }

        const stemBuckets = new Map<string, Array<{ id: string; ext: string }>>();
        for (const a of scopeMap.values()) {
          if (a.group_id && !a.group_id.startsWith('auto::')) continue;
          const stemKey = computeVisualStemKey(a.canonical_path, a.ext);
          if (!stemKey) continue;
          const list = stemBuckets.get(stemKey);
          if (list) list.push({ id: a.id, ext: a.ext });
          else stemBuckets.set(stemKey, [{ id: a.id, ext: a.ext }]);
        }

        const autoGroupMap = new Map<string, string>();
        for (const [stemKey, members] of stemBuckets.entries()) {
          if (members.length >= 2 && members.some((m) => isVisualImageExt(m.ext))) {
            for (const m of members) autoGroupMap.set(m.id, stemKey);
          }
        }

        const updStmt = this.db.prepare(
          'UPDATE artifacts SET role = ?, reason_codes = ?, origin = ?, group_id = ? WHERE id = ?'
        );
        for (const a of scopeMap.values()) {
          const evs = eventsByArt.get(a.id) ?? [];
          const { role, reasonCodes, origin } = this.evaluateArtifactRole(a, evs);
          const reasonJson = JSON.stringify(reasonCodes);
          const nextGroupId =
            a.group_id && !a.group_id.startsWith('auto::') ? a.group_id : (autoGroupMap.get(a.id) ?? '');
          if (
            a.role !== role ||
            a.reason_codes !== reasonJson ||
            a.origin !== origin ||
            a.group_id !== nextGroupId
          ) {
            updStmt.run(role, reasonJson, origin, nextGroupId, a.id);
          }
        }
        return;
      }

      const allArts = this.db
        .prepare(
          `SELECT id, canonical_path, file_name, ext, category, status_flag, role, reason_codes, user_role_override, group_id, origin
           FROM artifacts`
        )
        .all() as ArtRoleRow[];

      const allEvents = this.db
        .prepare(
          `SELECT artifact_id, event_type, extraction_tier, activity, event_role, reason_code, occurred_at_ms
           FROM artifact_events
           ORDER BY occurred_at_ms DESC`
        )
        .all() as EvRoleRow[];

      const eventsByArt = new Map<string, EvRoleRow[]>();
      for (const ev of allEvents) {
        const list = eventsByArt.get(ev.artifact_id);
        if (list) list.push(ev);
        else eventsByArt.set(ev.artifact_id, [ev]);
      }

      // Compute auto multi-format visual groups (same dir + same stem with >= 2 files & >= 1 image)
      const stemBuckets = new Map<string, Array<{ id: string; ext: string }>>();
      for (const a of allArts) {
        if (a.group_id && !a.group_id.startsWith('auto::')) continue; // preserve explicit manifest groupId
        const stemKey = computeVisualStemKey(a.canonical_path, a.ext);
        if (!stemKey) continue;
        const list = stemBuckets.get(stemKey);
        if (list) list.push({ id: a.id, ext: a.ext });
        else stemBuckets.set(stemKey, [{ id: a.id, ext: a.ext }]);
      }

      const autoGroupMap = new Map<string, string>();
      for (const [stemKey, members] of stemBuckets.entries()) {
        if (members.length >= 2 && members.some((m) => isVisualImageExt(m.ext))) {
          for (const m of members) {
            autoGroupMap.set(m.id, stemKey);
          }
        }
      }

      const updStmt = this.db.prepare(
        'UPDATE artifacts SET role = ?, reason_codes = ?, origin = ?, group_id = ? WHERE id = ?'
      );
      for (const a of allArts) {
        const evs = eventsByArt.get(a.id) ?? [];
        const { role, reasonCodes, origin } = this.evaluateArtifactRole(a, evs);
        const reasonJson = JSON.stringify(reasonCodes);
        const nextGroupId =
          a.group_id && !a.group_id.startsWith('auto::') ? a.group_id : (autoGroupMap.get(a.id) ?? '');
        if (
          a.role !== role ||
          a.reason_codes !== reasonJson ||
          a.origin !== origin ||
          a.group_id !== nextGroupId
        ) {
          updStmt.run(role, reasonJson, origin, nextGroupId, a.id);
        }
      }
    });
  }

  upsertLineage(edge: ArtifactLineageRecord): void {
    if (edge.sourceArtifactId === edge.targetArtifactId) return;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO artifact_lineage (source_artifact_id, target_artifact_id, session_id, relation_type)
         VALUES (?, ?, ?, ?)`
      )
      .run(edge.sourceArtifactId, edge.targetArtifactId, edge.sessionId, edge.relationType);
  }

  private removeSearchIndexEntries(artifactIds: string[]): void {
    if (artifactIds.length === 0) return;
    const getDocIdStmt = this.db.prepare('SELECT doc_id FROM search_fts_docids WHERE artifact_id = ?');
    const delFtsStmt = this.db.prepare('DELETE FROM search_fts WHERE rowid = ?');
    const delMapStmt = this.db.prepare('DELETE FROM search_fts_docids WHERE doc_id = ?');
    for (const id of new Set(artifactIds)) {
      const row = getDocIdStmt.get(id) as { doc_id: number } | undefined;
      if (row) {
        delFtsStmt.run(row.doc_id);
        delMapStmt.run(row.doc_id);
      }
    }
  }

  rebuildSearchIndex(artifactIds?: string[]): void {
    this.runInTransaction(() => {
      if (artifactIds && artifactIds.length > 0) {
        const uniqueIds = Array.from(new Set(artifactIds));
        const getDocIdStmt = this.db.prepare('SELECT doc_id FROM search_fts_docids WHERE artifact_id = ?');
        const existsArtStmt = this.db.prepare('SELECT 1 AS ok FROM artifacts WHERE id = ?');
        const insDocIdStmt = this.db.prepare('INSERT INTO search_fts_docids (artifact_id) VALUES (?)');
        const delFtsByRowidStmt = this.db.prepare('DELETE FROM search_fts WHERE rowid = ?');
        const delDocIdStmt = this.db.prepare('DELETE FROM search_fts_docids WHERE doc_id = ?');
        const insStmt = this.db.prepare(`
          INSERT INTO search_fts (
            rowid, artifact_id, file_name, canonical_path, project_names,
            session_titles, prompts, summaries, user_note
          )
          SELECT
            ?,
            a.id,
            a.file_name,
            a.canonical_path,
            COALESCE(GROUP_CONCAT(DISTINCT p.name), ''),
            COALESCE(GROUP_CONCAT(DISTINCT s.title), ''),
            COALESCE(GROUP_CONCAT(DISTINCT e.prompt_snippet), ''),
            COALESCE(GROUP_CONCAT(DISTINCT e.agent_summary), ''),
            trim(a.user_note || ' ' || a.purpose)
          FROM artifacts a
          LEFT JOIN artifact_events e ON e.artifact_id = a.id
          LEFT JOIN sessions s ON s.id = e.session_id
          LEFT JOIN projects p ON p.id = s.project_id
          WHERE a.id = ?
          GROUP BY a.id
        `);
        for (const id of uniqueIds) {
          const existingDoc = getDocIdStmt.get(id) as { doc_id: number } | undefined;
          if (existingDoc) {
            delFtsByRowidStmt.run(existingDoc.doc_id);
          }
          const exists = Boolean(existsArtStmt.get(id));
          if (!exists) {
            if (existingDoc) delDocIdStmt.run(existingDoc.doc_id);
            continue;
          }
          let docId = existingDoc?.doc_id;
          if (docId === undefined) {
            const info = insDocIdStmt.run(id);
            docId = Number(info.lastInsertRowid);
          }
          insStmt.run(docId, id);
        }
      } else {
        this.db.exec('DELETE FROM search_fts');
        this.db.exec('DELETE FROM search_fts_docids WHERE artifact_id NOT IN (SELECT id FROM artifacts)');
        this.db.exec('INSERT OR IGNORE INTO search_fts_docids (artifact_id) SELECT id FROM artifacts');
        this.db.exec(`
          INSERT INTO search_fts (
            rowid, artifact_id, file_name, canonical_path, project_names,
            session_titles, prompts, summaries, user_note
          )
          SELECT
            d.doc_id,
            a.id,
            a.file_name,
            a.canonical_path,
            COALESCE(GROUP_CONCAT(DISTINCT p.name), ''),
            COALESCE(GROUP_CONCAT(DISTINCT s.title), ''),
            COALESCE(GROUP_CONCAT(DISTINCT e.prompt_snippet), ''),
            COALESCE(GROUP_CONCAT(DISTINCT e.agent_summary), ''),
            trim(a.user_note || ' ' || a.purpose)
          FROM artifacts a
          JOIN search_fts_docids d ON d.artifact_id = a.id
          LEFT JOIN artifact_events e ON e.artifact_id = a.id
          LEFT JOIN sessions s ON s.id = e.session_id
          LEFT JOIN projects p ON p.id = s.project_id
          GROUP BY a.id
        `);
      }
    });
  }

  private diskScanCursor = '';

  refreshArtifactsDiskStatus(artifactIds?: string[], options?: { limit?: number }): string[] {
    type DiskRow = {
      id: string;
      canonical_path: string;
      exists_on_disk: number;
      file_size: number;
      mtime_ms: number;
    };

    const targets: DiskRow[] = [];
    const seen = new Set<string>();

    if (artifactIds && artifactIds.length > 0) {
      for (const chunk of chunkArray(Array.from(new Set(artifactIds)), 400)) {
        const ph = chunk.map(() => '?').join(',');
        const rows = this.db
          .prepare(
            `SELECT id, canonical_path, exists_on_disk, file_size, mtime_ms
             FROM artifacts WHERE id IN (${ph})`
          )
          .all(...chunk) as DiskRow[];
        for (const r of rows) {
          if (!seen.has(r.id)) {
            seen.add(r.id);
            targets.push(r);
          }
        }
      }
    } else {
      const maxCheck = Math.max(1, Math.min(1000, options?.limit ?? 300));
      // Reserve part of each pass for older files, including files outside batches.
      // Keyset pagination avoids rechecking only the same newest rows forever.
      const recentLimit = Math.floor(maxCheck * 0.75);
      const recent = this.db.prepare(`
        SELECT id, canonical_path, exists_on_disk, file_size, mtime_ms
        FROM artifacts ORDER BY last_seen_ms DESC LIMIT ?
      `).all(recentLimit) as DiskRow[];
      for (const row of recent) {
        targets.push(row);
        seen.add(row.id);
      }
      const scan = this.db.prepare(`
        SELECT id, canonical_path, exists_on_disk, file_size, mtime_ms
        FROM artifacts WHERE id > ? ORDER BY id LIMIT ?
      `);
      const start = this.diskScanCursor;
      for (const cursor of start ? [start, ''] : ['']) {
        const rows = scan.all(cursor, maxCheck) as DiskRow[];
        for (const row of rows) {
          this.diskScanCursor = row.id;
          if (!seen.has(row.id)) {
            targets.push(row);
            seen.add(row.id);
          }
          if (targets.length === maxCheck) break;
        }
        if (targets.length === maxCheck) break;
        this.diskScanCursor = '';
      }
    }

    if (targets.length === 0) return [];

    const updates: Array<{
      id: string;
      exists: number;
      fileSize: number;
      mtimeMs: number;
      clearHash: boolean;
    }> = [];

    for (const row of targets) {
      let nextExists = 0;
      let nextSize = row.file_size;
      let nextMtime = row.mtime_ms;
      let clearHash = false;

      try {
        const st = fs.statSync(row.canonical_path);
        if (st.isFile()) {
          nextExists = 1;
          if (!isCloudDatalessFile(st)) {
            nextSize = st.size;
            nextMtime = Math.floor(st.mtimeMs);
            if (!row.exists_on_disk || nextSize !== row.file_size || nextMtime !== row.mtime_ms) {
              clearHash = true;
            }
          }
        }
      } catch (error) {
        // Sharing violations and access failures are not proof of deletion.
        if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) continue;
        nextExists = 0;
      }

      if (
        nextExists !== row.exists_on_disk ||
        (nextExists === 1 && (nextSize !== row.file_size || nextMtime !== row.mtime_ms))
      ) {
        updates.push({ id: row.id, exists: nextExists, fileSize: nextSize, mtimeMs: nextMtime, clearHash });
      }
    }

    if (updates.length === 0) return [];

    this.runInTransaction(() => {
      const stmtKeepHash = this.db.prepare(
        'UPDATE artifacts SET exists_on_disk = ?, file_size = ?, mtime_ms = ? WHERE id = ?'
      );
      const stmtClearHash = this.db.prepare(
        "UPDATE artifacts SET exists_on_disk = ?, file_size = ?, mtime_ms = ?, content_hash = '' WHERE id = ?"
      );
      for (const u of updates) {
        if (u.clearHash) {
          stmtClearHash.run(u.exists, u.fileSize, u.mtimeMs, u.id);
        } else {
          stmtKeepHash.run(u.exists, u.fileSize, u.mtimeMs, u.id);
        }
      }
    });

    return updates.map((u) => u.id);
  }

  relocateArtifact(
    artifactId: string,
    newPath: string,
    fp?: { exists?: boolean; fileSize?: number; mtimeMs?: number; contentHash?: string }
  ): ArtifactRecord | null {
    const normalizedPath = path.normalize(newPath);
    const cur = this.getArtifactById(artifactId);
    if (!cur) return null;

    const classified = classifyFile(normalizedPath);
    const nextExists = fp?.exists ?? cur.existsOnDisk;
    const nextSize = fp?.fileSize ?? cur.fileSize;
    const nextMtime = fp?.mtimeMs ?? cur.mtimeMs;
    const nextHash = fp?.contentHash ?? cur.contentHash;

    this.runInTransaction(() => {
      if (normalizedPath !== cur.canonicalPath) {
        const collision = this.getArtifactByPath(normalizedPath);
        let mergedStatus = cur.statusFlag;
        let mergedNote = cur.userNote;
        let mergedRoleOverride = cur.userRoleOverride;
        let mergedPurpose = cur.purpose;
        let mergedFirstSeen = cur.firstSeenMs;
        let mergedLastSeen = cur.lastSeenMs;

        if (collision && collision.id !== cur.id) {
          if (mergedStatus === 'none' && collision.statusFlag !== 'none') mergedStatus = collision.statusFlag;
          if (!mergedNote && collision.userNote) mergedNote = collision.userNote;
          if (!mergedRoleOverride && collision.userRoleOverride) mergedRoleOverride = collision.userRoleOverride;
          if (!mergedPurpose && collision.purpose) mergedPurpose = collision.purpose;
          mergedFirstSeen = Math.min(mergedFirstSeen, collision.firstSeenMs);
          mergedLastSeen = Math.max(mergedLastSeen, collision.lastSeenMs);

          // 1. Move artifact_events
          this.db
            .prepare('UPDATE OR IGNORE artifact_events SET artifact_id = ? WHERE artifact_id = ?')
            .run(cur.id, collision.id);
          this.db.prepare('DELETE FROM artifact_events WHERE artifact_id = ?').run(collision.id);

          // 2. Move artifact_lineage safely
          const lineageRows = this.db
            .prepare(
              `SELECT source_artifact_id, target_artifact_id, session_id, relation_type
               FROM artifact_lineage
               WHERE source_artifact_id = ? OR target_artifact_id = ?`
            )
            .all(collision.id, collision.id) as Array<{
            source_artifact_id: string;
            target_artifact_id: string;
            session_id: string;
            relation_type: string;
          }>;
          const insLin = this.db.prepare(
            `INSERT OR IGNORE INTO artifact_lineage (source_artifact_id, target_artifact_id, session_id, relation_type)
             VALUES (?, ?, ?, ?)`
          );
          for (const lr of lineageRows) {
            const src = lr.source_artifact_id === collision.id ? cur.id : lr.source_artifact_id;
            const tgt = lr.target_artifact_id === collision.id ? cur.id : lr.target_artifact_id;
            if (src !== tgt) {
              insLin.run(src, tgt, lr.session_id, lr.relation_type);
            }
          }
          this.db
            .prepare('DELETE FROM artifact_lineage WHERE source_artifact_id = ? OR target_artifact_id = ?')
            .run(collision.id, collision.id);

          // 3. Move collection_items safely (handling NULL node_id)
          const colRows = this.db
            .prepare('SELECT * FROM collection_items WHERE item_type = ? AND ref_id = ?')
            .all('artifact', collision.id) as Array<Record<string, unknown>>;
          for (const cr of colRows) {
            const cid = String(cr.collection_id);
            const nid = cr.node_id ? String(cr.node_id) : null;
            const existingTarget = (
              nid === null
                ? this.db
                    .prepare(
                      'SELECT id, note, custom_label FROM collection_items WHERE collection_id = ? AND node_id IS NULL AND item_type = ? AND ref_id = ?'
                    )
                    .get(cid, 'artifact', cur.id)
                : this.db
                    .prepare(
                      'SELECT id, note, custom_label FROM collection_items WHERE collection_id = ? AND node_id = ? AND item_type = ? AND ref_id = ?'
                    )
                    .get(cid, nid, 'artifact', cur.id)
            ) as { id: string; note: string; custom_label: string } | undefined;

            if (existingTarget) {
              const incomingNote = String(cr.note ?? '');
              const incomingLabel = String(cr.custom_label ?? '');
              if ((!existingTarget.note && incomingNote) || (!existingTarget.custom_label && incomingLabel)) {
                this.db
                  .prepare(
                    `UPDATE collection_items
                     SET note = CASE WHEN note = '' THEN ? ELSE note END,
                         custom_label = CASE WHEN custom_label = '' THEN ? ELSE custom_label END
                     WHERE id = ?`
                  )
                  .run(incomingNote, incomingLabel, existingTarget.id);
              }
              this.db.prepare('DELETE FROM collection_items WHERE id = ?').run(String(cr.id));
            } else {
              this.db
                .prepare('UPDATE collection_items SET ref_id = ? WHERE id = ?')
                .run(cur.id, String(cr.id));
            }
          }

          // 4. Move aliases & remove FTS index entry before deleting collision row
          this.db
            .prepare('UPDATE artifact_path_aliases SET artifact_id = ? WHERE artifact_id = ?')
            .run(cur.id, collision.id);
          this.removeSearchIndexEntries([collision.id]);
          this.db.prepare('DELETE FROM artifacts WHERE id = ?').run(collision.id);
        }

        this.db
          .prepare(
            `UPDATE artifacts
             SET canonical_path = ?,
                 file_name = ?,
                 ext = ?,
                 category = ?,
                 mime_type = ?,
                 exists_on_disk = ?,
                 file_size = ?,
                 mtime_ms = ?,
                 content_hash = ?,
                 status_flag = ?,
                 user_note = ?,
                 user_role_override = ?,
                 purpose = ?,
                 first_seen_ms = ?,
                 last_seen_ms = ?
             WHERE id = ?`
          )
          .run(
            normalizedPath,
            path.basename(normalizedPath),
            classified.ext,
            classified.category,
            classified.mimeType,
            nextExists ? 1 : 0,
            nextSize,
            nextMtime,
            nextHash,
            mergedStatus,
            mergedNote,
            mergedRoleOverride,
            mergedPurpose,
            mergedFirstSeen,
            mergedLastSeen,
            cur.id
          );

        this.deletePathAlias(normalizedPath);
        this.addPathAlias(cur.canonicalPath, cur.id);
      } else {
        this.db
          .prepare(
            `UPDATE artifacts
             SET exists_on_disk = ?,
                 file_size = ?,
                 mtime_ms = ?,
                 content_hash = ?
             WHERE id = ?`
          )
          .run(nextExists ? 1 : 0, nextSize, nextMtime, nextHash, cur.id);
        this.deletePathAlias(normalizedPath);
      }
    });

    this.recomputeArtifactRoles([cur.id]);
    this.rebuildSearchIndex([cur.id]);
    return this.getArtifactById(cur.id);
  }

  updateArtifactMeta(
    id: string,
    patch: {
      statusFlag?: ArtifactStatus;
      userNote?: string;
      userRoleOverride?: ArtifactRole | '';
      purpose?: string;
      canonicalPath?: string;
      existsOnDisk?: boolean;
      fileSize?: number;
      mtimeMs?: number;
      contentHash?: string;
    }
  ): ArtifactRecord | null {
    let cur = this.getArtifactById(id);
    if (!cur) return null;

    if (patch.canonicalPath && path.normalize(patch.canonicalPath) !== cur.canonicalPath) {
      cur = this.relocateArtifact(id, patch.canonicalPath, {
        exists: patch.existsOnDisk,
        fileSize: patch.fileSize,
        mtimeMs: patch.mtimeMs,
        contentHash: patch.contentHash,
      });
      if (!cur) return null;
    }

    const nextStatus = patch.statusFlag ?? cur.statusFlag;
    const nextNote = patch.userNote ?? cur.userNote;
    const nextRoleOverride = patch.userRoleOverride !== undefined ? patch.userRoleOverride : cur.userRoleOverride;
    const nextPurpose = patch.purpose !== undefined ? patch.purpose : cur.purpose;
    const nextExists = patch.existsOnDisk ?? cur.existsOnDisk;
    const nextSize = patch.fileSize ?? cur.fileSize;
    const nextMtime = patch.mtimeMs ?? cur.mtimeMs;
    const nextHash = patch.contentHash ?? cur.contentHash;

    this.db
      .prepare(
        `UPDATE artifacts
         SET status_flag = ?,
             user_note = ?,
             user_role_override = ?,
             purpose = ?,
             exists_on_disk = ?,
             file_size = ?,
             mtime_ms = ?,
             content_hash = ?
         WHERE id = ?`
      )
      .run(
        nextStatus,
        nextNote,
        nextRoleOverride,
        nextPurpose,
        nextExists ? 1 : 0,
        nextSize,
        nextMtime,
        nextHash,
        id
      );

    this.recomputeArtifactRoles([id]);
    this.rebuildSearchIndex([id]);
    return this.getArtifactById(id);
  }

  getArtifactsForExport(artifactIds: string[]): Map<string, ExportArtifactBundleItem> {
    const result = new Map<string, ExportArtifactBundleItem>();
    const uniqueIds = Array.from(new Set(artifactIds));
    if (uniqueIds.length === 0) return result;

    for (const chunk of chunkArray(uniqueIds, 400)) {
      const ph = chunk.map(() => '?').join(',');
      const artRows = this.db
        .prepare(`SELECT * FROM artifacts WHERE id IN (${ph})`)
        .all(...chunk) as Array<Record<string, unknown>>;
      for (const r of artRows) {
        const artifact = this.mapArtifactRow(r);
        result.set(artifact.id, { artifact, events: [] });
      }

      const evRows = this.db
        .prepare(
          `SELECT
             e.artifact_id,
             e.agent_type,
             e.occurred_at_ms,
             e.prompt_snippet,
             e.command_snippet,
             COALESCE(s.title, '未命名对话') AS session_title,
             COALESCE(p.name, '') AS project_name
           FROM artifact_events e
           LEFT JOIN sessions s ON s.id = e.session_id
           LEFT JOIN projects p ON p.id = s.project_id
           WHERE e.artifact_id IN (${ph})
           ORDER BY e.artifact_id ASC, e.occurred_at_ms DESC`
        )
        .all(...chunk) as Array<Record<string, unknown>>;

      for (const er of evRows) {
        const entry = result.get(String(er.artifact_id));
        if (!entry || entry.events.length >= 5) continue;
        entry.events.push({
          agentType: String(er.agent_type) as AgentType,
          projectName: String(er.project_name ?? ''),
          sessionTitle: String(er.session_title ?? ''),
          occurredAtMs: Number(er.occurred_at_ms ?? 0),
          promptSnippet: String(er.prompt_snippet ?? ''),
          commandSnippet: String(er.command_snippet ?? ''),
        });
      }
    }

    return result;
  }

  private resolveEffectiveAgents(agentFilter?: AgentType | 'all', enabledAgents?: AgentType[]): AgentType[] {
    const base: AgentType[] =
      enabledAgents !== undefined
        ? Array.from(new Set(enabledAgents))
        : ['antigravity', 'codex', 'workbuddy'];
    if (agentFilter && agentFilter !== 'all') {
      return base.includes(agentFilter) ? [agentFilter] : [];
    }
    return base;
  }

  getOverviewStats(enabledAgents?: AgentType[]): OverviewStatsDTO {
    const activeAgents: AgentType[] =
      enabledAgents !== undefined
        ? Array.from(new Set(enabledAgents))
        : ['antigravity', 'codex', 'workbuddy'];
    const hasAgentSubset = enabledAgents !== undefined && activeAgents.length < 3;

    const byAgent: OverviewStatsDTO['byAgent'] = {
      antigravity: { sessions: 0, artifacts: 0, deliverables: 0 },
      codex: { sessions: 0, artifacts: 0, deliverables: 0 },
      workbuddy: { sessions: 0, artifacts: 0, deliverables: 0 },
    };

    const sessRows = this.db
      .prepare('SELECT agent_type, COUNT(*) AS c FROM sessions GROUP BY agent_type')
      .all() as Array<{ agent_type: AgentType; c: number }>;
    for (const r of sessRows) {
      if (byAgent[r.agent_type]) byAgent[r.agent_type].sessions = r.c;
    }

    const totalByAgentRows = this.db
      .prepare('SELECT agent_type, COUNT(DISTINCT artifact_id) AS total_c FROM artifact_events GROUP BY agent_type')
      .all() as Array<{ agent_type: AgentType; total_c: number }>;
    for (const r of totalByAgentRows) {
      if (byAgent[r.agent_type]) {
        byAgent[r.agent_type].artifacts = r.total_c;
      }
    }

    const agentDelivRows = this.db
      .prepare(`
        SELECT e.agent_type, COUNT(DISTINCT a.id) AS deliv_c
        FROM artifact_events e
        JOIN artifacts a ON a.id = e.artifact_id
        WHERE a.role = 'deliverable'
          AND (
            e.extraction_tier IN ('tier0_manifest', 'tier_doc_backfill')
            OR e.event_type IN ('created', 'modified', 'generated_image', 'command_output', 'referenced')
          )
        GROUP BY e.agent_type
      `)
      .all() as Array<{ agent_type: AgentType; deliv_c: number }>;
    for (const r of agentDelivRows) {
      if (byAgent[r.agent_type]) {
        byAgent[r.agent_type].deliverables = r.deliv_c;
      }
    }

    const lastSyncRow = this.db
      .prepare('SELECT MAX(updated_at_ms) AS m FROM sync_watermarks')
      .get() as { m: number | null };

    const byRole: OverviewStatsDTO['byRole'] = {
      deliverable: 0,
      support: 0,
      reference: 0,
      process: 0,
      unknown: 0,
    };

    if (activeAgents.length === 0) {
      return {
        totalProjects: 0,
        totalSessions: 0,
        totalArtifacts: 0,
        deliverableArtifacts: 0,
        finalArtifacts: 0,
        missingArtifacts: 0,
        byRole,
        byAgent,
        lastSyncMs: lastSyncRow?.m ?? null,
      };
    }

    let totalProjects: number;
    let totalSessions: number;
    let totalArtifacts: number;
    let finalArtifacts: number;
    let missingArtifacts: number;

    if (!hasAgentSubset) {
      totalProjects = (
        this.db.prepare('SELECT COUNT(DISTINCT unified_key) AS c FROM projects').get() as { c: number }
      ).c;
      totalSessions = (this.db.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c;
      totalArtifacts = (this.db.prepare('SELECT COUNT(*) AS c FROM artifacts').get() as { c: number }).c;
      finalArtifacts = (
        this.db.prepare("SELECT COUNT(*) AS c FROM artifacts WHERE status_flag = 'final'").get() as { c: number }
      ).c;
      missingArtifacts = (
        this.db.prepare('SELECT COUNT(*) AS c FROM artifacts WHERE exists_on_disk = 0').get() as { c: number }
      ).c;
      const roleRows = this.db
        .prepare('SELECT role, COUNT(*) AS c FROM artifacts GROUP BY role')
        .all() as Array<{ role: ArtifactRole; c: number }>;
      for (const r of roleRows) {
        if (byRole[r.role] !== undefined) byRole[r.role] = r.c;
      }
    } else {
      const ph = activeAgents.map(() => '?').join(',');
      totalProjects = (
        this.db
          .prepare(`SELECT COUNT(DISTINCT unified_key) AS c FROM projects WHERE agent_type IN (${ph})`)
          .get(...activeAgents) as { c: number }
      ).c;
      totalSessions = (
        this.db
          .prepare(`SELECT COUNT(*) AS c FROM sessions WHERE agent_type IN (${ph})`)
          .get(...activeAgents) as { c: number }
      ).c;
      totalArtifacts = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM artifacts a
             WHERE EXISTS (SELECT 1 FROM artifact_events ae WHERE ae.artifact_id = a.id AND ae.agent_type IN (${ph}))`
          )
          .get(...activeAgents) as { c: number }
      ).c;
      finalArtifacts = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM artifacts a
             WHERE a.status_flag = 'final'
               AND EXISTS (SELECT 1 FROM artifact_events ae WHERE ae.artifact_id = a.id AND ae.agent_type IN (${ph}))`
          )
          .get(...activeAgents) as { c: number }
      ).c;
      missingArtifacts = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS c FROM artifacts a
             WHERE a.exists_on_disk = 0
               AND EXISTS (SELECT 1 FROM artifact_events ae WHERE ae.artifact_id = a.id AND ae.agent_type IN (${ph}))`
          )
          .get(...activeAgents) as { c: number }
      ).c;
      const roleRows = this.db
        .prepare(
          `SELECT a.role, COUNT(*) AS c FROM artifacts a
           WHERE EXISTS (SELECT 1 FROM artifact_events ae WHERE ae.artifact_id = a.id AND ae.agent_type IN (${ph}))
           GROUP BY a.role`
        )
        .all(...activeAgents) as Array<{ role: ArtifactRole; c: number }>;
      for (const r of roleRows) {
        if (byRole[r.role] !== undefined) byRole[r.role] = r.c;
      }
    }

    const deliverableArtifacts = byRole.deliverable;

    return {
      totalProjects,
      totalSessions,
      totalArtifacts,
      deliverableArtifacts,
      finalArtifacts,
      missingArtifacts,
      byRole,
      byAgent,
      lastSyncMs: lastSyncRow?.m ?? null,
    };
  }

  getArtifactsWithContext(opts?: {
    agentType?: AgentType;
    sessionId?: string;
    unifiedProjectKey?: string;
    categoryGroup?: 'deliverables' | 'all' | ArtifactCategory;
    statusFilter?: 'all' | ArtifactStatus | 'missing';
    minConfidence?: number;
    limit?: number;
  }): ArtifactWithContext[] {
    const where: string[] = ['1=1'];
    const params: Array<string | number> = [];

    if (opts?.agentType) {
      where.push('EXISTS (SELECT 1 FROM artifact_events ae WHERE ae.artifact_id = a.id AND ae.agent_type = ?)');
      params.push(opts.agentType);
    }
    if (opts?.sessionId) {
      where.push('EXISTS (SELECT 1 FROM artifact_events ae WHERE ae.artifact_id = a.id AND ae.session_id = ?)');
      params.push(opts.sessionId);
    }
    if (opts?.unifiedProjectKey) {
      where.push(
        `EXISTS (
          SELECT 1 FROM artifact_events ae
          JOIN sessions s ON s.id = ae.session_id
          JOIN projects p ON p.id = s.project_id
          WHERE ae.artifact_id = a.id AND p.unified_key = ?
        )`
      );
      params.push(opts.unifiedProjectKey);
    }
    if (opts?.categoryGroup && opts.categoryGroup !== 'all') {
      if (opts.categoryGroup === 'deliverables') {
        where.push("a.category IN ('image','document','data','citation')");
      } else {
        where.push('a.category = ?');
        params.push(opts.categoryGroup);
      }
    }
    if (opts?.statusFilter && opts.statusFilter !== 'all') {
      if (opts.statusFilter === 'missing') {
        where.push('a.exists_on_disk = 0');
      } else {
        where.push('a.status_flag = ?');
        params.push(opts.statusFilter);
      }
    }
    if (opts?.minConfidence && opts.minConfidence > 0) {
      where.push('EXISTS (SELECT 1 FROM artifact_events ae WHERE ae.artifact_id = a.id AND ae.confidence >= ?)');
      params.push(opts.minConfidence);
    }

    const limitSql = opts?.limit ? `LIMIT ${Math.max(1, Math.min(2000, opts.limit))}` : 'LIMIT 500';

    const rows = this.db
      .prepare(`
        SELECT
          a.*,
          COALESCE((SELECT GROUP_CONCAT(DISTINCT ae.agent_type) FROM artifact_events ae WHERE ae.artifact_id = a.id), '') AS agents_csv,
          (SELECT COUNT(DISTINCT ae.session_id) FROM artifact_events ae WHERE ae.artifact_id = a.id) AS session_count,
          le.event_type AS latest_event_type,
          COALESCE(le.confidence, 0) AS latest_confidence,
          COALESCE(le.prompt_snippet, '') AS latest_prompt,
          le.session_id AS latest_session_id,
          COALESCE(ls.title, '') AS latest_session_title,
          COALESCE(le.occurred_at_ms, a.last_seen_ms) AS latest_occurred_at_ms
        FROM artifacts a
        LEFT JOIN artifact_events le ON le.id = (
          SELECT ae2.id FROM artifact_events ae2
          WHERE ae2.artifact_id = a.id
          ORDER BY ae2.occurred_at_ms DESC, ae2.confidence DESC
          LIMIT 1
        )
        LEFT JOIN sessions ls ON ls.id = le.session_id
        WHERE ${where.join(' AND ')}
        ORDER BY CASE WHEN a.status_flag = 'final' THEN 0 ELSE 1 END,
                 CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE latest_occurred_at_ms END DESC
        ${limitSql}
      `)
      .all(...params) as Array<Record<string, unknown>>;

    return rows.map((r) => this.mapArtifactWithContext(r));
  }

  getArtifactProvenance(artifactId: string): ArtifactProvenanceDTO | null {
    const artifact = this.getArtifactById(artifactId);
    if (!artifact) return null;

    const eventRows = this.db
      .prepare(`
        SELECT
          e.id, e.event_type, e.extraction_tier, e.confidence,
          e.activity, e.event_role, e.reason_code,
          e.prompt_snippet, e.agent_summary, e.command_snippet, e.occurred_at_ms,
          e.agent_type, e.session_id, e.turn_id, s.external_id AS external_thread_id,
          COALESCE(s.title, '未命名对话') AS session_title,
          COALESCE(s.cwd, '') AS session_cwd,
          COALESCE(p.name, '') AS project_name
        FROM artifact_events e
        LEFT JOIN sessions s ON s.id = e.session_id
        LEFT JOIN projects p ON p.id = s.project_id
        WHERE e.artifact_id = ?
        ORDER BY e.occurred_at_ms DESC
      `)
      .all(artifactId) as Array<Record<string, unknown>>;

    const upstreamRows = this.db
      .prepare(`
        SELECT DISTINCT a.* FROM artifact_lineage l
        JOIN artifacts a ON a.id = l.source_artifact_id
        WHERE l.target_artifact_id = ?
        ORDER BY a.last_seen_ms DESC
        LIMIT 20
      `)
      .all(artifactId) as Array<Record<string, unknown>>;

    const downstreamRows = this.db
      .prepare(`
        SELECT DISTINCT a.* FROM artifact_lineage l
        JOIN artifacts a ON a.id = l.target_artifact_id
        WHERE l.source_artifact_id = ?
        ORDER BY a.last_seen_ms DESC
        LIMIT 20
      `)
      .all(artifactId) as Array<Record<string, unknown>>;

    // 1. Same-result multi-format siblings sharing exact groupId (never truncated by sibling cap)
    const sameGroupRows = artifact.groupId
      ? (this.db
          .prepare(
            `SELECT * FROM artifacts
             WHERE id <> ? AND group_id = ?
             ORDER BY exists_on_disk DESC, last_seen_ms DESC`
          )
          .all(artifactId, artifact.groupId) as Array<Record<string, unknown>>)
      : [];
    const sameGroupFormats = sameGroupRows.map((r) => this.mapArtifactRow(r));
    const sameGroupIds = new Set(sameGroupFormats.map((a) => a.id));

    // 2. Truly same-session companion files (prefer sessions where this artifact was produced/modified;
    //    fall back to all linked sessions if this artifact only has viewed events)
    const prodSessionIds = Array.from(
      new Set(
        eventRows
          .filter(
            (r) =>
              String(r.extraction_tier) === 'tier0_manifest' ||
              String(r.extraction_tier) === 'tier_doc_backfill' ||
              String(r.event_type) !== 'viewed'
          )
          .map((r) => String(r.session_id))
          .filter(Boolean)
      )
    );
    const targetSessionIds =
      prodSessionIds.length > 0
        ? prodSessionIds
        : Array.from(new Set(eventRows.map((r) => String(r.session_id)).filter(Boolean)));

    const sameSessionFiles: ArtifactRecord[] = [];
    const sameSessionIds = new Set<string>();
    if (targetSessionIds.length > 0) {
      const sph = targetSessionIds.map(() => '?').join(',');
      const sessRows = this.db
        .prepare(`
          SELECT DISTINCT a.* FROM artifacts a
          JOIN artifact_events e2 ON e2.artifact_id = a.id
          WHERE a.id <> ?
            AND e2.session_id IN (${sph})
            AND (
              e2.extraction_tier IN ('tier0_manifest', 'tier_doc_backfill')
              OR e2.event_type <> 'viewed'
            )
          ORDER BY
            CASE a.role WHEN 'deliverable' THEN 0 WHEN 'support' THEN 1 WHEN 'reference' THEN 2 ELSE 3 END,
            CASE WHEN a.status_flag = 'final' THEN 0 ELSE 1 END,
            CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE a.last_seen_ms END DESC
          LIMIT 60
        `)
        .all(artifactId, ...targetSessionIds) as Array<Record<string, unknown>>;

      for (const r of sessRows) {
        const mapped = this.mapArtifactRow(r);
        if (sameGroupIds.has(mapped.id)) continue;
        sameSessionFiles.push(mapped);
        sameSessionIds.add(mapped.id);
        if (sameSessionFiles.length >= 40) break;
      }
    }

    // 3. Same-directory files from other sessions (strictly direct parent directory)
    const parentDir = path.dirname(artifact.canonicalPath);
    const dirPrefix = parentDir + path.sep;
    const rawDirRows = this.db
      .prepare(`
        SELECT * FROM artifacts
        WHERE id <> ?
          AND canonical_path LIKE ?
        ORDER BY
          CASE role WHEN 'deliverable' THEN 0 WHEN 'support' THEN 1 WHEN 'reference' THEN 2 ELSE 3 END,
          CASE WHEN status_flag = 'final' THEN 0 ELSE 1 END,
          CASE WHEN mtime_ms > 0 THEN mtime_ms ELSE last_seen_ms END DESC
        LIMIT 120
      `)
      .all(artifactId, `${dirPrefix}%`) as Array<Record<string, unknown>>;

    const directDirAll: ArtifactRecord[] = [];
    const sameDirFiles: ArtifactRecord[] = [];
    for (const r of rawDirRows) {
      const mapped = this.mapArtifactRow(r);
      if (path.dirname(mapped.canonicalPath) !== parentDir) continue;
      directDirAll.push(mapped);
      if (sameGroupIds.has(mapped.id) || sameSessionIds.has(mapped.id)) continue;
      if (sameDirFiles.length < 40) {
        sameDirFiles.push(mapped);
      }
    }

    // 4. Historical / iterative version candidates (same dir + same unified project / parent folder)
    const isVisual = artifact.category === 'image' || artifact.ext.toLowerCase() === '.pdf';
    const catFilterSql = isVisual
      ? `(a.category = 'image' OR lower(a.ext) = '.pdf')`
      : `a.category = ?`;
    const catParams: string[] = isVisual ? [] : [artifact.category];

    const versionPool = new Map<string, ArtifactRecord>();
    for (const a of directDirAll) versionPool.set(a.id, a);
    for (const a of sameSessionFiles) versionPool.set(a.id, a);

    // Pull same-project candidates (catches cross-date-folder revisions like 开题报告_20261111 -> 开题报告_20261112)
    const projectKeys = this.db
      .prepare(`
        SELECT DISTINCT p.unified_key
        FROM artifact_events e
        JOIN sessions s ON s.id = e.session_id
        JOIN projects p ON p.id = s.project_id
        WHERE e.artifact_id = ? AND p.unified_key <> ''
      `)
      .all(artifactId) as Array<{ unified_key: string }>;

    if (projectKeys.length > 0) {
      const kph = projectKeys.map(() => '?').join(',');
      const projCandRows = this.db
        .prepare(`
          SELECT DISTINCT a.*
          FROM artifacts a
          JOIN artifact_events e ON e.artifact_id = a.id
          JOIN sessions s ON s.id = e.session_id
          JOIN projects p ON p.id = s.project_id
          WHERE a.id <> ?
            AND p.unified_key IN (${kph})
            AND ${catFilterSql}
          ORDER BY CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE a.last_seen_ms END DESC
          LIMIT 360
        `)
        .all(artifactId, ...projectKeys.map((k) => k.unified_key), ...catParams) as Array<Record<string, unknown>>;

      for (const r of projCandRows) {
        const mapped = this.mapArtifactRow(r);
        if (!versionPool.has(mapped.id)) versionPool.set(mapped.id, mapped);
      }
    }

    // Also include sibling dated folders under the grandparent directory (e.g. outputs/省级地图_A -> outputs/省级地图_B)
    const grandParentDir = path.dirname(parentDir);
    if (grandParentDir && grandParentDir !== parentDir && grandParentDir !== '/' && grandParentDir !== path.sep) {
      const gpPrefix = grandParentDir + path.sep;
      const gpRows = this.db
        .prepare(`
          SELECT * FROM artifacts a
          WHERE a.id <> ?
            AND a.canonical_path LIKE ?
            AND ${catFilterSql}
          ORDER BY CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE a.last_seen_ms END DESC
          LIMIT 200
        `)
        .all(artifactId, `${gpPrefix}%`, ...catParams) as Array<Record<string, unknown>>;
      for (const r of gpRows) {
        const mapped = this.mapArtifactRow(r);
        if (!versionPool.has(mapped.id)) versionPool.set(mapped.id, mapped);
      }
    }

    const versionCandidates = findArtifactVersionCandidates(artifact, Array.from(versionPool.values()), 18);

    // Backwards-compatible flat siblings list
    const siblings: ArtifactRecord[] = [
      ...sameGroupFormats,
      ...sameSessionFiles,
      ...sameDirFiles,
    ].slice(0, 24);

    const collectionRows = this.db
      .prepare(`
        SELECT ci.id AS item_id, c.id AS collection_id, c.name AS collection_name,
               ci.node_id, cn.name AS node_name
        FROM collection_items ci
        JOIN collections c ON c.id = ci.collection_id
        LEFT JOIN collection_nodes cn ON cn.id = ci.node_id
        WHERE ci.item_type = 'artifact' AND ci.ref_id = ?
      `)
      .all(artifactId) as Array<{
      item_id: string;
      collection_id: string;
      collection_name: string;
      node_id: string | null;
      node_name: string | null;
    }>;

    return {
      artifact,
      currentVersionLabel: buildVersionLabel(analyzeArtifactFileName(artifact.fileName)),
      events: eventRows.map((r) => ({
        id: String(r.id),
        eventType: String(r.event_type) as ArtifactEventRecord['eventType'],
        extractionTier: String(r.extraction_tier) as ArtifactEventRecord['extractionTier'],
        confidence: Number(r.confidence),
        activity: (String(r.activity || 'unknown') as ArtifactActivity),
        eventRole: (String(r.event_role ?? '') as ArtifactRole | ''),
        reasonCode: String(r.reason_code ?? ''),
        promptSnippet: String(r.prompt_snippet ?? ''),
        agentSummary: String(r.agent_summary ?? ''),
        commandSnippet: String(r.command_snippet ?? ''),
        occurredAtMs: Number(r.occurred_at_ms),
        agentType: String(r.agent_type) as AgentType,
        sessionId: String(r.session_id),
        sessionTitle: String(r.session_title ?? ''),
        turnId: String(r.turn_id ?? ''),
        canOpenChat: Boolean(this.buildOriginalChatLink(r.agent_type, r.external_thread_id)),
        sessionCwd: String(r.session_cwd ?? ''),
        projectName: String(r.project_name ?? ''),
      })),
      upstream: upstreamRows.map((r) => this.mapArtifactRow(r)),
      downstream: downstreamRows.map((r) => this.mapArtifactRow(r)),
      siblings,
      sameGroupFormats,
      sameSessionFiles,
      sameDirFiles,
      versionCandidates,
      collections: collectionRows.map((r) => ({
        collectionId: r.collection_id,
        collectionName: r.collection_name,
        nodeId: r.node_id,
        nodeName: r.node_name,
        itemId: r.item_id,
      })),
    };
  }

  buildTree(options: TreeFilterOptions): TreeNodeDTO {
    if (options.mode === 'collection') {
      return this.buildCollectionTree(options);
    }
    if (options.mode === 'project') {
      return this.buildUnifiedProjectTree(options);
    }
    return this.buildAgentTree(options);
  }

  private filterArtifactMatch(a: ArtifactWithContext, options: TreeFilterOptions): boolean {
    if (options.roles !== undefined) {
      if (!options.roles.includes(a.role)) return false;
    } else if (options.producedOnly !== false) {
      // Backwards-compatible default when `roles` is omitted: deliverables for deliverable categories,
      // deliverable/support for code & other categories.
      if (DELIVERABLE_CATEGORIES.has(a.category)) {
        if (a.role !== 'deliverable') return false;
      } else if (a.role !== 'deliverable' && a.role !== 'support') {
        return false;
      }
    }
    if (options.categories !== undefined) {
      if (!options.categories.includes(a.category)) return false;
    } else if (options.categoryGroup && options.categoryGroup !== 'all') {
      if (options.categoryGroup === 'deliverables') {
        if (!DELIVERABLE_CATEGORIES.has(a.category)) return false;
      } else if (a.category !== options.categoryGroup) {
        return false;
      }
    }
    if (options.statusFilter && options.statusFilter !== 'all') {
      if (options.statusFilter === 'missing') {
        if (a.existsOnDisk) return false;
      } else if (a.statusFlag !== options.statusFilter) {
        return false;
      }
    }
    if (options.minConfidence && a.latestConfidence < options.minConfidence) {
      return false;
    }
    if (options.search && options.search.trim()) {
      const q = options.search.trim().toLowerCase();
      const hay = `${a.fileName} ${a.canonicalPath} ${a.purpose} ${a.latestPrompt} ${a.latestSessionTitle} ${a.userNote}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  private getSessionArtifactsMap(options: TreeFilterOptions): Map<string, ArtifactWithContext[]> {
    const effectiveAgents = this.resolveEffectiveAgents(options.agentFilter, options.enabledAgents);
    if (effectiveAgents.length === 0) return new Map();

    // Query session -> artifacts join efficiently
    const where: string[] = ['1=1'];
    const params: Array<string | number> = [];

    if (effectiveAgents.length < 3) {
      where.push(`e.agent_type IN (${effectiveAgents.map(() => '?').join(',')})`);
      params.push(...effectiveAgents);
    }
    if (options.minConfidence && options.minConfidence > 0) {
      where.push('e.confidence >= ?');
      params.push(options.minConfidence);
    }

    // Only enforce "this session must have produced/delivered this file" when user is filtering
    // strictly to AI deliverables/support (i.e. not requesting reference/process/unknown views).
    const wantsNonProducedRoles =
      options.roles !== undefined
        ? options.roles.some((r) => r === 'reference' || r === 'process' || r === 'unknown')
        : options.producedOnly === false;

    const havingSql = wantsNonProducedRoles
      ? ''
      : `HAVING MAX(CASE
           WHEN e.extraction_tier IN ('tier0_manifest', 'tier_doc_backfill')
             OR e.event_type IN ('created', 'modified', 'generated_image', 'command_output', 'referenced')
           THEN 1 ELSE 0 END) = 1`;

    const rows = this.db
      .prepare(`
        SELECT
          e.session_id,
          a.*,
          e.agent_type AS ev_agent_type,
          e.event_type AS latest_event_type,
          MAX(e.confidence) AS latest_confidence,
          MAX(e.occurred_at_ms) AS latest_occurred_at_ms,
          COALESCE(e.prompt_snippet, '') AS latest_prompt,
          COALESCE(s.title, '') AS latest_session_title
        FROM artifact_events e
        JOIN artifacts a ON a.id = e.artifact_id
        JOIN sessions s ON s.id = e.session_id
        WHERE ${where.join(' AND ')}
        GROUP BY e.session_id, a.id
        ${havingSql}
        ORDER BY CASE WHEN a.status_flag = 'final' THEN 0 ELSE 1 END,
                 CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE latest_occurred_at_ms END DESC
      `)
      .all(...params) as Array<Record<string, unknown>>;

    const map = new Map<string, ArtifactWithContext[]>();
    for (const r of rows) {
      const sid = String(r.session_id);
      const art: ArtifactWithContext = {
        ...this.mapArtifactRow(r),
        agents: [String(r.ev_agent_type) as AgentType],
        sessionCount: 1,
        latestEventType: (r.latest_event_type as ArtifactEventRecord['eventType']) ?? null,
        latestConfidence: Number(r.latest_confidence ?? 0),
        latestPrompt: String(r.latest_prompt ?? ''),
        latestSessionId: sid,
        latestSessionTitle: String(r.latest_session_title ?? ''),
        latestOccurredAtMs: Number(r.latest_occurred_at_ms ?? r.last_seen_ms ?? 0),
      };
      if (!this.filterArtifactMatch(art, options)) continue;
      const list = map.get(sid);
      if (list) list.push(art);
      else map.set(sid, [art]);
    }
    return map;
  }

  private isStrictTreeFilter(options: TreeFilterOptions): boolean {
    return (
      Boolean(options.search?.trim()) ||
      (options.statusFilter !== undefined && options.statusFilter !== 'all') ||
      (options.roles !== undefined && options.roles.length < 5) ||
      (options.categories !== undefined && options.categories.length < 6) ||
      (options.categoryGroup !== undefined && options.categoryGroup !== 'all')
    );
  }

  private getSessionArtifactsList(sessionId: string, options: TreeFilterOptions): ArtifactWithContext[] {
    const wantsNonProducedRoles =
      options.roles !== undefined
        ? options.roles.some((r) => r === 'reference' || r === 'process' || r === 'unknown')
        : options.producedOnly === false;

    const havingSql = wantsNonProducedRoles
      ? ''
      : `HAVING MAX(CASE
           WHEN e.extraction_tier IN ('tier0_manifest', 'tier_doc_backfill')
             OR e.event_type IN ('created', 'modified', 'generated_image', 'command_output', 'referenced')
           THEN 1 ELSE 0 END) = 1`;

    const where: string[] = ['e.session_id = ?'];
    const params: Array<string | number> = [sessionId];
    if (options.minConfidence && options.minConfidence > 0) {
      where.push('e.confidence >= ?');
      params.push(options.minConfidence);
    }

    const rows = this.db
      .prepare(`
        SELECT
          e.session_id,
          a.*,
          e.agent_type AS ev_agent_type,
          e.event_type AS latest_event_type,
          MAX(e.confidence) AS latest_confidence,
          MAX(e.occurred_at_ms) AS latest_occurred_at_ms,
          COALESCE(e.prompt_snippet, '') AS latest_prompt,
          COALESCE(s.title, '') AS latest_session_title
        FROM artifact_events e
        JOIN artifacts a ON a.id = e.artifact_id
        JOIN sessions s ON s.id = e.session_id
        WHERE ${where.join(' AND ')}
        GROUP BY e.session_id, a.id
        ${havingSql}
        ORDER BY CASE WHEN a.status_flag = 'final' THEN 0 ELSE 1 END,
                 CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE latest_occurred_at_ms END DESC,
                 a.id ASC
      `)
      .all(...params) as Array<Record<string, unknown>>;

    const out: ArtifactWithContext[] = [];
    for (const r of rows) {
      const art: ArtifactWithContext = {
        ...this.mapArtifactRow(r),
        agents: [String(r.ev_agent_type) as AgentType],
        sessionCount: 1,
        latestEventType: (r.latest_event_type as ArtifactEventRecord['eventType']) ?? null,
        latestConfidence: Number(r.latest_confidence ?? 0),
        latestPrompt: String(r.latest_prompt ?? ''),
        latestSessionId: sessionId,
        latestSessionTitle: String(r.latest_session_title ?? ''),
        latestOccurredAtMs: Number(r.latest_occurred_at_ms ?? r.last_seen_ms ?? 0),
      };
      if (this.filterArtifactMatch(art, options)) {
        out.push(art);
      }
    }
    return out;
  }

  getArtifactsWithContextByIds(ids: string[]): Map<string, ArtifactWithContext> {
    const map = new Map<string, ArtifactWithContext>();
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) return map;

    for (const chunk of chunkArray(uniqueIds, 400)) {
      const ph = chunk.map(() => '?').join(',');
      const rows = this.db
        .prepare(`
          SELECT
            a.*,
            COALESCE((SELECT GROUP_CONCAT(DISTINCT ae.agent_type) FROM artifact_events ae WHERE ae.artifact_id = a.id), '') AS agents_csv,
            (SELECT COUNT(DISTINCT ae.session_id) FROM artifact_events ae WHERE ae.artifact_id = a.id) AS session_count,
            le.event_type AS latest_event_type,
            COALESCE(le.confidence, 0) AS latest_confidence,
            COALESCE(le.prompt_snippet, '') AS latest_prompt,
            le.session_id AS latest_session_id,
            COALESCE(ls.title, '') AS latest_session_title,
            COALESCE(le.occurred_at_ms, a.last_seen_ms) AS latest_occurred_at_ms
          FROM artifacts a
          LEFT JOIN artifact_events le ON le.id = (
            SELECT ae2.id FROM artifact_events ae2
            WHERE ae2.artifact_id = a.id
            ORDER BY ae2.occurred_at_ms DESC, ae2.confidence DESC
            LIMIT 1
          )
          LEFT JOIN sessions ls ON ls.id = le.session_id
          WHERE a.id IN (${ph})
        `)
        .all(...chunk) as Array<Record<string, unknown>>;
      for (const r of rows) {
        const mapped = this.mapArtifactWithContext(r);
        map.set(mapped.id, mapped);
      }
    }

    return map;
  }

  private buildAgentTree(options: TreeFilterOptions): TreeNodeDTO {
    const agentLabels: Record<AgentType, string> = {
      antigravity: 'Antigravity',
      codex: 'Codex',
      workbuddy: 'WorkBuddy',
    };

    const sessionArtMap = this.getSessionArtifactsMap(options);
    const projects = this.db
      .prepare('SELECT * FROM projects ORDER BY updated_at_ms DESC')
      .all() as Array<Record<string, unknown>>;
    const sessions = this.db
      .prepare('SELECT * FROM sessions ORDER BY updated_at_ms DESC')
      .all() as Array<Record<string, unknown>>;

    const effectiveAgents = this.resolveEffectiveAgents(options.agentFilter, options.enabledAgents);
    const effectiveSet = new Set(effectiveAgents);

    const sessionsByProject = new Map<string, SessionRecord[]>();
    for (const r of sessions) {
      const s = this.mapSessionRow(r);
      if (!effectiveSet.has(s.agentType)) continue;
      const key = s.projectId ?? `unassigned_${s.agentType}`;
      const list = sessionsByProject.get(key);
      if (list) list.push(s);
      else sessionsByProject.set(key, [s]);
    }

    const agentList: AgentType[] = effectiveAgents;

    const maxSessions = options.limitSessionsPerProject ?? 25;
    const agentNodes: TreeNodeDTO[] = [];

    for (const agent of agentList) {
      const agentProjects = projects
        .filter((p) => String(p.agent_type) === agent)
        .map((p) => this.mapProjectRow(p));

      // Add virtual unassigned bucket if there are orphan sessions
      const orphanSessions = sessionsByProject.get(`unassigned_${agent}`) ?? [];
      if (orphanSessions.length > 0) {
        agentProjects.push({
          id: `unassigned_${agent}`,
          agentType: agent,
          externalId: 'unassigned',
          name: '未归属项目',
          rootPath: '',
          unifiedKey: `unassigned_${agent}`,
          createdAtMs: 0,
          updatedAtMs: orphanSessions[0]?.updatedAtMs ?? 0,
        });
      }

      const projectNodes: TreeNodeDTO[] = [];
      let agentSessTotal = 0;
      let agentArtTotal = 0;
      let agentDelivTotal = 0;

      const strictFilter = this.isStrictTreeFilter(options);

      for (const proj of agentProjects) {
        const projSessions = sessionsByProject.get(proj.id) ?? [];
        const matchedSessions: Array<{ sess: SessionRecord; arts: ArtifactWithContext[] }> = [];
        let projArtCount = 0;
        let projDelivCount = 0;

        for (const sess of projSessions) {
          const arts = sessionArtMap.get(sess.id) ?? [];
          if (strictFilter && arts.length === 0) continue;

          const delivCount = arts.filter((a) => DELIVERABLE_CATEGORIES.has(a.category)).length;
          projArtCount += arts.length;
          projDelivCount += delivCount;
          matchedSessions.push({ sess, arts });
        }

        if (matchedSessions.length === 0 && (options.search?.trim() || (options.statusFilter && options.statusFilter !== 'all'))) {
          continue;
        }
        if (projSessions.length === 0) continue;

        const sessionNodes: TreeNodeDTO[] = matchedSessions
          .slice(0, maxSessions)
          .map(({ sess, arts }) => this.makeSessionTreeNode(sess, arts));

        if (matchedSessions.length > maxSessions) {
          const remaining = matchedSessions.length - maxSessions;
          sessionNodes.push({
            id: `overflow_proj_${proj.id}`,
            nodeType: 'overflow',
            label: `其余 ${remaining} 条历史对话`,
            agentType: agent,
            refId: proj.id,
            overflow: {
              kind: 'project_sessions',
              refId: proj.id,
              offset: maxSessions,
              remaining,
              agentType: agent,
            },
            children: [],
          });
        }

        agentSessTotal += matchedSessions.length;
        agentArtTotal += projArtCount;
        agentDelivTotal += projDelivCount;

        projectNodes.push({
          id: `proj_${proj.id}`,
          nodeType: 'project',
          label: proj.name || path.basename(proj.rootPath) || '未命名项目',
          subtitle: proj.rootPath,
          agentType: agent,
          agents: [agent],
          refId: proj.id,
          project: {
            key: proj.unifiedKey,
            name: proj.name,
            rootPath: proj.rootPath,
            agents: [agent],
            sessionCount: matchedSessions.length,
            artifactCount: projArtCount,
            deliverableCount: projDelivCount,
            updatedAtMs: proj.updatedAtMs,
          },
          stats: {
            sessions: matchedSessions.length,
            artifacts: projArtCount,
            deliverables: projDelivCount,
          },
          children: sessionNodes,
        });
      }

      // Sort projects by deliverable count then recency
      projectNodes.sort(
        (a, b) =>
          (b.stats?.deliverables ?? 0) - (a.stats?.deliverables ?? 0) ||
          (b.project?.updatedAtMs ?? 0) - (a.project?.updatedAtMs ?? 0)
      );

      agentNodes.push({
        id: `agent_${agent}`,
        nodeType: 'agent',
        label: agentLabels[agent],
        agentType: agent,
        agents: [agent],
        stats: {
          sessions: agentSessTotal,
          artifacts: agentArtTotal,
          deliverables: agentDelivTotal,
        },
        children: projectNodes,
      });
    }

    return {
      id: 'root_atlas',
      nodeType: 'root',
      label: 'AgentAtlas 全景溯源树',
      stats: {
        sessions: agentNodes.reduce((s, n) => s + (n.stats?.sessions ?? 0), 0),
        artifacts: agentNodes.reduce((s, n) => s + (n.stats?.artifacts ?? 0), 0),
        deliverables: agentNodes.reduce((s, n) => s + (n.stats?.deliverables ?? 0), 0),
      },
      children: agentNodes,
    };
  }

  private buildUnifiedProjectTree(options: TreeFilterOptions): TreeNodeDTO {
    const sessionArtMap = this.getSessionArtifactsMap(options);
    const projects = this.db
      .prepare('SELECT * FROM projects ORDER BY updated_at_ms DESC')
      .all() as Array<Record<string, unknown>>;
    const sessions = this.db
      .prepare('SELECT * FROM sessions ORDER BY updated_at_ms DESC')
      .all() as Array<Record<string, unknown>>;

    const projectById = new Map<string, ProjectRecord>();
    for (const r of projects) {
      const p = this.mapProjectRow(r);
      projectById.set(p.id, p);
    }

    const grouped = new Map<
      string,
      {
        key: string;
        name: string;
        rootPath: string;
        agents: Set<AgentType>;
        sessions: SessionRecord[];
        updatedAtMs: number;
      }
    >();

    const effectiveUnifiedSet = new Set(this.resolveEffectiveAgents(options.agentFilter, options.enabledAgents));

    for (const r of sessions) {
      const s = this.mapSessionRow(r);
      if (!effectiveUnifiedSet.has(s.agentType)) continue;
      const proj = s.projectId ? projectById.get(s.projectId) : undefined;
      const key = proj?.unifiedKey || s.cwd || 'unassigned';
      const name = proj?.name || (s.cwd ? path.basename(s.cwd) : '未归属目录');
      const rootPath = proj?.rootPath || s.cwd || '';

      let bucket = grouped.get(key);
      if (!bucket) {
        bucket = {
          key,
          name,
          rootPath,
          agents: new Set<AgentType>(),
          sessions: [],
          updatedAtMs: s.updatedAtMs,
        };
        grouped.set(key, bucket);
      } else if (
        // Prefer human-friendly project names (e.g. Codex "画图" / "日常对话") over raw IDs like "g-p-..." or "New project"
        proj?.name &&
        !/^g-p-[0-9a-f]+$/i.test(proj.name) &&
        (/^g-p-[0-9a-f]+$/i.test(bucket.name) || bucket.name === 'New project' || s.agentType === 'codex')
      ) {
        bucket.name = proj.name;
      }
      bucket.agents.add(s.agentType);
      bucket.sessions.push(s);
      bucket.updatedAtMs = Math.max(bucket.updatedAtMs, s.updatedAtMs);
    }

    const maxSessions = options.limitSessionsPerProject ?? 25;
    const strictFilter = this.isStrictTreeFilter(options);
    const projectNodes: TreeNodeDTO[] = [];

    for (const bucket of grouped.values()) {
      const matchedSessions: Array<{ sess: SessionRecord; arts: ArtifactWithContext[] }> = [];
      let artTotal = 0;
      let delivTotal = 0;

      for (const sess of bucket.sessions) {
        const arts = sessionArtMap.get(sess.id) ?? [];
        if (strictFilter && arts.length === 0) continue;

        const deliv = arts.filter((a) => DELIVERABLE_CATEGORIES.has(a.category)).length;
        artTotal += arts.length;
        delivTotal += deliv;
        matchedSessions.push({ sess, arts });
      }

      if (matchedSessions.length === 0) continue;

      const sessionNodes: TreeNodeDTO[] = matchedSessions
        .slice(0, maxSessions)
        .map(({ sess, arts }) => this.makeSessionTreeNode(sess, arts));

      if (matchedSessions.length > maxSessions) {
        const remaining = matchedSessions.length - maxSessions;
        sessionNodes.push({
          id: `overflow_uproj_${stableId('u', bucket.key)}`,
          nodeType: 'overflow',
          label: `其余 ${remaining} 条历史对话`,
          refId: bucket.key,
          overflow: {
            kind: 'unified_project_sessions',
            refId: bucket.key,
            offset: maxSessions,
            remaining,
          },
          children: [],
        });
      }

      const agents = Array.from(bucket.agents);
      projectNodes.push({
        id: `uproj_${stableId('u', bucket.key)}`,
        nodeType: 'project',
        label: bucket.name || '未命名项目',
        subtitle: bucket.rootPath,
        agents,
        agentType: agents.length === 1 ? agents[0] : undefined,
        refId: bucket.key,
        project: {
          key: bucket.key,
          name: bucket.name,
          rootPath: bucket.rootPath,
          agents,
          sessionCount: matchedSessions.length,
          artifactCount: artTotal,
          deliverableCount: delivTotal,
          updatedAtMs: bucket.updatedAtMs,
        },
        stats: {
          sessions: matchedSessions.length,
          artifacts: artTotal,
          deliverables: delivTotal,
        },
        children: sessionNodes,
      });
    }

    projectNodes.sort(
      (a, b) =>
        ((b.agents?.length ?? 0) > 1 ? 1 : 0) - ((a.agents?.length ?? 0) > 1 ? 1 : 0) ||
        (b.stats?.deliverables ?? 0) - (a.stats?.deliverables ?? 0) ||
        (b.project?.updatedAtMs ?? 0) - (a.project?.updatedAtMs ?? 0)
    );

    return {
      id: 'root_unified_projects',
      nodeType: 'root',
      label: '跨 Agent 聚合项目树',
      stats: {
        sessions: projectNodes.reduce((s, n) => s + (n.stats?.sessions ?? 0), 0),
        artifacts: projectNodes.reduce((s, n) => s + (n.stats?.artifacts ?? 0), 0),
        deliverables: projectNodes.reduce((s, n) => s + (n.stats?.deliverables ?? 0), 0),
      },
      children: projectNodes,
    };
  }

  private makeSessionTreeNode(sess: SessionRecord, arts: ArtifactWithContext[]): TreeNodeDTO {
    const delivCount = arts.filter((a) => DELIVERABLE_CATEGORIES.has(a.category)).length;
    const maxArtChildren = 18;
    const artChildren: TreeNodeDTO[] = arts.slice(0, maxArtChildren).map((art) => ({
      id: `art_${sess.id}_${art.id}`,
      nodeType: 'artifact',
      label: art.fileName,
      subtitle: art.canonicalPath,
      agentType: sess.agentType,
      agents: art.agents,
      refId: art.id,
      artifact: art,
      children: [],
    }));

    if (arts.length > maxArtChildren) {
      const remaining = arts.length - maxArtChildren;
      artChildren.push({
        id: `overflow_sess_${sess.id}`,
        nodeType: 'overflow',
        label: `展开其余 ${remaining} 个文件`,
        agentType: sess.agentType,
        refId: sess.id,
        overflow: {
          kind: 'session_artifacts',
          refId: sess.id,
          offset: maxArtChildren,
          remaining,
          agentType: sess.agentType,
        },
        children: [],
      });
    }

    return {
      id: `sess_${sess.id}`,
      nodeType: 'session',
      label: sess.title || truncateSnippet(sess.preview, 48) || '未命名对话',
      subtitle: sess.cwd,
      agentType: sess.agentType,
      agents: [sess.agentType],
      refId: sess.id,
      session: {
        ...sess,
        artifactCount: arts.length,
        deliverableCount: delivCount,
        canOpenChat: Boolean(this.buildOriginalChatLink(sess.agentType, sess.externalId)),
      },
      stats: {
        artifacts: arts.length,
        deliverables: delivCount,
      },
      children: artChildren,
    };
  }

  private buildCollectionTree(options: TreeFilterOptions): TreeNodeDTO {
    const collections = this.listCollections();
    const targetCollections = options.collectionId
      ? collections.filter((c) => c.id === options.collectionId)
      : collections;

    const colItemsMap = new Map<string, CollectionItemRecord[]>();
    const allItemArtIds: string[] = [];
    for (const col of targetCollections) {
      const items = this.listCollectionItems(col.id);
      colItemsMap.set(col.id, items);
      for (const item of items) {
        if (item.itemType === 'artifact') allItemArtIds.push(item.refId);
      }
    }

    const artById = this.getArtifactsWithContextByIds(allItemArtIds);
    const enabledAgentSet =
      options.enabledAgents !== undefined ? new Set(options.enabledAgents) : null;

    const colNodes: TreeNodeDTO[] = targetCollections.map((col) => {
      const folders = this.listCollectionNodes(col.id);
      const items = colItemsMap.get(col.id) ?? [];
      let visibleArtifactCount = 0;

      const makeItemNode = (item: CollectionItemRecord): TreeNodeDTO | null => {
        if (item.itemType === 'artifact') {
          const art = artById.get(item.refId);
          if (!art) return null;
          if (enabledAgentSet && art.agents.length > 0 && !art.agents.some((ag) => enabledAgentSet.has(ag))) {
            return null;
          }
          if (!this.filterArtifactMatch(art, options)) return null;
          visibleArtifactCount++;
          return {
            id: `citem_${item.id}`,
            nodeType: 'artifact',
            label: item.customLabel || art.fileName,
            subtitle: item.note || art.canonicalPath,
            agentType: art.agents[0],
            agents: art.agents,
            refId: art.id,
            artifact: art,
            children: [],
          };
        }
        const sessRow = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(item.refId) as
          | Record<string, unknown>
          | undefined;
        if (!sessRow) return null;
        const sess = this.mapSessionRow(sessRow);
        if (enabledAgentSet && !enabledAgentSet.has(sess.agentType)) return null;
        const sessArts = this.getSessionArtifactsList(sess.id, options);
        visibleArtifactCount += sessArts.length;
        return this.makeSessionTreeNode(sess, sessArts);
      };

      const folderMap = new Map<string, TreeNodeDTO>();
      for (const f of folders) {
        folderMap.set(f.id, {
          id: `cfolder_${f.id}`,
          nodeType: 'folder',
          label: f.name,
          refId: f.id,
          children: [],
        });
      }

      const rootChildren: TreeNodeDTO[] = [];
      for (const f of folders) {
        const node = folderMap.get(f.id)!;
        if (f.parentNodeId && folderMap.has(f.parentNodeId)) {
          folderMap.get(f.parentNodeId)!.children.push(node);
        } else {
          rootChildren.push(node);
        }
      }

      for (const item of items) {
        const node = makeItemNode(item);
        if (!node) continue;
        if (item.nodeId && folderMap.has(item.nodeId)) {
          folderMap.get(item.nodeId)!.children.push(node);
        } else {
          rootChildren.push(node);
        }
      }

      return {
        id: `col_${col.id}`,
        nodeType: 'collection',
        label: col.name,
        subtitle: col.description,
        refId: col.id,
        stats: {
          artifacts: visibleArtifactCount,
        },
        children: rootChildren,
      };
    });

    return {
      id: 'root_collections',
      nodeType: 'root',
      label: '文章与专题虚拟归集树',
      stats: {
        artifacts: colNodes.reduce((s, n) => s + (n.stats?.artifacts ?? 0), 0),
      },
      children: colNodes,
    };
  }

  loadTreeOverflow(req: TreeOverflowRequest): TreeOverflowResultDTO {
    const offset = Math.max(0, req.offset);
    if (req.kind === 'session_artifacts') {
      const pageSize = Math.max(1, Math.min(200, req.limit ?? 30));
      const sessRow = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.refId) as
        | Record<string, unknown>
        | undefined;
      if (!sessRow) {
        return { nodes: [], nextOffset: offset, remaining: 0, overflowNode: null };
      }
      const sess = this.mapSessionRow(sessRow);
      const effectiveFilter: TreeFilterOptions = req.agentType
        ? { ...req.filter, agentFilter: req.agentType }
        : req.filter;
      let arts = this.getSessionArtifactsMap(effectiveFilter).get(sess.id);
      if (!arts || arts.length === 0) {
        arts = this.getSessionArtifactsList(sess.id, effectiveFilter);
      }
      const slice = arts.slice(offset, offset + pageSize);
      const nextOffset = offset + slice.length;
      const remaining = Math.max(0, arts.length - nextOffset);
      const nodes: TreeNodeDTO[] = slice.map((art) => ({
        id: `art_${sess.id}_${art.id}`,
        nodeType: 'artifact',
        label: art.fileName,
        subtitle: art.canonicalPath,
        agentType: sess.agentType,
        agents: art.agents,
        refId: art.id,
        artifact: art,
        children: [],
      }));
      const overflowNode: TreeNodeDTO | null =
        remaining > 0
          ? {
              id: `overflow_sess_${sess.id}`,
              nodeType: 'overflow',
              label: `展开其余 ${remaining} 个文件`,
              agentType: sess.agentType,
              refId: sess.id,
              overflow: {
                kind: 'session_artifacts',
                refId: sess.id,
                offset: nextOffset,
                remaining,
                agentType: sess.agentType,
              },
              children: [],
            }
          : null;
      return { nodes, nextOffset, remaining, overflowNode };
    }

    const pageSize = Math.max(1, Math.min(200, req.limit ?? 28));
    const sessionArtMap = this.getSessionArtifactsMap(req.filter);
    const strictFilter = this.isStrictTreeFilter(req.filter);

    if (req.kind === 'project_sessions') {
      const isUnassigned = req.refId.startsWith('unassigned_');
      const agentType = req.agentType ?? (isUnassigned ? (req.refId.replace('unassigned_', '') as AgentType) : undefined);
      const sessRows = (
        isUnassigned && agentType
          ? this.db
              .prepare('SELECT * FROM sessions WHERE project_id IS NULL AND agent_type = ? ORDER BY updated_at_ms DESC')
              .all(agentType)
          : this.db
              .prepare('SELECT * FROM sessions WHERE project_id = ? ORDER BY updated_at_ms DESC')
              .all(req.refId)
      ) as Array<Record<string, unknown>>;

      const matched: Array<{ sess: SessionRecord; arts: ArtifactWithContext[] }> = [];
      for (const r of sessRows) {
        const s = this.mapSessionRow(r);
        const arts = sessionArtMap.get(s.id) ?? [];
        if (strictFilter && arts.length === 0) continue;
        matched.push({ sess: s, arts });
      }
      const slice = matched.slice(offset, offset + pageSize);
      const nextOffset = offset + slice.length;
      const remaining = Math.max(0, matched.length - nextOffset);
      const nodes = slice.map(({ sess, arts }) => this.makeSessionTreeNode(sess, arts));
      const overflowNode: TreeNodeDTO | null =
        remaining > 0
          ? {
              id: `overflow_proj_${req.refId}`,
              nodeType: 'overflow',
              label: `其余 ${remaining} 条历史对话`,
              agentType: req.agentType,
              refId: req.refId,
              overflow: {
                kind: 'project_sessions',
                refId: req.refId,
                offset: nextOffset,
                remaining,
                agentType: req.agentType,
              },
              children: [],
            }
          : null;
      return { nodes, nextOffset, remaining, overflowNode };
    }

    // unified_project_sessions
    const effectiveSet = new Set(this.resolveEffectiveAgents(req.filter.agentFilter, req.filter.enabledAgents));
    const projectRows = this.db.prepare('SELECT id, unified_key FROM projects').all() as Array<{
      id: string;
      unified_key: string;
    }>;
    const projKeyById = new Map(projectRows.map((p) => [p.id, p.unified_key]));
    const sessRows = this.db.prepare('SELECT * FROM sessions ORDER BY updated_at_ms DESC').all() as Array<
      Record<string, unknown>
    >;
    const matched: Array<{ sess: SessionRecord; arts: ArtifactWithContext[] }> = [];
    for (const r of sessRows) {
      const s = this.mapSessionRow(r);
      if (!effectiveSet.has(s.agentType)) continue;
      const key = (s.projectId ? projKeyById.get(s.projectId) : undefined) || s.cwd || 'unassigned';
      if (key !== req.refId) continue;
      const arts = sessionArtMap.get(s.id) ?? [];
      if (strictFilter && arts.length === 0) continue;
      matched.push({ sess: s, arts });
    }
    const slice = matched.slice(offset, offset + pageSize);
    const nextOffset = offset + slice.length;
    const remaining = Math.max(0, matched.length - nextOffset);
    const nodes = slice.map(({ sess, arts }) => this.makeSessionTreeNode(sess, arts));
    const overflowNode: TreeNodeDTO | null =
      remaining > 0
        ? {
            id: `overflow_uproj_${stableId('u', req.refId)}`,
            nodeType: 'overflow',
            label: `其余 ${remaining} 条历史对话`,
            refId: req.refId,
            overflow: {
              kind: 'unified_project_sessions',
              refId: req.refId,
              offset: nextOffset,
              remaining,
            },
            children: [],
          }
        : null;
    return { nodes, nextOffset, remaining, overflowNode };
  }

  queryBranchArtifacts(options: BranchArtifactsQueryOptions): BranchArtifactsPageDTO {
    const emptyPage: BranchArtifactsPageDTO = {
      items: [],
      groups: [],
      totalArtifacts: 0,
      totalGroups: 0,
      offset: Math.max(0, options.offset ?? 0),
      limit: Math.max(1, Math.min(500, options.limit ?? 60)),
      hasMore: false,
    };

    const effectiveAgents = this.resolveEffectiveAgents(
      options.branchKind === 'agent' && options.branchAgentType ? options.branchAgentType : options.agentFilter,
      options.enabledAgents
    );
    const isCollectionScope =
      options.branchKind === 'collection' ||
      options.branchKind === 'folder' ||
      (options.mode === 'collection' && options.branchKind === 'root');

    if (!isCollectionScope && effectiveAgents.length === 0) {
      return emptyPage;
    }

    let artifacts: ArtifactWithContext[] = [];

    if (isCollectionScope) {
      const collections = this.listCollections();
      const targetCollectionIds =
        options.branchKind === 'collection' && options.branchRefId
          ? [options.branchRefId]
          : options.branchCollectionId
            ? [options.branchCollectionId]
            : options.collectionId
              ? [options.collectionId]
              : collections.map((c) => c.id);

      let allowedFolderIds: Set<string> | null = null;
      if (options.branchKind === 'folder' && options.branchRefId) {
        allowedFolderIds = new Set<string>([options.branchRefId]);
        const colNodes = targetCollectionIds.flatMap((cid) => this.listCollectionNodes(cid));
        let added = true;
        while (added) {
          added = false;
          for (const f of colNodes) {
            if (f.parentNodeId && allowedFolderIds.has(f.parentNodeId) && !allowedFolderIds.has(f.id)) {
              allowedFolderIds.add(f.id);
              added = true;
            }
          }
        }
      }

      const directArtIds: string[] = [];
      const sessionIds: string[] = [];
      for (const cid of targetCollectionIds) {
        for (const item of this.listCollectionItems(cid)) {
          if (allowedFolderIds && (!item.nodeId || !allowedFolderIds.has(item.nodeId))) continue;
          if (item.itemType === 'artifact') directArtIds.push(item.refId);
          else sessionIds.push(item.refId);
        }
      }

      const enabledSet = options.enabledAgents !== undefined ? new Set(options.enabledAgents) : null;
      const deduped = new Map<string, ArtifactWithContext>();

      if (directArtIds.length > 0) {
        const directMap = this.getArtifactsWithContextByIds(directArtIds);
        for (const art of directMap.values()) {
          if (enabledSet && art.agents.length > 0 && !art.agents.some((ag) => enabledSet.has(ag))) continue;
          if (this.filterArtifactMatch(art, options)) {
            deduped.set(art.id, art);
          }
        }
      }

      for (const sid of new Set(sessionIds)) {
        const sess = this.getSessionById(sid);
        if (!sess) continue;
        if (enabledSet && !enabledSet.has(sess.agentType)) continue;
        for (const art of this.getSessionArtifactsList(sid, options)) {
          if (!deduped.has(art.id)) {
            deduped.set(art.id, art);
          }
        }
      }

      artifacts = Array.from(deduped.values());
    } else {
      // Standard agent / project / unified_project / session / root branch query (strictly deduplicated by artifact ID)
      const where: string[] = [`e.agent_type IN (${effectiveAgents.map(() => '?').join(',')})`];
      const params: Array<string | number> = [...effectiveAgents];

      if (options.minConfidence && options.minConfidence > 0) {
        where.push('e.confidence >= ?');
        params.push(options.minConfidence);
      }

      if (options.branchKind === 'session') {
        if (!options.branchRefId) return emptyPage;
        where.push('e.session_id = ?');
        params.push(options.branchRefId);
      } else if (options.branchKind === 'project') {
        if (!options.branchRefId) return emptyPage;
        if (options.branchRefId.startsWith('unassigned_')) {
          const ag = options.branchRefId.replace('unassigned_', '');
          where.push('s.project_id IS NULL AND s.agent_type = ?');
          params.push(ag);
        } else {
          where.push('s.project_id = ?');
          params.push(options.branchRefId);
        }
      } else if (options.branchKind === 'unified_project') {
        if (!options.branchRefId) return emptyPage;
        where.push("COALESCE(NULLIF(p.unified_key, ''), NULLIF(s.cwd, ''), 'unassigned') = ?");
        params.push(options.branchRefId);
      }

      const wantsNonProducedRoles =
        options.roles !== undefined
          ? options.roles.some((r) => r === 'reference' || r === 'process' || r === 'unknown')
          : options.producedOnly === false;

      const havingSql = wantsNonProducedRoles
        ? ''
        : `HAVING MAX(CASE
             WHEN e.extraction_tier IN ('tier0_manifest', 'tier_doc_backfill')
               OR e.event_type IN ('created', 'modified', 'generated_image', 'command_output', 'referenced')
             THEN 1 ELSE 0 END) = 1`;

      const rows = this.db
        .prepare(`
          SELECT
            a.*,
            COALESCE(GROUP_CONCAT(DISTINCT e.agent_type), '') AS agents_csv,
            COUNT(DISTINCT e.session_id) AS session_count,
            le.event_type AS latest_event_type,
            COALESCE(le.confidence, MAX(e.confidence), 0) AS latest_confidence,
            COALESCE(le.prompt_snippet, '') AS latest_prompt,
            le.session_id AS latest_session_id,
            COALESCE(ls.title, '') AS latest_session_title,
            COALESCE(le.occurred_at_ms, MAX(e.occurred_at_ms), a.last_seen_ms) AS latest_occurred_at_ms
          FROM artifact_events e
          JOIN artifacts a ON a.id = e.artifact_id
          JOIN sessions s ON s.id = e.session_id
          LEFT JOIN projects p ON p.id = s.project_id
          LEFT JOIN artifact_events le ON le.id = (
            SELECT ae2.id FROM artifact_events ae2
            WHERE ae2.artifact_id = a.id
            ORDER BY ae2.occurred_at_ms DESC, ae2.confidence DESC
            LIMIT 1
          )
          LEFT JOIN sessions ls ON ls.id = le.session_id
          WHERE ${where.join(' AND ')}
          GROUP BY a.id
          ${havingSql}
        `)
        .all(...params) as Array<Record<string, unknown>>;

      for (const r of rows) {
        const art = this.mapArtifactWithContext(r);
        if (this.filterArtifactMatch(art, options)) {
          artifacts.push(art);
        }
      }
    }

    const sortBy = options.sortBy ?? 'time';
    const sortDir = options.sortDir ?? (sortBy === 'name' ? 'asc' : 'desc');
    const dirMul = sortDir === 'asc' ? 1 : -1;
    const displayTime = (a: ArtifactWithContext) =>
      a.mtimeMs > 0 ? a.mtimeMs : a.latestOccurredAtMs > 0 ? a.latestOccurredAtMs : a.lastSeenMs;

    artifacts.sort((a, b) => {
      if (sortBy === 'name') {
        return zhCollator.compare(a.fileName, b.fileName) * dirMul || a.id.localeCompare(b.id);
      }
      if (sortBy === 'size') {
        return (a.fileSize - b.fileSize) * dirMul || zhCollator.compare(a.fileName, b.fileName) || a.id.localeCompare(b.id);
      }
      return (
        (displayTime(a) - displayTime(b)) * dirMul ||
        zhCollator.compare(a.fileName, b.fileName) ||
        a.id.localeCompare(b.id)
      );
    });

    const mergeMultiFormat = options.mergeMultiFormat ?? true;
    let groups: BranchArtifactGroupDTO[];
    if (!mergeMultiFormat) {
      groups = artifacts.map((a) => ({ key: a.id, primary: a, variants: [a] }));
    } else {
      const buckets = new Map<string, ArtifactWithContext[]>();
      const order: string[] = [];
      for (const art of artifacts) {
        const k = art.groupId ? `grp:${art.groupId}` : `one:${art.id}`;
        const existing = buckets.get(k);
        if (existing) existing.push(art);
        else {
          buckets.set(k, [art]);
          order.push(k);
        }
      }
      groups = order.map((k) => {
        const members = buckets.get(k)!;
        if (members.length === 1) {
          return { key: members[0].id, primary: members[0], variants: members };
        }
        const sortedMembers = [...members].sort((a, b) => {
          const existDiff = (b.existsOnDisk ? 1 : 0) - (a.existsOnDisk ? 1 : 0);
          if (existDiff !== 0) return existDiff;
          const rankDiff = getFormatRank(a.ext) - getFormatRank(b.ext);
          if (rankDiff !== 0) return rankDiff;
          return (b.statusFlag === 'final' ? 1 : 0) - (a.statusFlag === 'final' ? 1 : 0);
        });
        return { key: k, primary: sortedMembers[0], variants: sortedMembers };
      });
    }

    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.max(1, Math.min(500, options.limit ?? 60));
    let end = Math.min(groups.length, offset + limit);
    if (options.ensureArtifactId) {
      const targetIdx = groups.findIndex((g) => g.variants.some((v) => v.id === options.ensureArtifactId));
      if (targetIdx >= end) {
        end = Math.min(groups.length, targetIdx + 20);
      }
    }

    const pagedGroups = groups.slice(offset, end);
    const pagedItems = pagedGroups.flatMap((g) => g.variants);

    return {
      items: pagedItems,
      groups: pagedGroups,
      totalArtifacts: artifacts.length,
      totalGroups: groups.length,
      offset,
      limit: end - offset,
      hasMore: end < groups.length,
    };
  }

  searchArtifacts(query: string, limitOrOptions?: number | SearchArtifactsOptions): SearchResultDTO[] {
    const opts: SearchArtifactsOptions =
      typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : (limitOrOptions ?? {});
    const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
    const producedOnly = opts.producedOnly !== false;
    const categories = opts.categories;
    const roles = opts.roles;
    const effectiveAgents = this.resolveEffectiveAgents(opts.agentFilter, opts.enabledAgents);
    const hasAgentRestriction =
      (opts.agentFilter !== undefined && opts.agentFilter !== 'all') ||
      (opts.enabledAgents !== undefined && effectiveAgents.length < 3);

    if (
      effectiveAgents.length === 0 ||
      (categories !== undefined && categories.length === 0) ||
      (roles !== undefined && roles.length === 0)
    ) {
      return [];
    }

    const trimmed = query.trim();
    const hasExplicitFilter = Boolean(
      (categories && categories.length > 0) ||
        (roles && roles.length > 0) ||
        (opts.agentFilter && opts.agentFilter !== 'all')
    );
    if (!trimmed && !hasExplicitFilter) return [];

    const buildFilterClauses = (conds: string[], params: Array<string | number>) => {
      if (categories && categories.length > 0) {
        conds.push(`a.category IN (${categories.map(() => '?').join(',')})`);
        params.push(...categories);
      }
      if (hasAgentRestriction) {
        conds.push(
          `EXISTS (SELECT 1 FROM artifact_events ae WHERE ae.artifact_id = a.id AND ae.agent_type IN (${effectiveAgents.map(() => '?').join(',')}))`
        );
        params.push(...effectiveAgents);
      }
      if (roles && roles.length > 0) {
        conds.push(`a.role IN (${roles.map(() => '?').join(',')})`);
        params.push(...roles);
      } else if (producedOnly) {
        conds.push(
          `(a.role = 'deliverable' OR (a.category IN ('code', 'other') AND a.role = 'support'))`
        );
      }
    };

    const matchedRows: Array<{ artifact_id: string; snippet: string }> = [];
    const seenIds = new Set<string>();
    const pushUnique = (rows: Array<{ artifact_id: string; snippet: string }>) => {
      for (const r of rows) {
        if (!seenIds.has(r.artifact_id)) {
          seenIds.add(r.artifact_id);
          matchedRows.push(r);
          if (matchedRows.length >= limit) break;
        }
      }
    };

    if (!trimmed) {
      const conds: string[] = ['1=1'];
      const params: Array<string | number> = [];
      buildFilterClauses(conds, params);
      params.push(limit);
      const rows = this.db
        .prepare(`
          SELECT a.id AS artifact_id, COALESCE(NULLIF(a.purpose, ''), a.canonical_path) AS snippet
          FROM artifacts a
          WHERE ${conds.join(' AND ')}
          ORDER BY CASE WHEN a.status_flag = 'final' THEN 0 ELSE 1 END,
                   CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE a.last_seen_ms END DESC,
                   a.id ASC
          LIMIT ?
        `)
        .all(...params) as Array<{ artifact_id: string; snippet: string }>;
      pushUnique(rows);
    } else {
      const qLower = trimmed.toLowerCase();
      // 1. FTS5 trigram path for >= 3 chars with inline artifact filters BEFORE LIMIT
      if (trimmed.length >= 3) {
        const escapedFts = `"${trimmed.replace(/"/g, '""')}"`;
        const ftsConds: string[] = ['search_fts MATCH ?'];
        const ftsParams: Array<string | number> = [escapedFts];
        buildFilterClauses(ftsConds, ftsParams);
        ftsParams.push(qLower, limit * 2);
        try {
          const ftsRows = this.db
            .prepare(`
              SELECT search_fts.artifact_id AS artifact_id,
                     snippet(search_fts, -1, '【', '】', '…', 18) AS snippet
              FROM search_fts
              JOIN artifacts a ON a.id = search_fts.artifact_id
              WHERE ${ftsConds.join(' AND ')}
              ORDER BY CASE WHEN instr(lower(a.file_name), ?) > 0 THEN 0 ELSE 1 END,
                       bm25(search_fts, 0, 6.0, 2.0, 3.0, 3.5, 4.0, 2.5, 5.0) ASC,
                       CASE WHEN a.status_flag = 'final' THEN 0 ELSE 1 END,
                       CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE a.last_seen_ms END DESC,
                       a.id ASC
              LIMIT ?
            `)
            .all(...ftsParams) as Array<{ artifact_id: string; snippet: string }>;
          pushUnique(ftsRows);
        } catch {
          // Fallback to LIKE below
        }
      }

      // 2. LIKE path (1-2 chars, literal wildcards/symbols, or empty FTS5 fallback)
      if (matchedRows.length === 0) {
        const like = `%${escapeLikePattern(trimmed)}%`;
        const likeConds: string[] = [];
        const likeParams: Array<string | number> = [];
        buildFilterClauses(likeConds, likeParams);
        const filterSql = likeConds.length > 0 ? `${likeConds.join(' AND ')} AND ` : '';
        const rows = this.db
          .prepare(`
            SELECT
              a.id AS artifact_id,
              COALESCE(
                NULLIF(a.user_note, ''),
                NULLIF(a.purpose, ''),
                (
                  SELECT COALESCE(NULLIF(e2.prompt_snippet, ''), NULLIF(e2.agent_summary, ''), s2.title)
                  FROM artifact_events e2
                  LEFT JOIN sessions s2 ON s2.id = e2.session_id
                  WHERE e2.artifact_id = a.id
                    AND (
                      e2.prompt_snippet LIKE ? ESCAPE '\\'
                      OR e2.agent_summary LIKE ? ESCAPE '\\'
                      OR s2.title LIKE ? ESCAPE '\\'
                    )
                  ORDER BY e2.occurred_at_ms DESC
                  LIMIT 1
                ),
                a.canonical_path
              ) AS snippet
            FROM artifacts a
            WHERE ${filterSql}(
              a.file_name LIKE ? ESCAPE '\\'
              OR a.canonical_path LIKE ? ESCAPE '\\'
              OR a.user_note LIKE ? ESCAPE '\\'
              OR a.purpose LIKE ? ESCAPE '\\'
              OR EXISTS (
                SELECT 1
                FROM artifact_events e
                LEFT JOIN sessions s ON s.id = e.session_id
                WHERE e.artifact_id = a.id
                  AND (
                    e.prompt_snippet LIKE ? ESCAPE '\\'
                    OR e.agent_summary LIKE ? ESCAPE '\\'
                    OR s.title LIKE ? ESCAPE '\\'
                  )
              )
            )
            ORDER BY
              CASE
                WHEN a.file_name LIKE ? ESCAPE '\\' THEN 0
                WHEN a.user_note LIKE ? ESCAPE '\\' OR a.purpose LIKE ? ESCAPE '\\' THEN 1
                ELSE 2
              END,
              CASE WHEN a.status_flag = 'final' THEN 0 ELSE 1 END,
              CASE WHEN a.mtime_ms > 0 THEN a.mtime_ms ELSE a.last_seen_ms END DESC,
              a.id ASC
            LIMIT ?
          `)
          .all(
            like,
            like,
            like,
            ...likeParams,
            like,
            like,
            like,
            like,
            like,
            like,
            like,
            like,
            like,
            like,
            limit
          ) as Array<{ artifact_id: string; snippet: string }>;
        pushUnique(rows);
      }
    }

    if (matchedRows.length === 0) return [];

    const snippetMap = new Map(matchedRows.map((r) => [r.artifact_id, r.snippet]));
    const artMap = this.getArtifactsWithContextByIds(matchedRows.map((r) => r.artifact_id));

    const qLower = trimmed.toLowerCase();
    const results: SearchResultDTO[] = [];
    for (const m of matchedRows) {
      const art = artMap.get(m.artifact_id);
      if (!art) continue;
      let matchedIn: SearchResultDTO['matchedIn'] = 'prompt';
      if (!qLower || art.fileName.toLowerCase().includes(qLower)) matchedIn = 'filename';
      else if (art.userNote.toLowerCase().includes(qLower) || art.purpose.toLowerCase().includes(qLower)) matchedIn = 'note';
      else if (art.canonicalPath.toLowerCase().includes(qLower)) matchedIn = 'path';
      else if (art.latestSessionTitle.toLowerCase().includes(qLower)) matchedIn = 'session';

      results.push({
        artifact: art,
        snippet: truncateSnippet(
          (trimmed ? snippetMap.get(m.artifact_id) : '') || art.purpose || art.latestPrompt || art.latestSessionTitle || art.canonicalPath,
          160
        ),
        matchedIn,
      });
      if (results.length >= limit) break;
    }
    return results;
  }

  // --- Collections CRUD ---

  listCollections(): CollectionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM collections ORDER BY updated_at_ms DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ''),
      color: String(r.color ?? '#6366f1'),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));
  }

  createCollection(input: { name: string; description?: string; color?: string }): CollectionRecord {
    const now = Date.now();
    const id = stableId('col', input.name, String(now), String(Math.random()));
    this.db
      .prepare(
        `INSERT INTO collections (id, name, description, color, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.name.trim(), input.description?.trim() ?? '', input.color ?? '#6366f1', now, now);

    // Create default research paper / dossier structure starter nodes
    return {
      id,
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      color: input.color ?? '#6366f1',
      createdAtMs: now,
      updatedAtMs: now,
    };
  }

  deleteCollection(id: string): void {
    this.db.prepare('DELETE FROM collections WHERE id = ?').run(id);
  }

  listCollectionNodes(collectionId: string): CollectionNodeRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM collection_nodes WHERE collection_id = ? ORDER BY sort_order ASC, name ASC')
      .all(collectionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      collectionId: String(r.collection_id),
      parentNodeId: r.parent_node_id ? String(r.parent_node_id) : null,
      name: String(r.name),
      sortOrder: Number(r.sort_order ?? 0),
    }));
  }

  createCollectionNode(input: { collectionId: string; parentNodeId?: string | null; name: string }): CollectionNodeRecord {
    const id = stableId('cnode', input.collectionId, input.name, String(Date.now()), String(Math.random()));
    const maxOrder = (
      this.db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM collection_nodes WHERE collection_id = ?')
        .get(input.collectionId) as { m: number }
    ).m;
    this.db
      .prepare(
        `INSERT INTO collection_nodes (id, collection_id, parent_node_id, name, sort_order)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(id, input.collectionId, input.parentNodeId ?? null, input.name.trim(), maxOrder + 1);
    this.db.prepare('UPDATE collections SET updated_at_ms = ? WHERE id = ?').run(Date.now(), input.collectionId);
    return {
      id,
      collectionId: input.collectionId,
      parentNodeId: input.parentNodeId ?? null,
      name: input.name.trim(),
      sortOrder: maxOrder + 1,
    };
  }

  deleteCollectionNode(nodeId: string): void {
    this.db.prepare('DELETE FROM collection_nodes WHERE id = ?').run(nodeId);
  }

  listCollectionItems(collectionId: string): CollectionItemRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM collection_items WHERE collection_id = ? ORDER BY sort_order ASC, created_at_ms DESC')
      .all(collectionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      collectionId: String(r.collection_id),
      nodeId: r.node_id ? String(r.node_id) : null,
      itemType: String(r.item_type) as 'artifact' | 'session',
      refId: String(r.ref_id),
      customLabel: String(r.custom_label ?? ''),
      note: String(r.note ?? ''),
      sortOrder: Number(r.sort_order ?? 0),
      createdAtMs: Number(r.created_at_ms),
    }));
  }

  addCollectionItem(input: {
    collectionId: string;
    nodeId?: string | null;
    itemType: 'artifact' | 'session';
    refId: string;
    customLabel?: string;
    note?: string;
  }): CollectionItemRecord {
    const now = Date.now();
    const nodeId = input.nodeId ?? null;
    const customLabel = input.customLabel?.trim() ?? '';
    const note = input.note?.trim() ?? '';

    const existing = (
      nodeId === null
        ? this.db
            .prepare(
              'SELECT * FROM collection_items WHERE collection_id = ? AND node_id IS NULL AND item_type = ? AND ref_id = ?'
            )
            .get(input.collectionId, input.itemType, input.refId)
        : this.db
            .prepare(
              'SELECT * FROM collection_items WHERE collection_id = ? AND node_id = ? AND item_type = ? AND ref_id = ?'
            )
            .get(input.collectionId, nodeId, input.itemType, input.refId)
    ) as Record<string, unknown> | undefined;

    if (existing) {
      const existingId = String(existing.id);
      const nextLabel = customLabel || String(existing.custom_label ?? '');
      const nextNote = note || String(existing.note ?? '');
      this.db
        .prepare('UPDATE collection_items SET custom_label = ?, note = ? WHERE id = ?')
        .run(nextLabel, nextNote, existingId);
      this.db.prepare('UPDATE collections SET updated_at_ms = ? WHERE id = ?').run(now, input.collectionId);
      return {
        id: existingId,
        collectionId: String(existing.collection_id),
        nodeId,
        itemType: String(existing.item_type) as 'artifact' | 'session',
        refId: String(existing.ref_id),
        customLabel: nextLabel,
        note: nextNote,
        sortOrder: Number(existing.sort_order ?? 0),
        createdAtMs: Number(existing.created_at_ms ?? now),
      };
    }

    let id = stableId('citem', input.collectionId, nodeId ?? 'root', input.itemType, input.refId);
    const idUsed = this.db.prepare('SELECT 1 FROM collection_items WHERE id = ?').get(id);
    if (idUsed) {
      id = stableId('citem', input.collectionId, nodeId ?? 'root', input.itemType, input.refId, String(now));
    }

    this.db
      .prepare(
        `INSERT INTO collection_items (
           id, collection_id, node_id, item_type, ref_id, custom_label, note, sort_order, created_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(id, input.collectionId, nodeId, input.itemType, input.refId, customLabel, note, now);
    this.db.prepare('UPDATE collections SET updated_at_ms = ? WHERE id = ?').run(now, input.collectionId);
    return {
      id,
      collectionId: input.collectionId,
      nodeId,
      itemType: input.itemType,
      refId: input.refId,
      customLabel,
      note,
      sortOrder: 0,
      createdAtMs: now,
    };
  }

  removeCollectionItem(itemId: string): void {
    this.db.prepare('DELETE FROM collection_items WHERE id = ?').run(itemId);
  }

  private mapProjectRow(r: Record<string, unknown>): ProjectRecord {
    return {
      id: String(r.id),
      agentType: String(r.agent_type) as AgentType,
      externalId: String(r.external_id),
      name: String(r.name),
      rootPath: String(r.root_path),
      unifiedKey: String(r.unified_key),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    };
  }

  private mapSessionRow(r: Record<string, unknown>): SessionRecord {
    return {
      id: String(r.id),
      agentType: String(r.agent_type) as AgentType,
      externalId: String(r.external_id),
      projectId: r.project_id ? String(r.project_id) : null,
      parentSessionId: r.parent_session_id ? String(r.parent_session_id) : null,
      title: String(r.title ?? ''),
      preview: String(r.preview ?? ''),
      cwd: String(r.cwd ?? ''),
      model: String(r.model ?? ''),
      archived: Boolean(r.archived),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    };
  }

  private mapArtifactRow(r: Record<string, unknown>): ArtifactRecord {
    return {
      id: String(r.id),
      canonicalPath: String(r.canonical_path),
      fileName: String(r.file_name),
      ext: String(r.ext ?? ''),
      category: String(r.category ?? 'other') as ArtifactCategory,
      mimeType: String(r.mime_type ?? 'application/octet-stream'),
      fileSize: Number(r.file_size ?? 0),
      mtimeMs: Number(r.mtime_ms ?? 0),
      existsOnDisk: Boolean(r.exists_on_disk),
      contentHash: String(r.content_hash ?? ''),
      statusFlag: String(r.status_flag ?? 'none') as ArtifactStatus,
      userNote: String(r.user_note ?? ''),
      role: (String(r.role || 'unknown') as ArtifactRole),
      userRoleOverride: (String(r.user_role_override ?? '') as ArtifactRole | ''),
      reasonCodes: parseReasonCodes(r.reason_codes),
      groupId: String(r.group_id ?? ''),
      purpose: String(r.purpose ?? ''),
      origin: (String(r.origin || 'unknown') as ArtifactOrigin),
      firstSeenMs: Number(r.first_seen_ms ?? 0),
      lastSeenMs: Number(r.last_seen_ms ?? 0),
    };
  }

  private mapArtifactWithContext(r: Record<string, unknown>): ArtifactWithContext {
    const agentsCsv = String(r.agents_csv ?? '');
    const agents = agentsCsv
      ? (agentsCsv.split(',').filter(Boolean) as AgentType[])
      : [];
    return {
      ...this.mapArtifactRow(r),
      agents,
      sessionCount: Number(r.session_count ?? 0),
      latestEventType: r.latest_event_type ? (String(r.latest_event_type) as ArtifactEventRecord['eventType']) : null,
      latestConfidence: Number(r.latest_confidence ?? 0),
      latestPrompt: String(r.latest_prompt ?? ''),
      latestSessionId: r.latest_session_id ? String(r.latest_session_id) : null,
      latestSessionTitle: String(r.latest_session_title ?? ''),
      latestOccurredAtMs: Number(r.latest_occurred_at_ms ?? r.last_seen_ms ?? 0),
    };
  }
}
