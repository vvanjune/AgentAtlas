import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AtlasDatabase,
  computeUnifiedProjectKey,
  isCloudDatalessFile,
  isPathWithin,
  isProcessOrIntermediateArtifact,
  normalizeFilePath,
  shouldIgnoreArtifactPath,
  stableId,
  type AgentType,
  type ArtifactActivity,
  type ArtifactOrigin,
  type ArtifactRole,
} from '@agent-atlas/core';
import type { RecordArtifactParams } from '../base.js';
import { extractScriptOutputPathsFromSource } from './artifact-extractor.js';

export interface ManifestItemSpec {
  path: string;
  role?: ArtifactRole;
  activity?: ArtifactActivity;
  groupId?: string;
  purpose?: string;
  sha256?: string;
}

export interface ArtifactManifestV1 {
  schemaVersion: number;
  projectId?: string;
  taskId?: string;
  sessionId?: string;
  generatedAt?: string;
  cwd?: string;
  items: ManifestItemSpec[];
}

export interface BackfillStats {
  manifestsParsed: number;
  manifestItemsIndexed: number;
  buildRecordsParsed: number;
  readmeDocsParsed: number;
  scriptsBackfilled: number;
  historicalItemsRecovered: number;
  removedBatchArtifactIds: string[];
}

const VALID_ROLES = new Set<ArtifactRole>(['deliverable', 'support', 'reference', 'process', 'unknown']);
const VALID_ACTIVITIES = new Set<ArtifactActivity>([
  'generated',
  'modified',
  'acquired',
  'copied',
  'viewed',
  'unknown',
]);

const HISTORICAL_DOC_PATTERNS = [
  /^00_先看这里.*\.md$/i,
  /^00_先读我.*\.md$/i,
  /^00_阅读说明与更新清单\.md$/i,
  /^图注与使用说明\.md$/i,
  /^图目录\.md$/i,
  /^表目录\.md$/i,
  /^分析说明\.md$/i,
  /^阅读说明与核查结果\.md$/i,
  /^版本说明\.txt$/i,
  /^readme\.md$/i,
];

const BACKFILL_DELIVERABLE_EXTS = new Set([
  '.ris', '.bib', '.enw', '.png', '.svg', '.pdf', '.tif', '.tiff', '.jpg', '.jpeg',
  '.csv', '.xlsx', '.xls', '.docx', '.pptx', '.html',
]);

const SKIP_BACKFILL_LINE_HINTS = [
  '仅预览',
  '仅作预览',
  '不要重复导入',
  '不要导入',
  '原始输入',
  '原始收集表',
  '过程截图',
  '自检截图',
  '临时文件',
  '备用备份',
];

const HOME = os.homedir();
const BROAD_ROOTS = new Set([
  '/',
  HOME,
  path.join(HOME, 'Desktop'),
  path.join(HOME, 'Documents'),
  path.join(HOME, 'Downloads'),
  path.join(HOME, 'Library'),
]);

function isSafeProjectDir(dir: string): boolean {
  if (!dir) return false;
  const norm = path.normalize(dir);
  if (BROAD_ROOTS.has(norm) || norm === path.parse(norm).root) return false;
  if (norm.includes(path.join('Library', 'Mobile Documents'))) return false;
  if (norm.includes('node_modules') || norm.includes('.git') || norm.includes('-build-work')) return false;
  return true;
}

function safeReadTextFile(filePath: string, maxBytes = 64 * 1024): { text: string; mtimeMs: number } | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0 || st.size > maxBytes || isCloudDatalessFile(st)) return null;
    const text = fs.readFileSync(filePath, 'utf8');
    return { text, mtimeMs: Math.floor(st.mtimeMs) };
  } catch {
    return null;
  }
}

function computeFileSha256(filePath: string, maxBytes = 10 * 1024 * 1024): string | null {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size > maxBytes || isCloudDatalessFile(st)) return null;
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return null;
  }
}

function parseIsoMs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? Math.floor(raw) : Math.floor(raw * 1000);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallbackMs;
}

export function parseArtifactManifestFile(manifestPath: string): ArtifactManifestV1 | null {
  const read = safeReadTextFile(manifestPath, 256 * 1024);
  if (!read) return null;
  try {
    const data = JSON.parse(read.text) as Record<string, unknown>;
    if (!data || typeof data !== 'object') return null;
    const schemaVersion = Number(data.schemaVersion ?? 1);
    if (schemaVersion !== 1 || !Array.isArray(data.items)) return null;
    const items: ManifestItemSpec[] = [];
    for (const raw of data.items) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as Record<string, unknown>;
      if (typeof rec.path !== 'string' || !rec.path.trim()) continue;
      const role = typeof rec.role === 'string' && VALID_ROLES.has(rec.role as ArtifactRole)
        ? (rec.role as ArtifactRole)
        : 'deliverable';
      const activity = typeof rec.activity === 'string' && VALID_ACTIVITIES.has(rec.activity as ArtifactActivity)
        ? (rec.activity as ArtifactActivity)
        : 'generated';
      items.push({
        path: rec.path.trim(),
        role,
        activity,
        groupId: typeof rec.groupId === 'string' ? rec.groupId.trim() : undefined,
        purpose: typeof rec.purpose === 'string' ? rec.purpose.trim() : undefined,
        sha256: typeof rec.sha256 === 'string' ? rec.sha256.trim().toLowerCase() : undefined,
      });
    }
    return {
      schemaVersion,
      projectId: typeof data.projectId === 'string' ? data.projectId.trim() : undefined,
      taskId: typeof data.taskId === 'string' ? data.taskId.trim() : undefined,
      sessionId: typeof data.sessionId === 'string' ? data.sessionId.trim() : undefined,
      generatedAt: typeof data.generatedAt === 'string' ? data.generatedAt.trim() : undefined,
      cwd: typeof data.cwd === 'string' ? data.cwd.trim() : undefined,
      items,
    };
  } catch {
    return null;
  }
}

interface SessionLookupRow {
  id: string;
  agent_type: AgentType;
  external_id: string;
  project_id: string | null;
  cwd: string;
  created_at_ms: number;
  updated_at_ms: number;
}

function resolveSessionForManifest(
  db: AtlasDatabase,
  sessions: SessionLookupRow[],
  opts: {
    explicitSessionId?: string;
    cwd?: string;
    targetDir: string;
    occurredAtMs: number;
    fallbackTitle: string;
    exactOnly?: boolean;
  }
): { sessionId: string; agentType: AgentType; boundExact: boolean } {
  // 1. Exact match by CODEX_THREAD_ID / external session id
  if (opts.explicitSessionId) {
    const exact = sessions.find(
      (s) => s.external_id === opts.explicitSessionId || s.id === opts.explicitSessionId
    );
    if (exact) {
      return { sessionId: exact.id, agentType: exact.agent_type, boundExact: true };
    }
  }

  // 2. Closest session working on this directory / cwd around occurredAtMs
  const normDir = path.normalize(opts.targetDir);
  const normCwd = opts.cwd ? path.normalize(opts.cwd) : '';
  const dirCandidates = sessions.filter((s) => {
    if (!s.cwd) return false;
    const sc = path.normalize(s.cwd);
    return (
      isPathWithin(sc, normDir) || isPathWithin(sc, normCwd)
    );
  });

  if (!opts.exactOnly && dirCandidates.length > 0) {
    let best = dirCandidates[0];
    let bestDist = Infinity;
    for (const s of dirCandidates) {
      // Prefer sessions whose active interval brackets occurredAtMs
      const dist =
        opts.occurredAtMs >= s.created_at_ms - 300_000 && opts.occurredAtMs <= s.updated_at_ms + 3_600_000
          ? 0
          : Math.min(Math.abs(opts.occurredAtMs - s.updated_at_ms), Math.abs(opts.occurredAtMs - s.created_at_ms));
      if (dist < bestDist) {
        bestDist = dist;
        best = s;
      }
    }
    // Accept time-matched candidate within 48h
    if (bestDist <= 48 * 3_600_000) {
      return { sessionId: best.id, agentType: best.agent_type, boundExact: false };
    }
  }

  // 3. Project-level fallback session (never mis-attribute to an unrelated conversation)
  const knownProject = !opts.exactOnly ? undefined : (db.db.prepare(`
    SELECT id, root_path, name FROM projects WHERE agent_type = 'codex' AND root_path <> ''
    ORDER BY length(root_path) DESC, external_id LIKE 'manifest:%', id
  `).all() as Array<{ id: string; root_path: string; name: string }>)
    .find(project => isPathWithin(project.root_path, normCwd || normDir));
  const unified = computeUnifiedProjectKey(opts.cwd || opts.targetDir);
  const projId = knownProject?.id ?? stableId('proj', 'codex', 'manifest', unified.unifiedKey);
  if (!knownProject) db.upsertProject({
    id: projId,
    agentType: 'codex',
    externalId: `manifest:${unified.unifiedKey}`,
    name: unified.displayName,
    rootPath: unified.rootPath,
    unifiedKey: unified.unifiedKey,
    createdAtMs: opts.occurredAtMs,
    updatedAtMs: opts.occurredAtMs,
  });
  const fallbackKey = opts.exactOnly ? projId : unified.unifiedKey;
  const fallbackSessionId = stableId('sess', 'codex', 'manifest_project', fallbackKey);
  db.upsertSession({
    id: fallbackSessionId,
    agentType: 'codex',
    externalId: `manifest_project:${fallbackKey}`,
    projectId: projId,
    parentSessionId: null,
    title: opts.exactOnly ? '项目交付 · 原聊天待关联' : opts.fallbackTitle,
    preview: `由清单或构建记录登记（${knownProject?.name ?? unified.displayName}）`,
    cwd: knownProject?.root_path ?? unified.rootPath,
    model: '',
    archived: false,
    createdAtMs: opts.occurredAtMs,
    updatedAtMs: opts.occurredAtMs,
  });
  return { sessionId: fallbackSessionId, agentType: 'codex', boundExact: false };
}

function isHistoricalDocName(fileName: string): boolean {
  return HISTORICAL_DOC_PATTERNS.some((re) => re.test(fileName));
}

function extractEntriesFromHistoricalDoc(
  docText: string,
  docDir: string
): Array<{ filePath: string; purpose: string; isSupport: boolean }> {
  const results = new Map<string, { filePath: string; purpose: string; isSupport: boolean }>();
  const lines = docText.split('\n');

  // Pre-list files in docDir (single shallow level) so we can match exact file names mentioned in Chinese prose/tables
  let dirFileMap = new Map<string, string>();
  try {
    const entries = fs.readdirSync(docDir, { withFileTypes: true });
    for (const e of entries.slice(0, 200)) {
      if (!e.isFile() || e.name.startsWith('.')) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!BACKFILL_DELIVERABLE_EXTS.has(ext)) continue;
      dirFileMap.set(e.name, path.join(docDir, e.name));
    }
  } catch {
    return [];
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length > 800) continue;
    const isSkipLine = SKIP_BACKFILL_LINE_HINTS.some((h) => line.includes(h));

    // 1. Markdown table row: | filename | purpose |
    if (line.startsWith('|') && line.endsWith('|')) {
      const cells = line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim().replace(/^`|`$/g, ''));
      if (cells.length >= 2 && !/^[-:\s]+$/.test(cells[0])) {
        const candidateName = cells[0].replace(/^\*\*(.+)\*\*$/, '$1').trim();
        const purposeText = cells.slice(1).join(' · ').replace(/\*\*/g, '').trim();
        const resolved =
          dirFileMap.get(candidateName) ??
          (path.extname(candidateName) && BACKFILL_DELIVERABLE_EXTS.has(path.extname(candidateName).toLowerCase())
            ? normalizeFilePath(candidateName, docDir)
            : null);

        if (resolved && !shouldIgnoreArtifactPath(resolved) && fs.existsSync(resolved)) {
          const isSupport =
            isSkipLine ||
            /复算|备份|仅供.*核对|备用|不要重复导入|原预印本/.test(purposeText) ||
            /\.json$/i.test(resolved);
          if (!isSkipLine || isSupport) {
            results.set(resolved, {
              filePath: resolved,
              purpose: purposeText.slice(0, 160),
              isSupport,
            });
          }
          continue;
        }
      }
    }

    if (isSkipLine) continue;

    // 2. Direct filename mentions from docDir in prose/bullet lists
    for (const [fname, fullPath] of dirFileMap.entries()) {
      if (results.has(fullPath)) continue;
      if (line.includes(fname)) {
        const isSupport = /复算|辅助|核查日志|不要重复导入|原预印本/.test(line);
        results.set(fullPath, {
          filePath: fullPath,
          purpose: '',
          isSupport,
        });
      }
    }
  }

  return Array.from(results.values());
}

/**
 * Runs Tier 0 `artifact-manifest.json` ingestion, structured build-record JSON ingestion
 * (e.g. `催填图表构建记录_*.json`), and targeted historical README/script backfill.
 * Strictly read-only and skips broad home/Desktop roots and iCloud dataless files.
 */
export function runManifestAndHistoricalBackfill(
  db: AtlasDatabase,
  recordArtifact: (params: RecordArtifactParams) => string | null,
  options?: { forceFull?: boolean }
): BackfillStats {
  const stats: BackfillStats = {
    manifestsParsed: 0,
    manifestItemsIndexed: 0,
    buildRecordsParsed: 0,
    readmeDocsParsed: 0,
    scriptsBackfilled: 0,
    historicalItemsRecovered: 0,
    removedBatchArtifactIds: [],
  };

  const sessions = db.db
    .prepare('SELECT id, agent_type, external_id, project_id, cwd, created_at_ms, updated_at_ms FROM sessions')
    .all() as unknown as SessionLookupRow[];

  const projectRoots = db.db
    .prepare("SELECT DISTINCT root_path FROM projects WHERE root_path <> ''")
    .all() as Array<{ root_path: string }>;
  const indexedManifests = db.db.prepare("SELECT manifest_path FROM delivery_batches WHERE source = 'manifest'")
    .all() as Array<{manifest_path: string}>;

  const knownArtifactDirs = new Set<string>();
  const existingArts = db.db
    .prepare('SELECT id, canonical_path, file_name, ext, exists_on_disk FROM artifacts WHERE exists_on_disk = 1')
    .all() as Array<{ id: string; canonical_path: string; file_name: string; ext: string; exists_on_disk: number }>;

  const manifestPaths = new Set(indexedManifests.map(row => row.manifest_path));
  const buildRecordPaths = new Set<string>();
  const docPaths = new Set<string>();
  const scriptArts: Array<{ id: string; canonicalPath: string; ext: string }> = [];

  for (const a of existingArts) {
    const dir = path.dirname(a.canonical_path);
    if (isSafeProjectDir(dir)) knownArtifactDirs.add(dir);
    if (a.file_name === 'artifact-manifest.json') {
      manifestPaths.add(a.canonical_path);
    } else if (a.file_name.includes('构建记录') && a.ext === '.json') {
      buildRecordPaths.add(a.canonical_path);
    } else if (isHistoricalDocName(a.file_name)) {
      docPaths.add(a.canonical_path);
    } else if ((a.ext === '.r' || a.ext === '.py') && isSafeProjectDir(dir)) {
      scriptArts.push({ id: a.id, canonicalPath: a.canonical_path, ext: a.ext });
    }
  }

  // Shallow discovery in known project roots (root, outputs/*, 04_构建记录/) + known artifact dirs
  const scanDirForSpecialFiles = (dir: string, depth: number) => {
    if (!isSafeProjectDir(dir) || depth > 2) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.slice(0, 200)) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isFile()) {
        if (e.name === 'artifact-manifest.json') manifestPaths.add(full);
        else if (e.name.includes('构建记录') && e.name.endsWith('.json')) buildRecordPaths.add(full);
        else if (depth > 0 && isHistoricalDocName(e.name)) docPaths.add(full);
      } else if (e.isDirectory() && depth < 2) {
        if (
          depth === 0 &&
          (e.name === 'outputs' ||
            e.name === '04_构建记录' ||
            e.name === '综合分析汇报' ||
            e.name.startsWith('引用信息核验') ||
            e.name.startsWith('英文引用库') ||
            e.name.startsWith('纳入') ||
            e.name.startsWith('补充文献'))
        ) {
          scanDirForSpecialFiles(full, depth + 1);
        } else if (depth === 1) {
          scanDirForSpecialFiles(full, depth + 1);
        }
      }
    }
  };

  for (const pr of projectRoots) {
    scanDirForSpecialFiles(pr.root_path, 0);
  }
  const MANIFEST_SKIP_DIRS = new Set([
    'node_modules',
    'dist',
    'release',
    'build',
    'vendor',
    'venv',
    '__pycache__',
    'target',
    'out',
    'coverage',
    'Pods',
    'DerivedData',
  ]);
  const MANIFEST_SCAN_MAX_DEPTH = 4;
  const MANIFEST_SCAN_MAX_DIRS = 400;
  const MANIFEST_SCAN_BUDGET_MS = 250;
  const MANIFEST_LARGE_ROOT_COOLDOWN_MS = 10 * 60 * 1000;
  const nowMs = Date.now();
  const visited = new Set<string>();
  let totalBudgetHit = false;
  const scanStartMs = Date.now();

  const discoverManifests = (dir: string, depth: number, rootVisited: { count: number; hitLimit: boolean }) => {
    if (depth > MANIFEST_SCAN_MAX_DEPTH || visited.has(dir) || !isSafeProjectDir(dir)) return;
    if (visited.size >= MANIFEST_SCAN_MAX_DIRS || Date.now() - scanStartMs >= MANIFEST_SCAN_BUDGET_MS) {
      rootVisited.hitLimit = true;
      totalBudgetHit = true;
      return;
    }
    visited.add(dir);
    rootVisited.count++;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some(entry => entry.isFile() && entry.name === 'artifact-manifest.json')) {
      manifestPaths.add(path.join(dir, 'artifact-manifest.json'));
    }
    for (const entry of entries.slice(0, 200)) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || MANIFEST_SKIP_DIRS.has(entry.name)) continue;
      if (visited.size >= MANIFEST_SCAN_MAX_DIRS || Date.now() - scanStartMs >= MANIFEST_SCAN_BUDGET_MS) {
        rootVisited.hitLimit = true;
        totalBudgetHit = true;
        break;
      }
      const child = path.join(dir, entry.name);
      if (!shouldIgnoreArtifactPath(child)) discoverManifests(child, depth + 1, rootVisited);
    }
  };
  for (const project of projectRoots) {
    if (totalBudgetHit) break;
    const cooldownKey = `manifest_deep_cooldown:${project.root_path}`;
    const lastCooldownMs = Number(db.getWatermark(cooldownKey) ?? 0);
    if (!options?.forceFull && lastCooldownMs > 0 && nowMs - lastCooldownMs < MANIFEST_LARGE_ROOT_COOLDOWN_MS) {
      continue;
    }
    const rootState = { count: 0, hitLimit: false };
    discoverManifests(project.root_path, 0, rootState);
    if (rootState.hitLimit || rootState.count >= 120) {
      db.setWatermark(cooldownKey, String(nowMs));
    } else if (lastCooldownMs > 0) {
      db.setWatermark(cooldownKey, '0');
    }
  }
  for (const dir of knownArtifactDirs) {
    const mPath = path.join(dir, 'artifact-manifest.json');
    if (fs.existsSync(mPath)) manifestPaths.add(mPath);
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const e of entries.slice(0, 80)) {
        if (!e.isFile()) continue;
        if (isHistoricalDocName(e.name)) docPaths.add(path.join(dir, e.name));
        else if (e.name.includes('构建记录') && e.name.endsWith('.json')) buildRecordPaths.add(path.join(dir, e.name));
      }
    } catch {
      // ignore
    }
  }

  db.runInTransaction(() => {
    // 1. Tier 0: artifact-manifest.json
    for (const manifestPath of manifestPaths) {
      let mtimeMs = 0;
      try {
        mtimeMs = Math.floor(fs.statSync(manifestPath).mtimeMs);
      } catch {
        continue;
      }
      const manifest = parseArtifactManifestFile(manifestPath);
      if (!manifest) continue;
      stats.manifestsParsed++;

      const manifestDir = path.dirname(manifestPath);
      const occurredAtMs = parseIsoMs(manifest.generatedAt, mtimeMs);
      const batchId = stableId('delivery', 'manifest', manifestPath);
      const bound = resolveSessionForManifest(db, sessions, {
        explicitSessionId: manifest.sessionId,
        cwd: manifest.cwd,
        targetDir: manifestDir,
        occurredAtMs,
        fallbackTitle: manifest.taskId ? `清单交付：${manifest.taskId}` : `清单交付：${path.basename(manifestDir)}`,
        exactOnly: true,
      });
      const wmKey = `delivery-manifest:${manifestPath}`;
      const state = JSON.stringify([mtimeMs, bound.sessionId, manifest.items.map(item => {
        const file = normalizeFilePath(item.path, manifestDir);
        if (!file || !isPathWithin(manifestDir, file)) return null;
        try {
          const stat = fs.statSync(file);
          return [stat.mtimeMs, stat.size];
        } catch {
          return null;
        }
      })]);
      const previousState = db.getWatermark(wmKey);
      if (!options?.forceFull && previousState === state) continue;
      db.upsertDeliveryBatch({
        id: batchId,
        source: 'manifest',
        title: manifest.taskId || path.basename(manifestDir),
        generatedAtMs: occurredAtMs,
        manifestPath,
        claimedThreadId: manifest.sessionId,
      });
      const keep = new Set<string>();

      for (let i = 0; i < manifest.items.length; i++) {
        const item = manifest.items[i];
        const targetPath = normalizeFilePath(item.path, manifestDir);
        if (!targetPath || shouldIgnoreArtifactPath(targetPath)) continue;
        if (path.isAbsolute(item.path) || !isPathWithin(manifestDir, targetPath)) continue;
        try {
          const realDir = fs.realpathSync(manifestDir);
          if (fs.existsSync(targetPath) && !isPathWithin(realDir, fs.realpathSync(targetPath))) continue;
        } catch {
          continue;
        }

        let hashMismatch = false;
        if (item.sha256) {
          const actual = computeFileSha256(targetPath);
          if (actual && actual !== item.sha256) {
            hashMismatch = true;
          }
        }

        const role: ArtifactRole = item.role ?? 'deliverable';
        const activity: ArtifactActivity = item.activity ?? 'generated';
        const origin: ArtifactOrigin = activity === 'acquired' ? 'external' : 'ai';
        const reasonCode = hashMismatch
          ? 'manifest_hash_mismatch'
          : role === 'support'
            ? 'manifest_support'
            : role === 'process'
              ? 'manifest_process'
              : role === 'reference'
                ? 'manifest_reference'
                : 'manifest_delivery';

        const groupId = item.groupId ? `manifest::${manifestDir}::${item.groupId}` : undefined;
        const prior = !previousState && db.getArtifactByPath(targetPath);
        const artId = recordArtifact({
          rawPath: targetPath,
          baseCwd: manifestDir,
          sessionId: bound.sessionId,
          agentType: bound.agentType,
          eventType: activity === 'modified' ? 'modified' : 'created',
          extractionTier: 'tier0_manifest',
          confidence: bound.boundExact ? 1 : 0.6,
          activity,
          eventRole: role,
          reasonCode,
          groupId,
          purpose: item.purpose ?? '',
          origin,
          promptSnippet: manifest.taskId ? `交付清单：${manifest.taskId}` : 'artifact-manifest.json 正式交付登记',
          agentSummary: item.purpose || '',
          occurredAtMs,
          batchId,
          sourceEventId: stableId('ev', batchId, targetPath),
        });
        if (artId) {
          keep.add(artId);
          stats.manifestItemsIndexed++;
          if (prior) {
            db.db
              .prepare("DELETE FROM artifact_events WHERE artifact_id = ? AND batch_id = '' AND extraction_tier = 'tier0_manifest'")
              .run(artId);
          }
        }
      }
      stats.removedBatchArtifactIds.push(...db.removeBatchItems(batchId, keep));
      db.setWatermark(wmKey, state);
    }

    // 2. Tier 0: Structured build record JSONs (e.g. 催填图表构建记录_*.json)
    for (const jsonPath of buildRecordPaths) {
      const read = safeReadTextFile(jsonPath, 128 * 1024);
      if (!read) continue;
      const wmKey = `buildrec:${jsonPath}`;
      if (!options?.forceFull && Number(db.getWatermark(wmKey) ?? 0) >= read.mtimeMs) continue;

      let rec: Record<string, unknown>;
      try {
        rec = JSON.parse(read.text) as Record<string, unknown>;
      } catch {
        continue;
      }
      const outRaw = typeof rec.output === 'string' ? rec.output.trim() : '';
      if (!outRaw) continue;
      const outPath = normalizeFilePath(outRaw, path.dirname(jsonPath));
      if (!outPath || !fs.existsSync(outPath) || shouldIgnoreArtifactPath(outPath)) continue;

      stats.buildRecordsParsed++;
      const occurredAtMs = parseIsoMs(rec.time, read.mtimeMs);
      const bound = resolveSessionForManifest(db, sessions, {
        targetDir: path.dirname(outPath),
        occurredAtMs,
        fallbackTitle: `构建记录产出：${path.basename(path.dirname(outPath))}`,
      });

      let hashMismatch = false;
      if (typeof rec.output_sha256 === 'string' && rec.output_sha256.trim()) {
        const actual = computeFileSha256(outPath);
        if (actual && actual !== rec.output_sha256.trim().toLowerCase()) {
          hashMismatch = true;
        }
      }

      const outId = recordArtifact({
        rawPath: outPath,
        baseCwd: path.dirname(outPath),
        sessionId: bound.sessionId,
        agentType: bound.agentType,
        eventType: 'created',
        extractionTier: 'tier0_manifest',
        confidence: 1.0,
        activity: 'generated',
        eventRole: 'deliverable',
        reasonCode: hashMismatch ? 'manifest_hash_mismatch' : 'build_record_json',
        purpose: `构建记录登记的正式产出（${path.basename(jsonPath)}）`,
        origin: 'ai',
        promptSnippet: `构建记录：${path.basename(jsonPath)}`,
        occurredAtMs,
        eventDiscriminator: `buildrec_${path.basename(outPath)}`,
      });

      const srcRaw = typeof rec.source === 'string' ? rec.source.trim() : '';
      if (outId && srcRaw) {
        const srcPath = normalizeFilePath(srcRaw, path.dirname(jsonPath));
        if (srcPath && fs.existsSync(srcPath) && !shouldIgnoreArtifactPath(srcPath)) {
          const srcId = recordArtifact({
            rawPath: srcPath,
            baseCwd: path.dirname(srcPath),
            sessionId: bound.sessionId,
            agentType: bound.agentType,
            eventType: 'viewed',
            extractionTier: 'tier0_manifest',
            confidence: 0.9,
            activity: 'viewed',
            eventRole: 'reference',
            reasonCode: 'build_record_source',
            origin: 'user',
            occurredAtMs,
            eventDiscriminator: `buildsrc_${path.basename(srcPath)}`,
          });
          if (srcId) {
            db.upsertLineage({
              sourceArtifactId: srcId,
              targetArtifactId: outId,
              sessionId: bound.sessionId,
              relationType: 'derived_from',
            });
          }
        }
      }

      db.setWatermark(wmKey, String(read.mtimeMs));
    }

    // 3. Historical README / Delivery Guide backfill (e.g. 00_先看这里_导入与引用说明.md, 图注与使用说明.md)
    const findOwningSessionForFile = (filePath: string, fallbackMs: number): { sessionId: string; agentType: AgentType } => {
      const existing = db.getArtifactByPath(filePath);
      if (existing) {
        const ev = db.db
          .prepare(
            `SELECT session_id, agent_type FROM artifact_events
             WHERE artifact_id = ?
               AND event_type IN ('created', 'modified', 'command_output', 'referenced')
             ORDER BY occurred_at_ms DESC LIMIT 1`
          )
          .get(existing.id) as { session_id: string; agent_type: AgentType } | undefined;
        if (ev) return { sessionId: ev.session_id, agentType: ev.agent_type };
      }
      // Check any sibling deliverable in the same folder
      const dirPrefix = path.dirname(filePath) + path.sep;
      const sib = db.db
        .prepare(
          `SELECT e.session_id, e.agent_type
           FROM artifact_events e
           JOIN artifacts a ON a.id = e.artifact_id
           WHERE a.canonical_path LIKE ?
             AND e.event_type IN ('created', 'modified', 'command_output', 'referenced')
           ORDER BY e.occurred_at_ms DESC LIMIT 1`
        )
        .get(`${dirPrefix}%`) as { session_id: string; agent_type: AgentType } | undefined;
      if (sib) return { sessionId: sib.session_id, agentType: sib.agent_type };

      const bound = resolveSessionForManifest(db, sessions, {
        targetDir: path.dirname(filePath),
        occurredAtMs: fallbackMs,
        fallbackTitle: `历史说明回填：${path.basename(path.dirname(filePath))}`,
      });
      return { sessionId: bound.sessionId, agentType: bound.agentType };
    };

    for (const docPath of docPaths) {
      if (!isSafeProjectDir(path.dirname(docPath))) continue;
      if (isProcessOrIntermediateArtifact(docPath, path.basename(docPath), 'document')) continue;
      const read = safeReadTextFile(docPath, 64 * 1024);
      if (!read) continue;
      const wmKey = `docbackfill:${docPath}`;
      if (!options?.forceFull && Number(db.getWatermark(wmKey) ?? 0) >= read.mtimeMs) continue;

      const entries = extractEntriesFromHistoricalDoc(read.text, path.dirname(docPath));
      if (entries.length === 0) {
        db.setWatermark(wmKey, String(read.mtimeMs));
        continue;
      }

      stats.readmeDocsParsed++;
      const owner = findOwningSessionForFile(docPath, read.mtimeMs);
      for (const entry of entries) {
        let entryMtime = read.mtimeMs;
        try {
          entryMtime = Math.floor(fs.statSync(entry.filePath).mtimeMs);
        } catch {
          continue;
        }
        const artId = recordArtifact({
          rawPath: entry.filePath,
          baseCwd: path.dirname(docPath),
          sessionId: owner.sessionId,
          agentType: owner.agentType,
          eventType: 'command_output',
          extractionTier: 'tier_doc_backfill',
          confidence: 0.9,
          activity: 'generated',
          eventRole: entry.isSupport ? 'support' : 'deliverable',
          reasonCode: 'readme_backfill',
          purpose: entry.purpose,
          origin: 'ai',
          promptSnippet: `由 ${path.basename(docPath)} 交付说明登记`,
          agentSummary: entry.purpose || `从 ${path.basename(docPath)} 索引回填`,
          occurredAtMs: entryMtime,
          eventDiscriminator: `docbf_${path.basename(docPath)}_${path.basename(entry.filePath)}`,
        });
        if (artId) stats.historicalItemsRecovered++;
      }

      db.setWatermark(wmKey, String(read.mtimeMs));
    }

    // 4. Historical R / Python script static output backfill (catches `file.path(out, '各省合并结果_DL.csv')`, etc.)
    for (const sc of scriptArts) {
      const read = safeReadTextFile(sc.canonicalPath, 64 * 1024);
      if (!read) continue;
      const wmKey = `scriptbf:${sc.canonicalPath}`;
      if (!options?.forceFull && Number(db.getWatermark(wmKey) ?? 0) >= read.mtimeMs) continue;

      const outs = extractScriptOutputPathsFromSource(read.text, sc.canonicalPath, path.dirname(sc.canonicalPath));
      if (outs.length === 0) {
        db.setWatermark(wmKey, String(read.mtimeMs));
        continue;
      }

      stats.scriptsBackfilled++;
      const owner = findOwningSessionForFile(sc.canonicalPath, read.mtimeMs);
      for (const outPath of outs) {
        let outMtime = read.mtimeMs;
        try {
          outMtime = Math.floor(fs.statSync(outPath).mtimeMs);
        } catch {
          continue;
        }
        const outId = recordArtifact({
          rawPath: outPath,
          baseCwd: path.dirname(sc.canonicalPath),
          sessionId: owner.sessionId,
          agentType: owner.agentType,
          eventType: 'command_output',
          extractionTier: 'tier_doc_backfill',
          confidence: 0.85,
          activity: 'generated',
          reasonCode: 'script_static_backfill',
          origin: 'ai',
          commandSnippet: `Script output from ${path.basename(sc.canonicalPath)}`,
          occurredAtMs: outMtime,
          eventDiscriminator: `scbf_${path.basename(sc.canonicalPath)}_${path.basename(outPath)}`,
        });
        if (outId) {
          stats.historicalItemsRecovered++;
          db.upsertLineage({
            sourceArtifactId: sc.id,
            targetArtifactId: outId,
            sessionId: owner.sessionId,
            relationType: 'script_output',
          });
        }
      }

      db.setWatermark(wmKey, String(read.mtimeMs));
    }
  });

  return stats;
}
