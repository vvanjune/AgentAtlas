import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentType, ArtifactCategory } from './types.js';

export function getAgentDataDir(agent: AgentType): string {
  const config: Record<AgentType, [string | undefined, string]> = {
    codex: [process.env.AGENT_ATLAS_CODEX_DIR || process.env.CODEX_HOME, '.codex'],
    workbuddy: [process.env.AGENT_ATLAS_WORKBUDDY_DIR, '.workbuddy'],
    antigravity: [process.env.AGENT_ATLAS_ANTIGRAVITY_DIR, path.join('.gemini', 'antigravity')],
  };
  const [override, defaultDir] = config[agent];
  return override ? path.resolve(override) : path.join(os.homedir(), defaultDir);
}

export function isPathWithin(parent: string, file: string): boolean {
  if (!parent || !file) return false;
  const relative = path.relative(parent, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export const DELIVERABLE_CATEGORIES: ReadonlySet<ArtifactCategory> = new Set([
  'image',
  'document',
  'data',
  'citation',
]);

const EXT_CATEGORY_MAP: Record<string, { category: ArtifactCategory; mime: string }> = {
  // Images & figures
  '.png': { category: 'image', mime: 'image/png' },
  '.jpg': { category: 'image', mime: 'image/jpeg' },
  '.jpeg': { category: 'image', mime: 'image/jpeg' },
  '.webp': { category: 'image', mime: 'image/webp' },
  '.svg': { category: 'image', mime: 'image/svg+xml' },
  '.gif': { category: 'image', mime: 'image/gif' },
  '.tif': { category: 'image', mime: 'image/tiff' },
  '.tiff': { category: 'image', mime: 'image/tiff' },
  '.bmp': { category: 'image', mime: 'image/bmp' },
  '.eps': { category: 'image', mime: 'application/postscript' },
  '.heic': { category: 'image', mime: 'image/heic' },

  // Documents & papers
  '.pdf': { category: 'document', mime: 'application/pdf' },
  '.md': { category: 'document', mime: 'text/markdown' },
  '.markdown': { category: 'document', mime: 'text/markdown' },
  '.docx': { category: 'document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  '.doc': { category: 'document', mime: 'application/msword' },
  '.pptx': { category: 'document', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  '.ppt': { category: 'document', mime: 'application/vnd.ms-powerpoint' },
  '.key': { category: 'document', mime: 'application/vnd.apple.keynote' },
  '.tex': { category: 'document', mime: 'application/x-tex' },
  '.rtf': { category: 'document', mime: 'application/rtf' },
  '.txt': { category: 'document', mime: 'text/plain' },
  '.html': { category: 'document', mime: 'text/html' },
  '.htm': { category: 'document', mime: 'text/html' },
  '.typ': { category: 'document', mime: 'text/plain' },

  // Data & tables
  '.csv': { category: 'data', mime: 'text/csv' },
  '.tsv': { category: 'data', mime: 'text/tab-separated-values' },
  '.xlsx': { category: 'data', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  '.xls': { category: 'data', mime: 'application/vnd.ms-excel' },
  '.parquet': { category: 'data', mime: 'application/octet-stream' },
  '.feather': { category: 'data', mime: 'application/octet-stream' },
  '.rds': { category: 'data', mime: 'application/octet-stream' },
  '.rdata': { category: 'data', mime: 'application/octet-stream' },
  '.h5': { category: 'data', mime: 'application/x-hdf5' },
  '.hdf5': { category: 'data', mime: 'application/x-hdf5' },
  '.npy': { category: 'data', mime: 'application/octet-stream' },
  '.npz': { category: 'data', mime: 'application/octet-stream' },
  '.dta': { category: 'data', mime: 'application/octet-stream' },
  '.sav': { category: 'data', mime: 'application/octet-stream' },
  '.db': { category: 'data', mime: 'application/vnd.sqlite3' },
  '.sqlite': { category: 'data', mime: 'application/vnd.sqlite3' },

  // Citations & bibliography
  '.bib': { category: 'citation', mime: 'application/x-bibtex' },
  '.ris': { category: 'citation', mime: 'application/x-research-info-systems' },
  '.enw': { category: 'citation', mime: 'text/plain' },
  '.csl': { category: 'citation', mime: 'application/xml' },
  '.nbib': { category: 'citation', mime: 'text/plain' },

  // Code & notebooks
  '.py': { category: 'code', mime: 'text/x-python' },
  '.ipynb': { category: 'code', mime: 'application/x-ipynb+json' },
  '.r': { category: 'code', mime: 'text/x-r' },
  '.rmd': { category: 'code', mime: 'text/markdown' },
  '.qmd': { category: 'code', mime: 'text/markdown' },
  '.m': { category: 'code', mime: 'text/x-matlab' },
  '.jl': { category: 'code', mime: 'text/x-julia' },
  '.ts': { category: 'code', mime: 'text/typescript' },
  '.tsx': { category: 'code', mime: 'text/typescript' },
  '.js': { category: 'code', mime: 'text/javascript' },
  '.jsx': { category: 'code', mime: 'text/javascript' },
  '.json': { category: 'code', mime: 'application/json' },
  '.yaml': { category: 'code', mime: 'text/yaml' },
  '.yml': { category: 'code', mime: 'text/yaml' },
  '.toml': { category: 'code', mime: 'text/plain' },
  '.sh': { category: 'code', mime: 'text/x-shellscript' },
  '.zsh': { category: 'code', mime: 'text/x-shellscript' },
  '.sql': { category: 'code', mime: 'text/x-sql' },
  '.css': { category: 'code', mime: 'text/css' },
  '.scss': { category: 'code', mime: 'text/x-scss' },
  '.go': { category: 'code', mime: 'text/x-go' },
  '.rs': { category: 'code', mime: 'text/x-rust' },
  '.java': { category: 'code', mime: 'text/x-java' },
  '.c': { category: 'code', mime: 'text/x-c' },
  '.cpp': { category: 'code', mime: 'text/x-c++' },
  '.h': { category: 'code', mime: 'text/x-c' },
  '.xml': { category: 'code', mime: 'application/xml' },
};

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  '.mypy_cache',
  '.next',
  '.nuxt',
  '.cache',
  '.system_generated',
  '.user_uploaded',
  'tempmediaStorage',
  'browser_sandbox',
  'clipboard-images',
  'computer-use',
  'CodeCache',
  'Crashpad',
]);

const IGNORED_FILE_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  '.env',
  'auth.json',
  'keyblob',
]);

export function classifyFile(filePath: string): { ext: string; category: ArtifactCategory; mimeType: string } {
  const ext = path.extname(filePath).toLowerCase();
  const hit = EXT_CATEGORY_MAP[ext];
  if (hit) {
    return { ext, category: hit.category, mimeType: hit.mime };
  }
  return { ext, category: 'other', mimeType: 'application/octet-stream' };
}

export function isDeliverableCategory(category: ArtifactCategory): boolean {
  return DELIVERABLE_CATEGORIES.has(category);
}

export function normalizeFilePath(rawInput: string, baseCwd?: string): string | null {
  if (!rawInput || typeof rawInput !== 'string') return null;
  let cleaned = rawInput.trim().replace(/^['"`]|['"`]$/g, '');
  if (!cleaned) return null;

  // Strip Windows extended-length path prefixes (\\?\C:\... or \\?\UNC\server\share)
  if (cleaned.startsWith('\\\\?\\UNC\\')) {
    cleaned = '\\\\' + cleaned.slice(8);
  } else if (/^\\\\\?\\[A-Za-z]:/.test(cleaned)) {
    cleaned = cleaned.slice(4);
  }

  // Handle file:// URIs
  if (cleaned.startsWith('file://')) {
    try {
      cleaned = fileURLToPath(cleaned);
    } catch {
      return null;
    }
  }

  // Markdown destinations can use /C:/... on Windows.
  if (process.platform === 'win32' && /^\/[a-z]:[\\/]/i.test(cleaned)) cleaned = cleaned.slice(1);

  // Strip trailing punctuation often captured from markdown/logs
  cleaned = cleaned.replace(/[),.;:]+$/, '');
  if (!cleaned) return null;

  // Reject URLs or obvious non-paths
  if (/^(https?|data|mailto|conversation|chrome|about):/i.test(cleaned)) {
    return null;
  }

  // Expand ~
  if (cleaned === '~') {
    cleaned = os.homedir();
  } else if (cleaned.startsWith('~/') || (process.platform === 'win32' && cleaned.startsWith('~\\'))) {
    cleaned = path.join(os.homedir(), cleaned.slice(2));
  }

  // Resolve relative path
  if (!path.isAbsolute(cleaned)) {
    if (!baseCwd) return null;
    cleaned = path.resolve(baseCwd, cleaned);
  } else {
    cleaned = path.normalize(cleaned);
  }

  // Filter out root/system/temp noise
  if (
    cleaned === path.parse(cleaned).root ||
    cleaned.startsWith('/dev/') ||
    cleaned.startsWith('/proc/') ||
    cleaned.startsWith('/sys/') ||
    cleaned.startsWith('/System/') ||
    cleaned.startsWith('/usr/') ||
    cleaned.startsWith('/bin/') ||
    cleaned.startsWith('/sbin/') ||
    cleaned.startsWith('/tmp/') ||
    cleaned.startsWith('/private/tmp/') ||
    cleaned.startsWith('/var/folders/') ||
    cleaned.startsWith('/private/var/folders/') ||
    /^[a-z]:\\windows(?:\\|$)/i.test(cleaned)
  ) {
    return null;
  }

  return cleaned;
}

export function shouldIgnoreArtifactPath(filePath: string): boolean {
  const base = path.basename(filePath);
  if (IGNORED_FILE_NAMES.has(base)) return true;
  if (base.startsWith('._')) return true;
  if (base.endsWith('.pyc') || base.endsWith('.pyo') || base.endsWith('.swp') || base.endsWith('.tmp')) {
    return true;
  }

  const portablePath = process.platform === 'win32' ? filePath.replaceAll('\\', '/') : filePath;
  const segments = portablePath.split('/');
  for (const seg of segments) {
    if (IGNORED_PATH_SEGMENTS.has(seg)) return true;
  }

  // Exclude Agent internal sqlite/log/credential directories except intentional artifact/image/brain outputs
  const codexRoot = getAgentDataDir('codex');
  if (isPathWithin(codexRoot, filePath)) {
    const rel = path.relative(codexRoot, filePath).split(path.sep).join('/');
    const allowedPrefixes = ['generated_images/', 'visualizations/', '.chatgpt-projects/'];
    if (!allowedPrefixes.some((p) => rel.startsWith(p))) {
      return true;
    }
  }

  const wbRoot = getAgentDataDir('workbuddy');
  if (isPathWithin(wbRoot, filePath)) {
    const rel = path.relative(wbRoot, filePath).split(path.sep).join('/');
    const allowedPrefixes = ['workspace/', 'plans/'];
    if (!allowedPrefixes.some((p) => rel.startsWith(p))) {
      return true;
    }
  }

  const agyRoot = getAgentDataDir('antigravity');
  if (isPathWithin(agyRoot, filePath)) {
    const rel = path.relative(agyRoot, filePath).split(path.sep).join('/');
    const allowedPrefixes = ['brain/', 'scratch/'];
    if (!allowedPrefixes.some((p) => rel.startsWith(p))) {
      return true;
    }
    if (rel.includes('.system_generated') || rel.endsWith('.metadata.json') || rel.endsWith('.resolved')) {
      return true;
    }
  }

  return false;
}

const PROCESS_IMAGE_NAME_PATTERNS = [
  /^(?:screenshot|screen[\s_-]?shot|截屏|屏幕快照|cleanshot|snipaste|wx20\d{2}|wechat|微信图片_|browser_|playwright_|wallhaven_)/i,
  /^(?:audit_|debug_|qa_|contact_sheet|tmp_|preview_|candidate_preview|summary_preview|flow_preview|icon_\d+x\d+|periodical_count\.)/i,
  /^(?:page[_-]?\d+|slide[_-]?\d+|source-slide[_-]?\d+|starter-slide[_-]?\d+|contact[_-]?\d+|p\d+|image\d+(?:_small)?)\.(?:png|jpe?g|webp)$/i,
  /^(?:cnki|wos|wanfang|pubmed|scopus|embase|cochrane|vip|cbm)[_-].*(?:results?|current|verification|access|search|login)\.(?:png|jpe?g|webp)$/i,
  /(?:_contact|_access|_proxy_access|_login|_captcha|_debug|_screenshot|_verification|_preview|_预览|预览)\.(?:png|jpe?g|webp)$/i,
  /(?:[-_])(?:预览|preview)(?:[-_])/i,
  // PDF page / table / region reading crops rendered for visual inspection (e.g. 78_top.png, 79_page3.png, 80_table1.png, ruan_table.png, Shi2016_0.png, han-page4.png, meta-left.png)
  /(?:^|[_-])(?:top|left|right|bottom|crop|cropped|page\d+|p\d+)\.(?:png|jpe?g|webp)$/i,
  /^\d+[_-](?:table\d*|fig\d*|page\d*|top|bottom|left|right)\.(?:png|jpe?g|webp)$/i,
  /^[a-z]+[_-]table\d*\.(?:png|jpe?g|webp)$/i,
  /^[A-Za-z]{2,24}(?:19|20)\d{2}[_-]\d{1,2}\.(?:png|jpe?g|webp)$/,
];

const SHARED_WORKING_DIR_SEGMENTS = new Set([
  'tmp',
  'working',
  'work',
  'browser',
  'attachments',
  '.build',
  '检索证据',
  '收束检索证据',
  '收束复核',
  '合并去重复核',
]);

const PROCESS_IMAGE_DIR_SEGMENTS = new Set([
  ...SHARED_WORKING_DIR_SEGMENTS,
  'workbook_qa',
  'doc_qa',
  'doc_qa_v2',
  'delivery_previews',
  'preview',
  'render',
  'renders',
  'rendered',
  'shots',
  'shots2',
  'ego-shots',
  'screenshots',
  'screenshots-app',
  'screenshots-v2',
  'screenshots-light',
  'debug_renders',
  'template-inspect',
  'source-slides',
  'template-starter-preview',
  'other_pages',
  'wallpaper_search',
  '04_核查',
  'assets',
]);

const PROCESS_DOCUMENT_NAME_PATTERNS = [
  // Scraped database search result HTML caches (CNKI_oldsort_011.html, CNKI_all_005.html, p05.html, 2025_p02.html)
  /^(?:cnki|wos|wanfang|pubmed|scopus|embase|cochrane|vip|cbm)[_-].*\.(?:html?|txt)$/i,
  /^(?:\d{4}[_-])?p\d{1,3}\.html?$/i,
  // Automated search snapshots / raw text extractions / QA previews
  /(?:_snapshot|_query|_raw_snapshot|_confirmed_snapshot)\.(?:txt|html?)$/i,
  /^(?:included|excluded|record|paper|doc|article)[_-]?\d+\.txt$/i,
  /^\d+[_-]text\.txt$/i,
  /^(?:p\d+_database_access|source-notes|contact-sheet-plan|template-audit|deviation-log|reference-audit)\.txt$/i,
  /(?:-preview|_preview)\.(?:html?|md)$/i,
  /^(?:qa-|design-qa|.*-qa)\.(?:html?|md)$/i,
];

const PROCESS_DOCUMENT_DIR_SEGMENTS = new Set([
  ...SHARED_WORKING_DIR_SEGMENTS,
  'converted',
  'cnki',
  'wos',
  'wanfang',
  'plan',
  'template-inspect',
]);

const PROCESS_DATA_DIR_SEGMENTS = new Set([
  ...SHARED_WORKING_DIR_SEGMENTS,
  'cnki_wanfang',
  'cnki',
  'wos',
  '01_原始收集表',
  '00_原始数据',
  '00_数据',
  'raw_data',
]);

function isProjectNestedDownloadsSegment(segments: string[], idx: number): boolean {
  // Exclude nested lowercase `downloads/` caches inside project folders (e.g. .../outputs/补充检索_20261029/downloads/Shi2016_0.png),
  // without touching macOS user home ~/Downloads.
  return segments[idx] === 'downloads' && idx > 2;
}

/**
 * Identifies working/diagnostic/browser/OS screenshots, PDF reading crops, Office unpacked media,
 * QA previews, and build iconsets so the "图表" deliverables view stays focused on genuine generated figures.
 */
export function isProcessScreenshotImage(filePath: string, fileName?: string): boolean {
  const base = fileName || path.basename(filePath);
  if (PROCESS_IMAGE_NAME_PATTERNS.some((re) => re.test(base))) {
    return true;
  }

  // Office unpacked media folders (ppt/media, word/media)
  if (/[\\/](?:ppt|word|xl)[\\/]media[\\/]/i.test(filePath)) {
    return true;
  }

  const segments = filePath.split(path.sep);
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const lower = seg.toLowerCase();
    if (PROCESS_IMAGE_DIR_SEGMENTS.has(seg) || PROCESS_IMAGE_DIR_SEGMENTS.has(lower)) {
      return true;
    }
    if (isProjectNestedDownloadsSegment(segments, i)) {
      return true;
    }
    if (
      lower.endsWith('.iconset') ||
      lower.endsWith('-preview') ||
      lower.endsWith('-inspect') ||
      lower.endsWith('-shots') ||
      lower.endsWith('_shots') ||
      lower.includes('-audit-') ||
      lower.includes('_qa') ||
      lower.includes('strategy_render') ||
      lower.startsWith('render_') ||
      lower.endsWith('_render') ||
      seg.startsWith('_备份_')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Cross-format filter that identifies intermediate working files, scraped search caches,
 * diagnostic renders/screenshots, backup copies, and temporary conversion artifacts across
 * ALL deliverable categories (image, document, data, citation).
 */
export function isProcessOrIntermediateArtifact(
  filePath: string,
  fileName: string,
  category: ArtifactCategory
): boolean {
  if (category === 'image') {
    return isProcessScreenshotImage(filePath, fileName);
  }

  const base = fileName || path.basename(filePath);
  const segments = filePath.split(path.sep);

  if (category === 'document') {
    if (PROCESS_DOCUMENT_NAME_PATTERNS.some((re) => re.test(base))) {
      return true;
    }
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const lower = seg.toLowerCase();
      if (PROCESS_DOCUMENT_DIR_SEGMENTS.has(seg) || PROCESS_DOCUMENT_DIR_SEGMENTS.has(lower)) {
        return true;
      }
      if (isProjectNestedDownloadsSegment(segments, i)) {
        return true;
      }
      if (
        seg.startsWith('_备份_') ||
        lower.includes('_qa') ||
        lower.includes('-audit-') ||
        lower.endsWith('-inspect')
      ) {
        return true;
      }
    }
    return false;
  }

  if (category === 'data') {
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const lower = seg.toLowerCase();
      if (PROCESS_DATA_DIR_SEGMENTS.has(seg) || PROCESS_DATA_DIR_SEGMENTS.has(lower)) {
        return true;
      }
      if (seg.startsWith('_备份_') || lower.includes('_qa')) {
        return true;
      }
    }
    return false;
  }

  if (category === 'citation') {
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const lower = seg.toLowerCase();
      if (seg === 'tmp' || seg === 'work' || seg === 'working' || seg.startsWith('_备份_') || lower === 'tmp') {
        return true;
      }
    }
    return false;
  }

  return false;
}

const META_INSTRUCTION_DOC_NAMES = new Set([
  'agents.md',
  'agents.override.md',
  'claude.md',
  'gemini.md',
  'skill.md',
  'design-qa.md',
  'artifact-manifest.json',
  'index.html',
]);

/**
 * Identifies agent instruction/config/meta documents that belong to `support`
 * rather than user-facing research deliverables.
 */
export function isMetaInstructionDoc(filePath: string, fileName?: string): boolean {
  const base = (fileName || path.basename(filePath)).toLowerCase();
  if (META_INSTRUCTION_DOC_NAMES.has(base)) return true;
  if (/^构建记录[_-]/.test(base) || /^一键构建记录[_-]/.test(base)) return true;
  if (/[\\/]04_构建记录[\\/]/.test(filePath)) return true;
  return false;
}

const REFERENCE_INPUT_DIR_SEGMENTS = new Set([
  '01_原始收集表',
  '00_原始数据',
  '00_数据',
  'raw_data',
  'papers',
  '纳入',
  '排除',
  '01_76-80原文',
  '无图核查表存档',
]);

/**
 * Identifies external reference materials, raw input tables, downloaded literature PDFs,
 * and cloned third-party repository docs (classified as `reference` / `external`).
 */
export function isAcquiredReferencePath(filePath: string, _fileName: string, category: ArtifactCategory): boolean {
  const segments = filePath.split(path.sep);
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const lower = seg.toLowerCase();
    if (REFERENCE_INPUT_DIR_SEGMENTS.has(seg) || REFERENCE_INPUT_DIR_SEGMENTS.has(lower)) {
      // For `papers/` only treat PDFs/docs as acquired reference literature
      if (lower === 'papers' && category !== 'document') continue;
      return true;
    }
    // Cloned third-party build repo docs (e.g. oot-build-work/oot/docs)
    if (lower.endsWith('-build-work')) return true;
  }
  return false;
}

const VISUAL_GROUP_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.tif', '.tiff', '.eps', '.pdf']);
const VISUAL_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.tif', '.tiff', '.eps']);

export function isVisualMultiFormatExt(ext: string): boolean {
  return VISUAL_GROUP_EXTS.has(ext.toLowerCase());
}

export function isVisualImageExt(ext: string): boolean {
  return VISUAL_IMAGE_EXTS.has(ext.toLowerCase());
}

/**
 * Computes a deterministic auto-group stem key (`<dir>::<basenameWithoutExt>`) for
 * interchangeable visual export formats (e.g. fig1.png + fig1.svg + fig1.pdf + fig1.tiff).
 */
export function computeVisualStemKey(canonicalPath: string, ext: string): string | null {
  if (!isVisualMultiFormatExt(ext)) return null;
  const dir = path.dirname(canonicalPath);
  const base = path.basename(canonicalPath);
  const stem = ext ? base.slice(0, -ext.length) : base;
  if (!stem) return null;
  return `auto::${dir}::${stem.toLowerCase()}`;
}

const gitRootCache = new Map<string, string>();

function isSameLocalPath(a: string, b: string): boolean {
  if (process.platform === 'win32') {
    return path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
  }
  return a === b;
}

export function computeUnifiedProjectKey(rawDir: string): { unifiedKey: string; displayName: string; rootPath: string } {
  const normalized = normalizeFilePath(rawDir) || '';
  const home = os.homedir();
  if (!normalized || isSameLocalPath(normalized, home)) {
    return {
      unifiedKey: 'unassigned',
      displayName: '未归属目录',
      rootPath: normalized || home,
    };
  }

  // Check cache first
  const cacheKey = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  const cached = gitRootCache.get(cacheKey);
  if (cached) {
    return {
      unifiedKey: cached,
      displayName: path.basename(cached) || cached,
      rootPath: cached,
    };
  }

  // Walk upward up to 4 levels to find .git root (stop before home dir or drive root)
  let cur = normalized;
  let gitRoot: string | null = null;
  for (let depth = 0; depth < 5; depth++) {
    if (!cur || cur === path.parse(cur).root || isSameLocalPath(cur, home)) break;
    try {
      if (fs.existsSync(path.join(cur, '.git'))) {
        gitRoot = cur;
        break;
      }
    } catch {
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  const resolvedRoot = gitRoot || normalized;
  gitRootCache.set(cacheKey, resolvedRoot);

  return {
    unifiedKey: resolvedRoot,
    displayName: path.basename(resolvedRoot) || resolvedRoot,
    rootPath: resolvedRoot,
  };
}

export function stableId(prefix: string, ...parts: string[]): string {
  const hash = crypto.createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 16);
  return `${prefix}_${hash}`;
}

export interface FileStatFingerprint {
  exists: boolean;
  fileSize: number;
  mtimeMs: number;
  contentHash: string;
}

const FULL_HASH_LIMIT_BYTES = 2 * 1024 * 1024; // 2 MB
const CHUNK_SIZE = 64 * 1024; // 64 KB

export function isCloudDatalessFile(st: fs.Stats): boolean {
  // On macOS APFS/iCloud Drive, evicted cloud placeholder files report size > 0 but 0 allocated blocks.
  return process.platform === 'darwin' && st.size > 0 && st.blocks === 0;
}

export function statAndFingerprint(
  filePath: string,
  prevMtimeMs?: number,
  prevSize?: number,
  prevHash?: string,
  computeHash = false
): FileStatFingerprint {
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
  } catch {
    return { exists: false, fileSize: prevSize ?? 0, mtimeMs: prevMtimeMs ?? 0, contentHash: prevHash ?? '' };
  }

  if (!st.isFile()) {
    return { exists: false, fileSize: 0, mtimeMs: 0, contentHash: '' };
  }

  const fileSize = st.size;
  const mtimeMs = Math.floor(st.mtimeMs);

  // Skip re-hashing if not requested, unchanged, or iCloud dataless placeholder
  if (!computeHash || isCloudDatalessFile(st)) {
    return { exists: true, fileSize, mtimeMs, contentHash: prevHash ?? '' };
  }

  if (prevHash && prevSize === fileSize && prevMtimeMs === mtimeMs) {
    return { exists: true, fileSize, mtimeMs, contentHash: prevHash };
  }

  try {
    const contentHash = computeFastContentHash(filePath, fileSize);
    return { exists: true, fileSize, mtimeMs, contentHash };
  } catch {
    return { exists: true, fileSize, mtimeMs, contentHash: prevHash ?? '' };
  }
}

export function computeFastContentHash(filePath: string, fileSize?: number): string {
  const st = fs.statSync(filePath);
  if (isCloudDatalessFile(st)) return '';
  const size = fileSize ?? st.size;
  const hash = crypto.createHash('sha256');
  hash.update(`size:${size}:`);

  if (size <= FULL_HASH_LIMIT_BYTES) {
    const buf = fs.readFileSync(filePath);
    hash.update(buf);
    return hash.digest('hex');
  }

  // Head + middle + tail sampling for large files
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(CHUNK_SIZE);
    const offsets = [0, Math.floor(size / 2 - CHUNK_SIZE / 2), Math.max(0, size - CHUNK_SIZE)];
    for (const offset of offsets) {
      const read = fs.readSync(fd, buf, 0, CHUNK_SIZE, offset);
      hash.update(buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return `sampled_${hash.digest('hex')}`;
}

export function truncateSnippet(text: string | null | undefined, maxLen = 400): string {
  if (!text) return '';
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

export function getDefaultAtlasDir(): string {
  return process.env.AGENT_ATLAS_DATA_DIR
    ? path.resolve(process.env.AGENT_ATLAS_DATA_DIR)
    : path.join(os.homedir(), '.agent-atlas');
}
