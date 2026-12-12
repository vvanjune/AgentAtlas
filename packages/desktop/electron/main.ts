import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';
import chokidar, { type FSWatcher } from 'chokidar';
import {
  AtlasDatabase,
  getAgentDataDir,
  getDefaultAtlasDir,
  isCloudDatalessFile,
  statAndFingerprint,
  type AgentType,
  type ArtifactRole,
  type ArtifactStatus,
  type ExportRequestDTO,
  type SearchArtifactsOptions,
  type SyncProgressEvent,
  type TreeFilterOptions,
} from '@agent-atlas/core';
import {
  SyncManager,
  exportCollectionBundle,
  findRelocateCandidates,
} from '@agent-atlas/adapters';
import type { AtlasSettings, CacheStatsDTO, TextPreviewDTO } from './ipc-types.js';

// Register custom local protocol before app is ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'atlas-file',
    privileges: {
      standard: true,
      secure: true,
      bypassCSP: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;
let atlasDb: AtlasDatabase | null = null;
let syncManager: SyncManager | null = null;
let sourceWatcher: FSWatcher | null = null;
let debounceTimer: NodeJS.Timeout | null = null;
let watcherReconfigTimer: NodeJS.Timeout | null = null;
let watcherReconfigSeq = 0;
let settingsWriteChain: Promise<void> = Promise.resolve();

const execFileAsync = promisify(execFile);
const ATLAS_DIR = getDefaultAtlasDir();
if (process.env.AGENT_ATLAS_DATA_DIR) {
  const profilePath = path.join(ATLAS_DIR, 'electron-profile');
  fs.mkdirSync(profilePath, { recursive: true });
  app.setPath('userData', profilePath);
}
const THUMBS_DIR = path.join(ATLAS_DIR, 'thumbs');
const SETTINGS_PATH = path.join(ATLAS_DIR, 'settings.json');
const ALL_AGENT_TYPES: AgentType[] = ['antigravity', 'codex', 'workbuddy'];

const DEFAULT_SETTINGS: AtlasSettings = {
  enabledAgents: ['antigravity', 'codex', 'workbuddy'],
  autoSyncOnStartup: true,
  backgroundWatchEnabled: true,
  watchDebounceSec: 12,
  theme: 'dark',
  defaultLayoutView: 'canvas',
  defaultTreeMode: 'agent',
  defaultMergeMultiFormat: true,
  autoRevealOutlineSession: true,
  limitSessionsPerProject: 28,
};

let currentSettings: AtlasSettings = { ...DEFAULT_SETTINGS };

function sanitizeSettings(raw: Partial<AtlasSettings> | null | undefined): AtlasSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const enabledAgents = Array.isArray(src.enabledAgents)
    ? Array.from(new Set(src.enabledAgents.filter((a): a is AgentType => ALL_AGENT_TYPES.includes(a as AgentType))))
    : [...DEFAULT_SETTINGS.enabledAgents];

  const debounceRaw = Number(src.watchDebounceSec);
  const watchDebounceSec = Number.isFinite(debounceRaw)
    ? Math.max(5, Math.min(120, Math.round(debounceRaw)))
    : DEFAULT_SETTINGS.watchDebounceSec;

  const limitRaw = Number(src.limitSessionsPerProject);
  const limitSessionsPerProject = Number.isFinite(limitRaw)
    ? Math.max(10, Math.min(300, Math.round(limitRaw)))
    : DEFAULT_SETTINGS.limitSessionsPerProject;

  const theme =
    src.theme === 'dark' || src.theme === 'light' || src.theme === 'system'
      ? src.theme
      : DEFAULT_SETTINGS.theme;

  const defaultLayoutView =
    src.defaultLayoutView === 'canvas' || src.defaultLayoutView === 'gallery' || src.defaultLayoutView === 'deliveries'
      ? src.defaultLayoutView
      : DEFAULT_SETTINGS.defaultLayoutView;

  const defaultTreeMode =
    src.defaultTreeMode === 'agent' || src.defaultTreeMode === 'project' || src.defaultTreeMode === 'collection'
      ? src.defaultTreeMode
      : DEFAULT_SETTINGS.defaultTreeMode;

  return {
    enabledAgents,
    autoSyncOnStartup: typeof src.autoSyncOnStartup === 'boolean' ? src.autoSyncOnStartup : DEFAULT_SETTINGS.autoSyncOnStartup,
    backgroundWatchEnabled:
      typeof src.backgroundWatchEnabled === 'boolean'
        ? src.backgroundWatchEnabled
        : DEFAULT_SETTINGS.backgroundWatchEnabled,
    watchDebounceSec,
    theme,
    defaultLayoutView,
    defaultTreeMode,
    defaultMergeMultiFormat:
      typeof src.defaultMergeMultiFormat === 'boolean'
        ? src.defaultMergeMultiFormat
        : DEFAULT_SETTINGS.defaultMergeMultiFormat,
    autoRevealOutlineSession:
      typeof src.autoRevealOutlineSession === 'boolean'
        ? src.autoRevealOutlineSession
        : DEFAULT_SETTINGS.autoRevealOutlineSession,
    limitSessionsPerProject,
  };
}

function loadSettingsFromDisk(): AtlasSettings {
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8')) as Partial<AtlasSettings>;
      currentSettings = sanitizeSettings(parsed);
      return currentSettings;
    }
  } catch {
    // fallback to defaults
  }
  currentSettings = { ...DEFAULT_SETTINGS };
  return currentSettings;
}

function saveSettingsToDisk(next: AtlasSettings): AtlasSettings {
  currentSettings = sanitizeSettings(next);
  const snapshot = JSON.stringify(currentSettings, null, 2);
  // Persist asynchronously on a serialized chain so IPC never blocks the Electron UI thread
  settingsWriteChain = settingsWriteChain
    .then(async () => {
      await fs.promises.mkdir(ATLAS_DIR, { recursive: true });
      await fs.promises.writeFile(SETTINGS_PATH, snapshot, 'utf8');
    })
    .catch(() => {});
  return currentSettings;
}

const SIPS_RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.tif', '.tiff', '.bmp', '.heic']);
const SYSTEM_PREVIEW_EXTS = new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.csv', '.tsv',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.tif', '.tiff', '.bmp', '.heic',
]);
const NATIVE_RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const IMMUTABLE_IMAGE_HEADERS = {
  'Content-Type': 'image/jpeg',
  'Cache-Control': 'public, max-age=31536000, immutable',
  'Access-Control-Allow-Origin': '*',
};
const IMMUTABLE_PNG_HEADERS = {
  'Content-Type': 'image/png',
  'Cache-Control': 'public, max-age=31536000, immutable',
  'Access-Control-Allow-Origin': '*',
};

class AsyncLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const imageThumbLimiter = new AsyncLimiter(4);
const docThumbLimiter = new AsyncLimiter(3);
const inFlightThumbs = new Map<string, Promise<Buffer | null>>();
const failedThumbUntil = new Map<string, number>();

function ensureThumbsDir(): void {
  fs.mkdirSync(THUMBS_DIR, { recursive: true });
}

async function generateAndCacheThumb(
  srcPath: string,
  ext: string,
  thumbPath: string
): Promise<Buffer | null> {
  const lowerExt = ext.toLowerCase();

  // 1. macOS native CoreGraphics `sips` in an out-of-process worker (zero main-thread blocking, full Unicode support)
  if (process.platform === 'darwin' && SIPS_RASTER_EXTS.has(lowerExt)) {
    return imageThumbLimiter.run(async () => {
      const tmpOut = `${thumbPath}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp.jpg`;
      try {
        await withTimeout(
          execFileAsync('/usr/bin/sips', [
            '-Z', '560',
            '-s', 'format', 'jpeg',
            '-s', 'formatOptions', '80',
            srcPath,
            '--out', tmpOut,
          ]),
          2500
        );
        if (fs.existsSync(tmpOut)) {
          await fs.promises.rename(tmpOut, thumbPath);
          return await fs.promises.readFile(thumbPath);
        }
      } catch {
        try {
          if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
        } catch {
          // ignore
        }
      }
      return null;
    });
  }

  // 2. Fallback for webp or non-macOS raster formats via nativeImage resize
  if (NATIVE_RASTER_EXTS.has(lowerExt)) {
    return imageThumbLimiter.run(async () => {
      const rawBuf = await withTimeout(fs.promises.readFile(srcPath), 2000);
      if (!rawBuf) return null;
      const img = nativeImage.createFromBuffer(rawBuf);
      if (img.isEmpty()) return null;
      const jpg = img.resize({ width: 520 }).toJPEG(80);
      await fs.promises.writeFile(thumbPath, jpg);
      return jpg;
    });
  }

  // 3. Native OS thumbnail for PDF / DOCX / PPTX / XLSX / KEY / TIFF (strict concurrency cap = 3)
  return docThumbLimiter.run(async () => {
    const img = await withTimeout(
      nativeImage.createThumbnailFromPath(srcPath, {
        width: 440,
        height: 320,
      }),
      process.platform === 'darwin' ? 1500 : 3000
    );
    if (!img || img.isEmpty()) return null;
    const jpg = img.toJPEG(80);
    await fs.promises.writeFile(thumbPath, jpg);
    return jpg;
  });
}

function getOrBuildThumb(cacheKey: string, srcPath: string, ext: string, thumbPath: string): Promise<Buffer | null> {
  const existing = inFlightThumbs.get(cacheKey);
  if (existing) return existing;

  const p = generateAndCacheThumb(srcPath, ext, thumbPath)
    .then((buf) => {
      if (!buf) {
        failedThumbUntil.set(cacheKey, Date.now() + 60_000);
      }
      return buf;
    })
    .finally(() => {
      inFlightThumbs.delete(cacheKey);
    });
  inFlightThumbs.set(cacheKey, p);
  return p;
}

/**
 * Rasterizes the first page of a PDF safely out-of-process via macOS CoreGraphics `sips`
 * (falling back to QuickLook nativeImage) so Electron's unstable Chromium PDF plugin is never invoked.
 */
async function generateAndCachePdfPreview(srcPath: string, previewPath: string): Promise<Buffer | null> {
  return docThumbLimiter.run(async () => {
    if (process.platform === 'darwin') {
      const tmpOut = `${previewPath}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp.png`;
      try {
        await withTimeout(
          execFileAsync('/usr/bin/sips', [
            '-Z', '1440',
            '-s', 'format', 'png',
            srcPath,
            '--out', tmpOut,
          ]),
          4500
        );
        if (fs.existsSync(tmpOut)) {
          await fs.promises.rename(tmpOut, previewPath);
          return await fs.promises.readFile(previewPath);
        }
      } catch {
        try {
          if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
        } catch {
          // ignore
        }
      }
    }

    const img = await withTimeout(
      nativeImage.createThumbnailFromPath(srcPath, {
        width: 960,
        height: 1200,
      }),
      process.platform === 'darwin' ? 2500 : 4000
    );
    if (!img || img.isEmpty()) return null;
    const png = img.toPNG();
    await fs.promises.writeFile(previewPath, png);
    return png;
  });
}

function getOrBuildPdfPreview(cacheKey: string, srcPath: string, previewPath: string): Promise<Buffer | null> {
  const existing = inFlightThumbs.get(cacheKey);
  if (existing) return existing;

  const p = generateAndCachePdfPreview(srcPath, previewPath)
    .then((buf) => {
      if (!buf) {
        failedThumbUntil.set(cacheKey, Date.now() + 30_000);
      }
      return buf;
    })
    .finally(() => {
      inFlightThumbs.delete(cacheKey);
    });
  inFlightThumbs.set(cacheKey, p);
  return p;
}

/**
 * Low-priority background warmer for recent deliverable raster images so switching to Gallery is instant.
 */
function scheduleImageThumbWarmup(): void {
  setTimeout(() => {
    if (!atlasDb) return;
    ensureThumbsDir();
    let rows: Array<{ id: string; canonical_path: string; ext: string; mtime_ms: number; file_size: number }>;
    try {
      rows = atlasDb.db
        .prepare(
          `SELECT id, canonical_path, ext, mtime_ms, file_size
           FROM artifacts
           WHERE role = 'deliverable'
             AND category = 'image'
             AND exists_on_disk = 1
             AND ext IN ('.png', '.jpg', '.jpeg', '.tif', '.tiff', '.webp')
             AND file_size > 65536
           ORDER BY CASE WHEN mtime_ms > 0 THEN mtime_ms ELSE last_seen_ms END DESC
           LIMIT 90`
        )
        .all() as Array<{ id: string; canonical_path: string; ext: string; mtime_ms: number; file_size: number }>;
    } catch {
      return;
    }

    const warmLimiter = new AsyncLimiter(2);
    for (const r of rows) {
      const cacheKey = `${r.id}_${r.mtime_ms || 0}.jpg`;
      const thumbPath = path.join(THUMBS_DIR, cacheKey);
      if (fs.existsSync(thumbPath)) continue;
      void warmLimiter.run(async () => {
        try {
          const st = fs.statSync(r.canonical_path);
          if (!st.isFile() || isCloudDatalessFile(st)) return;
          await getOrBuildThumb(cacheKey, r.canonical_path, r.ext, thumbPath);
        } catch {
          // ignore
        }
      });
    }
  }, 1400);
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

function registerAtlasFileProtocol(): void {
  ensureThumbsDir();

  protocol.handle('atlas-file', async (request) => {
    try {
      const url = new URL(request.url);
      const kind = url.hostname; // 'content' | 'thumb' | 'preview'
      const artifactId = decodeURIComponent(url.pathname.replace(/^\/+/, ''));

      if (!atlasDb || !artifactId) {
        return new Response('Not found', { status: 404 });
      }

      const artifact = atlasDb.getArtifactById(artifactId);
      if (!artifact) {
        return new Response('Artifact not found', { status: 404 });
      }

      let st: fs.Stats;
      try {
        st = fs.statSync(artifact.canonicalPath);
        if (!st.isFile()) return new Response('Not a file', { status: 404 });
      } catch {
        return new Response('File missing on disk', { status: 404 });
      }

      // Never force iCloud cloud-only placeholder files to download synchronously for thumbnails/previews
      if (isCloudDatalessFile(st)) {
        return new Response('Cloud placeholder', { status: 404 });
      }

      if (kind === 'preview') {
        const cacheKey = `pdf_${artifact.id}_${artifact.mtimeMs || Math.floor(st.mtimeMs) || 0}.png`;
        const previewPath = path.join(THUMBS_DIR, cacheKey);

        if (fs.existsSync(previewPath)) {
          try {
            const cachedBuf = await fs.promises.readFile(previewPath);
            return new Response(new Uint8Array(cachedBuf), {
              status: 200,
              headers: IMMUTABLE_PNG_HEADERS,
            });
          } catch {
            // fall through to regenerate
          }
        }

        const failUntil = failedThumbUntil.get(cacheKey);
        if (failUntil && Date.now() < failUntil) {
          return new Response('No preview available', { status: 404 });
        }

        const rendered = await getOrBuildPdfPreview(cacheKey, artifact.canonicalPath, previewPath);
        if (rendered) {
          return new Response(new Uint8Array(rendered), {
            status: 200,
            headers: IMMUTABLE_PNG_HEADERS,
          });
        }
        return new Response('No preview available', { status: 404 });
      }

      if (kind === 'thumb') {
        // SVG vector images are lightweight and render crisply natively
        if (artifact.ext === '.svg') {
          const buf = await withTimeout(fs.promises.readFile(artifact.canonicalPath), 1500);
          if (buf) {
            return new Response(new Uint8Array(buf), {
              status: 200,
              headers: {
                'Content-Type': 'image/svg+xml',
                'Cache-Control': 'public, max-age=31536000, immutable',
                'Access-Control-Allow-Origin': '*',
              },
            });
          }
          return new Response('Read timeout', { status: 504 });
        }

        // Tiny web images (<= 64 KB) can be served directly with immutable cache headers
        if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(artifact.ext) && st.size <= 64 * 1024) {
          const buf = await withTimeout(fs.promises.readFile(artifact.canonicalPath), 1500);
          if (buf) {
            return new Response(new Uint8Array(buf), {
              status: 200,
              headers: {
                'Content-Type': artifact.mimeType || 'image/png',
                'Cache-Control': 'public, max-age=31536000, immutable',
                'Access-Control-Allow-Origin': '*',
              },
            });
          }
          return new Response('Read timeout', { status: 504 });
        }

        const cacheKey = `${artifact.id}_${artifact.mtimeMs || Math.floor(st.mtimeMs) || 0}.jpg`;
        const thumbPath = path.join(THUMBS_DIR, cacheKey);

        // Fast disk-cache hit (direct async read + immutable browser cache -> 0ms on scroll back)
        if (fs.existsSync(thumbPath)) {
          try {
            const cachedBuf = await fs.promises.readFile(thumbPath);
            return new Response(new Uint8Array(cachedBuf), {
              status: 200,
              headers: IMMUTABLE_IMAGE_HEADERS,
            });
          } catch {
            // fall through to regenerate
          }
        }

        // Avoid hammering QuickLook repeatedly on files that just timed out / lack thumbnails
        const failUntil = failedThumbUntil.get(cacheKey);
        if (failUntil && Date.now() < failUntil) {
          return new Response('No thumbnail available', { status: 404 });
        }

        const generated = await getOrBuildThumb(cacheKey, artifact.canonicalPath, artifact.ext, thumbPath);
        if (generated) {
          return new Response(new Uint8Array(generated), {
            status: 200,
            headers: IMMUTABLE_IMAGE_HEADERS,
          });
        }

        return new Response('No thumbnail available', { status: 404 });
      }

      // Guard against Electron 35 Chromium PDF plugin SIGTRAP crash if a PDF is ever requested directly via content://
      if (artifact.ext.toLowerCase() === '.pdf') {
        return new Response('Use atlas-file://preview for PDF rendering', {
          status: 415,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      // Full file streaming for preview (images, etc.) via zero-copy net.fetch
      return net.fetch(pathToFileURL(artifact.canonicalPath).toString());
    } catch (err) {
      return new Response(err instanceof Error ? err.message : 'Internal Error', { status: 500 });
    }
  });
}

function parseDelimitedPreview(text: string, delimiter: string): string[][] {
  const lines = text.split(/\r?\n/).slice(0, 100);
  const rows: string[][] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const cols: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        cols.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    cols.push(cur);
    rows.push(cols.slice(0, 30));
  }
  return rows;
}

function registerIpcHandlers(): void {
  const requireDb = () => {
    if (!atlasDb) throw new Error('Atlas database not initialized');
    return atlasDb;
  };
  const requireSync = () => {
    if (!syncManager) throw new Error('SyncManager not initialized');
    return syncManager;
  };

  ipcMain.handle('atlas:getOverviewStats', (_evt, enabledAgents?: AgentType[]) =>
    requireDb().getOverviewStats(enabledAgents)
  );
  ipcMain.handle('atlas:detectAgents', () => requireSync().detectAll());

  ipcMain.handle('atlas:syncAll', async (_evt, options?: { agents?: AgentType[]; forceFull?: boolean }) => {
    const targetAgents = options?.agents ?? currentSettings.enabledAgents;
    if (targetAgents.length === 0) {
      sendToRenderer('atlas:syncProgress', {
        phase: 'completed',
        message: '未启用任何 Agent 来源，请在设置中勾选至少一个来源',
        hasChanges: false,
      });
      return {} as Record<AgentType, never>;
    }
    return requireSync().syncAll({
      ...options,
      agents: targetAgents,
      onProgress: (ev: SyncProgressEvent) => sendToRenderer('atlas:syncProgress', ev),
    });
  });

  // Settings & Cache maintenance
  ipcMain.handle('atlas:getSettings', () => currentSettings);
  ipcMain.handle('atlas:updateSettings', (_evt, patch: Partial<AtlasSettings>) => {
    const prev = currentSettings;
    const saved = saveSettingsToDisk({ ...prev, ...patch });
    if (prev.theme !== saved.theme) {
      nativeTheme.themeSource = saved.theme;
    }
    const watcherChanged =
      prev.backgroundWatchEnabled !== saved.backgroundWatchEnabled ||
      prev.watchDebounceSec !== saved.watchDebounceSec ||
      prev.enabledAgents.join(',') !== saved.enabledAgents.join(',');
    if (watcherChanged) {
      scheduleWatcherReconfigure();
    }
    return saved;
  });

  ipcMain.handle('atlas:getCacheStats', async (): Promise<CacheStatsDTO> => {
    let dbSizeBytes = 0;
    try {
      const dbPath = path.join(ATLAS_DIR, 'atlas.db');
      if (fs.existsSync(dbPath)) dbSizeBytes = fs.statSync(dbPath).size;
      const walPath = `${dbPath}-wal`;
      if (fs.existsSync(walPath)) dbSizeBytes += fs.statSync(walPath).size;
    } catch {
      // ignore
    }

    let thumbCount = 0;
    let thumbSizeBytes = 0;
    try {
      if (fs.existsSync(THUMBS_DIR)) {
        const entries = await fs.promises.readdir(THUMBS_DIR);
        for (const name of entries) {
          try {
            const st = await fs.promises.stat(path.join(THUMBS_DIR, name));
            if (st.isFile()) {
              thumbCount++;
              thumbSizeBytes += st.size;
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }

    return {
      atlasDir: ATLAS_DIR,
      dbSizeBytes,
      thumbCount,
      thumbSizeBytes,
    };
  });

  ipcMain.handle('atlas:clearThumbCache', async () => {
    let clearedCount = 0;
    let freedBytes = 0;
    failedThumbUntil.clear();
    try {
      if (fs.existsSync(THUMBS_DIR)) {
        const entries = await fs.promises.readdir(THUMBS_DIR);
        for (const name of entries) {
          const full = path.join(THUMBS_DIR, name);
          try {
            const st = await fs.promises.stat(full);
            if (st.isFile()) {
              await fs.promises.unlink(full);
              clearedCount++;
              freedBytes += st.size;
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
    return { clearedCount, freedBytes };
  });

  ipcMain.handle('atlas:openAtlasDataDir', async () => {
    fs.mkdirSync(ATLAS_DIR, { recursive: true });
    const err = await shell.openPath(ATLAS_DIR);
    return err === '';
  });

  ipcMain.handle('atlas:getTree', (_evt, options: TreeFilterOptions) => requireDb().buildTree(options));
  ipcMain.handle('atlas:loadTreeOverflow', (_evt, req) => requireDb().loadTreeOverflow(req));
  ipcMain.handle('atlas:queryBranchArtifacts', (_evt, options) => requireDb().queryBranchArtifacts(options));
  ipcMain.handle('atlas:getArtifacts', (_evt, options) => requireDb().getArtifactsWithContext(options));
  ipcMain.handle('atlas:getProvenance', (_evt, artifactId: string) => {
    const db = requireDb();
    db.refreshArtifactsDiskStatus([artifactId]);
    return db.getArtifactProvenance(artifactId);
  });
  ipcMain.handle('atlas:listDeliveryBatches', (_evt, options) => requireDb().listDeliveryBatches(options));
  ipcMain.handle('atlas:openOriginalChat', async (_evt, sessionId: string) => {
    const url = requireDb().getOriginalChatLink(sessionId);
    if (!url) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('atlas:copyOriginalChatLink', (_evt, sessionId: string) => {
    const url = requireDb().getOriginalChatLink(sessionId);
    if (!url) return false;
    clipboard.writeText(url);
    return true;
  });

  ipcMain.handle(
    'atlas:updateArtifactMeta',
    (
      _evt,
      artifactId: string,
      patch: { statusFlag?: ArtifactStatus; userNote?: string; userRoleOverride?: ArtifactRole | ''; purpose?: string }
    ) => {
      return requireDb().updateArtifactMeta(artifactId, patch);
    }
  );

  ipcMain.handle('atlas:searchArtifacts', (_evt, query: string, limitOrOptions?: number | SearchArtifactsOptions) => {
    return requireDb().searchArtifacts(query, limitOrOptions);
  });

  ipcMain.handle('atlas:readTextPreview', async (_evt, artifactId: string): Promise<TextPreviewDTO> => {
    const art = requireDb().getArtifactById(artifactId);
    if (!art) return { kind: 'binary', sizeBytes: 0 };

    let st: fs.Stats;
    try {
      st = fs.statSync(art.canonicalPath);
      if (!st.isFile() || isCloudDatalessFile(st)) {
        return { kind: 'binary', sizeBytes: st.size };
      }
    } catch {
      return { kind: 'binary', sizeBytes: 0 };
    }

    const MAX_BYTES = 160 * 1024;
    const readJob = async (): Promise<TextPreviewDTO> => {
      const fh = await fs.promises.open(art.canonicalPath, 'r');
      try {
        const len = Math.min(st.size, MAX_BYTES);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, 0);
        const slice = buf.subarray(0, bytesRead);

        for (let i = 0; i < Math.min(bytesRead, 4096); i++) {
          if (slice[i] === 0) {
            return { kind: 'binary', sizeBytes: st.size };
          }
        }

        const content = slice.toString('utf8');
        if (art.ext === '.csv' || art.ext === '.tsv') {
          const rows = parseDelimitedPreview(content, art.ext === '.tsv' ? '\t' : ',');
          return { kind: 'csv', rows, truncated: st.size > MAX_BYTES, sizeBytes: st.size };
        }
        return { kind: 'text', content, truncated: st.size > MAX_BYTES, sizeBytes: st.size };
      } finally {
        await fh.close();
      }
    };

    const res = await withTimeout(readJob(), 1500);
    return res ?? { kind: 'binary', sizeBytes: st.size };
  });

  ipcMain.handle('atlas:revealInFinder', (_evt, artifactId: string) => {
    const art = requireDb().getArtifactById(artifactId);
    if (!art || !fs.existsSync(art.canonicalPath)) return false;
    shell.showItemInFolder(path.normalize(art.canonicalPath));
    return true;
  });

  ipcMain.handle('atlas:openFileExternally', async (_evt, artifactId: string) => {
    const art = requireDb().getArtifactById(artifactId);
    if (!art || !fs.existsSync(art.canonicalPath)) return false;
    const err = await shell.openPath(art.canonicalPath);
    return err === '';
  });

  ipcMain.handle('atlas:quickLookFile', async (_evt, artifactId: string) => {
    const art = requireDb().getArtifactById(artifactId);
    if (!art || !fs.existsSync(art.canonicalPath) || !mainWindow) return false;
    if (process.platform === 'darwin') {
      mainWindow.previewFile(art.canonicalPath, art.fileName);
      return true;
    }
    return SYSTEM_PREVIEW_EXTS.has(art.ext.toLowerCase()) && (await shell.openPath(art.canonicalPath)) === '';
  });

  ipcMain.handle('atlas:findRelocateCandidates', async (_evt, artifactId: string) => {
    const art = requireDb().getArtifactById(artifactId);
    if (!art) return [];
    if (process.platform === 'win32' && mainWindow) {
      const selection = await dialog.showOpenDialog(mainWindow, {
        title: '选择失联附件的新位置',
        properties: ['openFile'],
      });
      const selected = selection.filePaths[0];
      if (selection.canceled || !selected) return [];
      const fp = statAndFingerprint(selected, undefined, undefined, undefined, Boolean(art.contentHash));
      if (!fp.exists) return [];
      return [{
        path: selected,
        fileSize: fp.fileSize,
        mtimeMs: fp.mtimeMs,
        hashMatched: Boolean(art.contentHash && fp.contentHash === art.contentHash),
      }];
    }
    return findRelocateCandidates(art);
  });

  ipcMain.handle('atlas:applyRelocatePath', (_evt, artifactId: string, newPath: string) => {
    const db = requireDb();
    const existing = db.getArtifactByPath(newPath);
    if (existing && existing.id !== artifactId) {
      const choice = dialog.showMessageBoxSync({
        type: 'warning', title: '确认合并文件记录',
        message: '所选文件已有索引。合并后将共用溯源记录，无法撤销。',
        detail: newPath, buttons: ['取消', '确认合并'], defaultId: 0, cancelId: 0,
      });
      if (choice !== 1) return null;
    }
    const fp = statAndFingerprint(newPath, undefined, undefined, undefined, true);
    if (!fp.exists) return null;
    return db.relocateArtifact(artifactId, newPath, {
      exists: true,
      fileSize: fp.fileSize,
      mtimeMs: fp.mtimeMs,
      contentHash: fp.contentHash,
    });
  });

  // Collections CRUD & Export
  ipcMain.handle('atlas:listCollections', () => requireDb().listCollections());
  ipcMain.handle('atlas:createCollection', (_evt, input) => requireDb().createCollection(input));
  ipcMain.handle('atlas:deleteCollection', (_evt, id: string) => requireDb().deleteCollection(id));
  ipcMain.handle('atlas:listCollectionNodes', (_evt, collectionId: string) =>
    requireDb().listCollectionNodes(collectionId)
  );
  ipcMain.handle('atlas:createCollectionNode', (_evt, input) => requireDb().createCollectionNode(input));
  ipcMain.handle('atlas:deleteCollectionNode', (_evt, nodeId: string) => requireDb().deleteCollectionNode(nodeId));
  ipcMain.handle('atlas:addCollectionItem', (_evt, input) => requireDb().addCollectionItem(input));
  ipcMain.handle('atlas:removeCollectionItem', (_evt, itemId: string) => requireDb().removeCollectionItem(itemId));

  ipcMain.handle('atlas:chooseExportDirectory', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择文章归档导出目标文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('atlas:exportCollection', (_evt, req: ExportRequestDTO) => {
    const res = exportCollectionBundle(requireDb(), req);
    if (fs.existsSync(res.exportRoot)) {
      shell.openPath(res.exportRoot);
    }
    return res;
  });
}

function scheduleWatcherReconfigure(): void {
  if (watcherReconfigTimer) clearTimeout(watcherReconfigTimer);
  watcherReconfigTimer = setTimeout(() => {
    watcherReconfigTimer = null;
    void reconfigureBackgroundWatcher();
  }, 300);
}

async function reconfigureBackgroundWatcher(): Promise<void> {
  const seq = ++watcherReconfigSeq;

  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (sourceWatcher) {
    const old = sourceWatcher;
    sourceWatcher = null;
    try {
      await old.close();
    } catch {
      // ignore
    }
  }

  // Abort if a newer reconfigure request arrived while closing the old FSEvents watcher
  if (seq !== watcherReconfigSeq) return;

  if (!currentSettings.backgroundWatchEnabled || currentSettings.enabledAgents.length === 0) {
    return;
  }

  const candidates: string[] = [];
  if (currentSettings.enabledAgents.includes('codex')) {
    const dir = getAgentDataDir('codex');
    candidates.push(
      path.join(dir, 'state_5.sqlite'),
      path.join(dir, 'state_5.sqlite-wal'),
      path.join(dir, 'thread_history_1.sqlite'),
      path.join(dir, 'thread_history_1.sqlite-wal')
    );
  }
  if (currentSettings.enabledAgents.includes('workbuddy')) {
    const dir = getAgentDataDir('workbuddy');
    candidates.push(
      path.join(dir, 'workbuddy.db'),
      path.join(dir, 'workbuddy.db-wal'),
      path.join(dir, 'artifact-index')
    );
  }
  if (currentSettings.enabledAgents.includes('antigravity')) {
    const dir = getAgentDataDir('antigravity');
    candidates.push(
      path.join(dir, 'conversation_summaries.db'),
      path.join(dir, 'conversation_summaries.db-wal')
    );
  }

  const checks = await Promise.all(
    candidates.map(async (p) => {
      try {
        // Watch WAL creation even when the agent starts after AgentAtlas.
        await fs.promises.access(path.dirname(p));
        return p;
      } catch {
        return null;
      }
    })
  );
  if (seq !== watcherReconfigSeq) return;

  const watchTargets = checks.filter((p): p is string => p !== null);
  if (watchTargets.length === 0) return;

  sourceWatcher = chokidar.watch(watchTargets, {
    ignoreInitial: true,
    depth: 1,
    awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 500 },
  });

  const scheduleIncrementalSync = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    const delayMs = Math.max(5, currentSettings.watchDebounceSec) * 1000;
    debounceTimer = setTimeout(() => {
      if (syncManager && !syncManager.isSyncing() && currentSettings.enabledAgents.length > 0) {
        void syncManager
          .syncAll({
            agents: currentSettings.enabledAgents,
            onProgress: (ev) => sendToRenderer('atlas:syncProgress', ev),
          })
          .catch(() => {});
      }
    }, delayMs);
  };

  sourceWatcher.on('change', scheduleIncrementalSync);
  sourceWatcher.on('add', scheduleIncrementalSync);
  sourceWatcher.on('unlink', scheduleIncrementalSync);
  sourceWatcher.on('error', () => {});
}

function buildNativeMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about', label: '关于 AgentAtlas' },
              { type: 'separator' },
              {
                label: '设置…',
                accelerator: 'CmdOrCtrl+,',
                click: () => sendToRenderer('atlas:menuCommand', 'open-settings'),
              },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide', label: '隐藏 AgentAtlas' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: '退出 AgentAtlas' },
            ] as MenuItemConstructorOptions[],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '全局搜索产出…',
          accelerator: 'CmdOrCtrl+K',
          click: () => sendToRenderer('atlas:menuCommand', 'open-search'),
        },
        {
          label: '立即增量同步',
          accelerator: 'CmdOrCtrl+R',
          click: () => sendToRenderer('atlas:menuCommand', 'trigger-sync'),
        },
        {
          label: '全量重建索引',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => sendToRenderer('atlas:menuCommand', 'trigger-full-sync'),
        },
        ...(isMac
          ? []
          : [
              { type: 'separator' as const },
              {
                label: '偏好设置…',
                accelerator: 'CmdOrCtrl+,',
                click: () => sendToRenderer('atlas:menuCommand', 'open-settings'),
              },
            ]),
        { type: 'separator' },
        isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出 AgentAtlas' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        {
          label: '按 Agent 溯源树',
          accelerator: 'CmdOrCtrl+1',
          click: () => sendToRenderer('atlas:menuCommand', 'mode-agent'),
        },
        {
          label: '跨 Agent 聚合项目树',
          accelerator: 'CmdOrCtrl+2',
          click: () => sendToRenderer('atlas:menuCommand', 'mode-project'),
        },
        {
          label: '文章与专题虚拟归集',
          accelerator: 'CmdOrCtrl+3',
          click: () => sendToRenderer('atlas:menuCommand', 'mode-collection'),
        },
        { type: 'separator' },
        {
          label: '切换画布 / 大纲画廊视图',
          accelerator: 'CmdOrCtrl+\\',
          click: () => sendToRenderer('atlas:menuCommand', 'toggle-layout'),
        },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { role: 'togglefullscreen', label: '全屏模式' },
      ],
    },
    {
      label: '窗口',
      submenu: isMac
        ? [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }]
        : [{ role: 'minimize', label: '最小化' }, { role: 'close', label: '关闭窗口' }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow(): void {
  const preloadPath = path.join(import.meta.dirname, 'preload.cjs');
  const isMac = process.platform === 'darwin';

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1080,
    minHeight: 680,
    title: 'AgentAtlas — 多 Agent 产出溯源树',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 16, y: 15 } : undefined,
    vibrancy: isMac ? 'sidebar' : undefined,
    autoHideMenuBar: !isMac,
    backgroundColor: currentSettings.theme === 'light' ? '#f8fafc' : '#0c0f16',
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (!app.isPackaged && process.env.ATLAS_SMOKE_DIR) {
      mainWindow?.showInactive();
    } else {
      mainWindow?.show();
    }
  });

  // Optional automated visual smoke test capture (only runs when ATLAS_SMOKE_DIR is explicitly set)
  const smokeDir = app.isPackaged ? undefined : process.env.ATLAS_SMOKE_DIR;
  if (smokeDir) {
    fs.mkdirSync(smokeDir, { recursive: true });
    const consoleErrors: string[] = [];
    mainWindow.webContents.on('console-message', (ev) => {
      if (ev.level === 'error' || ev.level === 'warning') {
        consoleErrors.push(`[${ev.level}] ${ev.message}`);
        console.error('[SMOKE console]', ev.level, ev.message);
      }
    });
    mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
      console.error('[SMOKE did-fail-load]', code, desc);
    });
    mainWindow.webContents.on('did-finish-load', async () => {
      console.error('[SMOKE] did-finish-load fired');
      try {
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        const snap = async (name: string) => {
          console.error('[SMOKE] capturing', name);
          const img = await mainWindow!.webContents.capturePage();
          fs.writeFileSync(path.join(smokeDir, name), img.toPNG());
          console.error('[SMOKE] saved', name, img.getSize());
        };

        await wait(2400);
        if (process.env.ATLAS_SMOKE_LIGHT === '1') {
          await mainWindow!.webContents.executeJavaScript(`
            document.documentElement.classList.remove('dark');
          `);
          await wait(400);
        }
        await snap('01_tree_canvas.png');

        // Focus top real project from sidebar so canvas shows crisp sessions + image thumbnails, then click an image artifact
        await mainWindow!.webContents.executeJavaScript(`
          (() => {
            const buttons = Array.from(document.querySelectorAll('aside button'));
            const projBtn = buttons.find((b) => b.textContent && b.textContent.includes('模拟项目'));
            if (projBtn) projBtn.click();
          })()
        `);
        await wait(1400);
        await mainWindow!.webContents.executeJavaScript(`
          (() => {
            const cards = Array.from(document.querySelectorAll('.react-flow__node'));
            const art = cards.find((el) => el.querySelector('img')) || cards[cards.length - 1];
            art?.querySelector('div')?.click();
          })()
        `);
        await wait(1600);
        await snap('02_tree_with_provenance.png');

        // Switch to Unified Project Tree + Gallery View (images filter)
        sendToRenderer('atlas:menuCommand', 'mode-project');
        await wait(600);
        sendToRenderer('atlas:menuCommand', 'toggle-layout');
        await wait(900);
        await mainWindow!.webContents.executeJavaScript(`
          (() => {
            const closeBtn = document.querySelector('aside:last-of-type button');
            const imgChip = Array.from(document.querySelectorAll('aside button')).find((b) => b.textContent?.trim() === '图表');
            if (imgChip) imgChip.click();
          })()
        `);
        await wait(2200);
        await snap('03_unified_gallery_view.png');

        const deliveryReport = await mainWindow!.webContents.executeJavaScript(`
          (async () => {
            Array.from(document.querySelectorAll('header button')).find(button => button.textContent.trim() === '交付批次')?.click();
            const view = () => document.querySelector('section[aria-label="交付批次"]');
            const item = () => view()?.querySelector('li [aria-pressed]');
            for (let attempt = 0; attempt < 30 && !item(); attempt++) {
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            const section = view();
            const artifact = item();
            const chatVisible = Boolean(section && Array.from(section.querySelectorAll('button')).some(button => button.textContent.includes('打开原聊天')));
            artifact?.click();
            for (let attempt = 0; attempt < 30 && !artifact?.matches('[aria-pressed="true"]'); attempt++) {
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            return { visible: Boolean(section), itemSelected: artifact?.matches('[aria-pressed="true"]') ?? false, chatVisible };
          })()
        `);

        fs.writeFileSync(
          path.join(smokeDir, 'smoke_report.json'),
          JSON.stringify({ ok: true, consoleErrors, deliveries: deliveryReport }, null, 2)
        );
        console.error('[SMOKE] done, exiting');
      } catch (err) {
        console.error('[SMOKE] error:', err);
      } finally {
        process.exit(0);
      }
    });
  }

  const devUrl = app.isPackaged ? undefined : process.env.ATLAS_DEV_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    const rendererIndex = path.join(import.meta.dirname, '..', 'renderer', 'index.html');
    void mainWindow.loadFile(rendererIndex);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('com.agentatlas.desktop');
  loadSettingsFromDisk();
  nativeTheme.themeSource = currentSettings.theme;
  atlasDb = new AtlasDatabase();
  syncManager = new SyncManager(atlasDb);

  registerAtlasFileProtocol();
  registerIpcHandlers();
  buildNativeMenu();
  createMainWindow();
  void reconfigureBackgroundWatcher();
  scheduleImageThumbWarmup();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (debounceTimer) clearTimeout(debounceTimer);
  if (watcherReconfigTimer) clearTimeout(watcherReconfigTimer);
  void sourceWatcher?.close();
  atlasDb?.close();
});
