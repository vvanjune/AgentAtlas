import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DELIVERABLE_CATEGORIES,
  classifyFile,
  isCloudDatalessFile,
  normalizeFilePath,
  shouldIgnoreArtifactPath,
} from '@agent-atlas/core';

const KNOWN_EXT_SET = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif', '.tif', '.tiff', '.eps',
  '.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.csv', '.tsv',
  '.parquet', '.md', '.markdown', '.tex', '.bib', '.ris', '.html', '.htm',
  '.txt', '.json', '.ipynb', '.py', '.r', '.rmd', '.qmd', '.mp4', '.mov', '.zip',
]);

const OUTPUT_FLAG_SET = new Set([
  '-o', '--out', '--output', '--save', '--save-path', '--save_path', '--dest', '--target', '>', '>>',
]);

const SCRIPT_OUTPUT_PATTERNS = [
  /\.savefig\(\s*['"]([^'"]{1,260})['"]/g,
  /\.to_csv\(\s*['"]([^'"]{1,260})['"]/g,
  /\.to_excel\(\s*['"]([^'"]{1,260})['"]/g,
  /\.to_parquet\(\s*['"]([^'"]{1,260})['"]/g,
  /\.to_html\(\s*['"]([^'"]{1,260})['"]/g,
  /\.write_image\(\s*['"]([^'"]{1,260})['"]/g,
  /\.write_html\(\s*['"]([^'"]{1,260})['"]/g,
  /\.write_text\(\s*['"]([^'"]{1,260})['"]/g,
  /\b(?:wb|workbook|doc|document|prs|presentation|img|image|fig)\.save\(\s*['"]([^'"]{1,260})['"]/gi,
  /ggsave\(\s*(?:filename\s*=\s*)?['"]([^'"]{1,260})['"]/g,
  /write[._](?:csv|csv2|table|xlsx|tsv|delim)\([^)\n]{0,140}?(?:file\s*=\s*)?['"]([^'"]{1,260})['"]/g,
  /write[._](?:csv|csv2|table|xlsx|tsv|delim)\([^\n]{0,160}?file\.path\([^)\n]{0,100}?['"]([^'"]{1,200}\.[a-zA-Z0-9]{1,8})['"]\s*\)/g,
  /ggsave\([^\n]{0,160}?file\.path\([^)\n]{0,100}?['"]([^'"]{1,200}\.[a-zA-Z0-9]{1,8})['"]\s*\)/g,
  /writeLines\([^)]{0,140}?['"]([^'"]{1,260})['"]/g,
  /\b(?:pdf|png|svg|jpeg|tiff)\(\s*(?:file\s*=\s*)?['"]([^'"]{1,260}\.(?:pdf|png|svg|jpe?g|tiff?))['"]/gi,
  /open\(\s*['"]([^'"]{1,260})['"]\s*,\s*['"][wa]b?['"]/g,
  /Path\(\s*['"]([^'"]{1,260})['"]\s*\)\.write_(?:text|bytes)\(/g,
];

const SCRIPT_EXTS = new Set(['.py', '.r', '.rmd', '.qmd', '.m', '.jl', '.sh']);
const RENDER_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

const READ_ONLY_CMDS = new Set([
  'pwd', 'ls', 'll', 'la', 'dir', 'find', 'rg', 'ripgrep', 'grep', 'egrep', 'fgrep',
  'fd', 'fdfind', 'tree', 'cat', 'head', 'tail', 'nl', 'less', 'more', 'cut', 'uniq',
  'wc', 'stat', 'file', 'mdls', 'mdfind', 'du', 'df', 'which', 'where', 'whereis',
  'type', 'echo', 'printf', 'true', 'false', 'test', '[', '[[', 'cd', 'basename',
  'dirname', 'realpath', 'readlink', 'date', 'uname', 'whoami', 'id', 'env', 'printenv',
  'ps', 'lsof', 'diff', 'cmp', 'comm', 'tr', 'rev', 'paste', 'column', 'jq', 'yq',
  'strings', 'hexdump', 'xxd', 'shasum', 'md5', 'cksum', 'pdfinfo', 'pdftotext',
  'exiftool', 'identify', 'awk', 'gawk',
  'get-childitem', 'get-content', 'get-item', 'get-location', 'resolve-path', 'select-string',
  'select-object', 'where-object', 'sort-object', 'format-table', 'format-list', 'out-string', 'test-path',
]);

const READ_ONLY_GIT_SUBCMDS = new Set([
  'status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'ls-files', 'ls-tree',
  'blame', 'tag', 'describe', 'shortlog', 'remote', 'config',
]);

const SHELL_CONTROL_WORDS = new Set([
  'do', 'done', 'then', 'else', 'elif', 'fi', 'if', 'while', 'until', '!', '{', '}',
]);

function unwrapShellCommand(command: string): string {
  const trimmed = command.trim();
  const m = trimmed.match(/^(?:(?:\/usr)?\/bin\/)?(?:z|ba|da)?sh\s+-[a-z]*c\s+([\s\S]+)$/)
    ?? trimmed.match(/^(?:powershell|pwsh)(?:\.exe)?\s+(?:-[\w-]+\s+)*?-(?:command|c)\s+([\s\S]+)$/i)
    ?? trimmed.match(/^cmd(?:\.exe)?\s+(?:\/[a-z]+\s+)*?\/c\s+([\s\S]+)$/i);
  if (!m) return trimmed;
  let body = m[1].trim();
  if ((body.startsWith('"') && body.endsWith('"')) || (body.startsWith("'") && body.endsWith("'"))) {
    const q = body[0];
    body = body.slice(1, -1);
    if (q === '"') {
      body = body.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  return body.trim();
}

/**
 * Splits a shell command into pipeline/statement segments outside quotes and detects
 * unquoted file-write redirections (`>` / `>>` not targeting /dev/null or another fd).
 */
function analyzeShellSegments(body: string): { hasFileRedirect: boolean; hasHeredoc: boolean; segments: string[] } {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let hasFileRedirect = false;
  let hasHeredoc = false;
  const segments: string[] = [];
  let cur = '';

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && !inSingle) {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += ch;
      continue;
    }

    if (!inSingle && !inDouble) {
      // Heredoc <<
      if (ch === '<' && body[i + 1] === '<') {
        hasHeredoc = true;
      }
      // Output redirection > or >>
      if (ch === '>') {
        const rest = body.slice(i + (body[i + 1] === '>' ? 2 : 1)).trimStart();
        const isNullOrFd = rest.startsWith('&') || rest.startsWith('/dev/null');
        if (!isNullOrFd) {
          hasFileRedirect = true;
        }
      }
      // Segment separators: ; | && || \n
      if (ch === ';' || ch === '\n') {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        continue;
      }
      if (ch === '|' || (ch === '&' && body[i + 1] === '&')) {
        if (cur.trim()) segments.push(cur.trim());
        cur = '';
        if (body[i + 1] === ch) i++;
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return { hasFileRedirect, hasHeredoc, segments };
}

/**
 * Returns true if the shell command only inspects/lists/searches files (e.g. `rg --files`,
 * `find`, `ls`, `cat`, `head`, `sed -n`, `git status`) with zero file-writing intent.
 * Such commands must NEVER turn pre-existing files into `command_output` artifacts.
 */
export function isReadOnlyInspectionCommand(command: string): boolean {
  if (!command || !command.trim()) return false;
  const body = unwrapShellCommand(command);
  if (!body) return false;

  const { hasFileRedirect, hasHeredoc, segments } = analyzeShellSegments(body);
  if (hasFileRedirect || hasHeredoc || segments.length === 0) return false;

  let checkedCommands = 0;

  for (const rawSeg of segments) {
    const tokens = rawSeg.split(/\s+/).filter(Boolean);
    let idx = 0;

    // Skip leading env assignments (FOO=bar) and shell control keywords
    while (idx < tokens.length) {
      const t = tokens[idx];
      if (SHELL_CONTROL_WORDS.has(t) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
        idx++;
        continue;
      }
      break;
    }
    if (idx >= tokens.length) continue;

    const headRaw = tokens[idx].replace(/^['"]|['"]$/g, '');
    // `for f in ...` header alone is pure loop setup; body commands are checked in subsequent segments
    if (headRaw === 'for') {
      continue;
    }

    const cmd = path.basename(headRaw).toLowerCase().replace(/\.exe$/, '');
    const rest = tokens.slice(idx + 1);
    checkedCommands++;

    if (READ_ONLY_CMDS.has(cmd)) {
      continue;
    }
    if (cmd === 'sed') {
      const mutates = rest.some((a) => a === '-i' || a.startsWith('-i') || a.startsWith('--in-place'));
      if (!mutates) continue;
      return false;
    }
    if (cmd === 'sort') {
      const mutates = rest.some((a) => a === '-o' || a.startsWith('--output'));
      if (!mutates) continue;
      return false;
    }
    if (cmd === 'git') {
      const sub = rest.find((a) => !a.startsWith('-'))?.toLowerCase() ?? '';
      if (READ_ONLY_GIT_SUBCMDS.has(sub)) continue;
      return false;
    }
    // Any other executable (python3, Rscript, node, pandoc, cp, mv, soffice, etc.) may write files
    return false;
  }

  return checkedCommands > 0;
}

/**
 * Returns true if the shell command renders PDF/Office/Web pages into raster images solely
 * for visual inspection / reading tables / QA (e.g. PyMuPDF `get_pixmap`, `pdftoppm`,
 * `pdf2image`, `qlmanage -t`, `screencapture`, Playwright `.screenshot(`).
 */
export function isVisualInspectionRenderCommand(command: string): boolean {
  if (!command) return false;
  return (
    /\bget_pixmap\b/i.test(command) ||
    /\bpdftoppm\b/i.test(command) ||
    /\bpdf2image\b/i.test(command) ||
    /\bconvert_from_path\b/i.test(command) ||
    /\bqlmanage\b[\s\S]{0,60}-t\b/i.test(command) ||
    /\bscreencapture\b/i.test(command) ||
    /\.screenshot\(\s*['"`]/i.test(command) ||
    /--convert-to\s+(?:png|jpe?g)\b/i.test(command)
  );
}

/**
 * Linear-time O(N) token extractor (zero catastrophic regex backtracking on huge outputs).
 */
function scanTextTokensForPaths(
  rawText: string,
  cwd: string | undefined,
  requireExists: boolean,
  allowRelative: boolean
): string[] {
  if (!rawText) return [];
  // Bound scanned length: head 12KB + tail 12KB covers command logs safely
  const text =
    rawText.length > 24_000
      ? `${rawText.slice(0, 12_000)}\n${rawText.slice(-12_000)}`
      : rawText;

  const found = new Set<string>();
  const tokens = text.split(/[\s"'`<>|;()\[\]{},]+/);

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok || tok.length < 4 || tok.length > 320) continue;
    // Fast skip data URIs / URLs / base64 blobs
    if (tok.startsWith('http://') || tok.startsWith('https://') || tok.startsWith('data:')) continue;

    const dotIdx = tok.lastIndexOf('.');
    if (dotIdx <= 0 || dotIdx === tok.length - 1) continue;
    const ext = tok.slice(dotIdx).toLowerCase();
    if (!KNOWN_EXT_SET.has(ext)) continue;

    const looksLikeAbs = path.isAbsolute(tok) || /^~[\\/]/.test(tok) || tok.startsWith('file://');
    if (!looksLikeAbs && !allowRelative) continue;
    if (looksLikeAbs && tok.startsWith('/') && !tok.startsWith('/Users/') && !tok.startsWith('/tmp/') && !tok.startsWith('/var/')) {
      continue;
    }

    const normalized = normalizeFilePath(tok, cwd);
    if (!normalized || shouldIgnoreArtifactPath(normalized)) continue;
    if (requireExists && !fs.existsSync(normalized)) continue;
    found.add(normalized);
  }

  return Array.from(found);
}

export function extractPathsFromCommand(command: string, output: string, cwd?: string): string[] {
  // Never treat pure read-only inspection/listing commands (`rg --files`, `find`, `ls`, `cat`, etc.)
  // as producing new command_output artifacts.
  if (command && isReadOnlyInspectionCommand(command)) {
    return [];
  }

  const isVisualRender = isVisualInspectionRenderCommand(command);
  const results = new Set<string>();

  const addCandidate = (normalized: string) => {
    if (isVisualRender) {
      const ext = path.extname(normalized).toLowerCase();
      if (RENDER_IMAGE_EXTS.has(ext)) return;
    }
    results.add(normalized);
  };

  if (command) {
    const cmdSlice = unwrapShellCommand(command).slice(0, 16_000);
    const tokens = cmdSlice.match(/"[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+/g) ?? [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (OUTPUT_FLAG_SET.has(tok) && i + 1 < tokens.length) {
        const next = tokens[i + 1].replace(/^['"`]|['"`,;]+$/g, '');
        const ext = path.extname(next).toLowerCase();
        if (ext && KNOWN_EXT_SET.has(ext)) {
          const normalized = normalizeFilePath(next, cwd);
          if (normalized && !shouldIgnoreArtifactPath(normalized)) {
            addCandidate(normalized);
          }
        }
      }
    }

    // Also inspect inline Python/R heredoc/one-liner script write targets (e.g. `python3 - <<'PY' ... to_csv(...)`)
    if (
      cmdSlice.includes('<<') ||
      /\b(?:python3?|rscript)\b/i.test(cmdSlice) ||
      /\.savefig\(|\.to_csv\(|\.to_excel\(|\.write_text\(|ggsave\(|write[._](?:csv|table|xlsx)\(/i.test(cmdSlice)
    ) {
      const inlineOuts = extractScriptOutputPathsFromSource(cmdSlice, 'inline.py', cwd);
      for (const p of inlineOuts) {
        addCandidate(p);
      }
    }
  }

  if (output) {
    // Allow relative paths on lines that explicitly mention saving/writing/outputting
    const lines = (output.length > 24_000 ? `${output.slice(0, 12_000)}\n${output.slice(-12_000)}` : output).split(/\r?\n/);
    for (const line of lines) {
      if (line.length > 1200) continue;
      const lower = line.toLowerCase();
      const mentionsOutput =
        lower.includes('sav') ||
        lower.includes('writ') ||
        lower.includes('export') ||
        lower.includes('generat') ||
        lower.includes('output') ||
        lower.includes('created') ||
        lower.includes('已保存') ||
        lower.includes('已生成');

      const savedPath = line.match(/(?:\bsaved(?:\s+to)?|\bwritten to|\bexported to|已保存(?:到|至)?|已生成)\s*[:：]?\s*(.+)$/i)?.[1];
      if (savedPath) {
        const file = normalizeFilePath(savedPath, cwd);
        if (file && KNOWN_EXT_SET.has(path.extname(file).toLowerCase()) && !shouldIgnoreArtifactPath(file) && fs.existsSync(file)) {
          addCandidate(file);
        }
      }

      for (const p of scanTextTokensForPaths(line, cwd, true, mentionsOutput)) {
        addCandidate(p);
      }
    }
  }

  return Array.from(results);
}

export function extractMarkdownFilePaths(text: string, cwd?: string, requireExists = true): string[] {
  const paths = new Set<string>();
  const links = /(?<!!)\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|((?:\\.|\([^()\n]*\)|[^()\n])+?))\s*\)/g;
  for (const link of text.matchAll(links)) {
    let target = (link[1] ?? link[2]).trim().replace(/\\([\\() ])/g, '$1');
    if (!target.startsWith('file://')) {
      try {
        target = decodeURIComponent(target);
      } catch {
        // Preserve literal percent characters in local paths.
      }
    }
    const file = normalizeFilePath(target, cwd);
    if (!file || shouldIgnoreArtifactPath(file) || !path.extname(file)) continue;
    if (!requireExists || fs.existsSync(file)) paths.add(file);
  }
  return Array.from(paths);
}

export function extractPathsFromText(text: string, cwd?: string, requireExists = true): string[] {
  const quoted = new Set<string>();
  for (const match of text.matchAll(/`((?:\/Users\/|\/Volumes\/|~[\\/]|file:\/\/|[A-Za-z]:[\\/]|\\\\)[^`\r\n]+)`/g)) {
    const file = normalizeFilePath(match[1], cwd);
    if (file && KNOWN_EXT_SET.has(path.extname(file).toLowerCase()) && !shouldIgnoreArtifactPath(file) && (!requireExists || fs.existsSync(file))) {
      quoted.add(file);
    }
  }
  const unquoted = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const tail = line.match(/(?:^|\s)((?:\/Users\/|\/Volumes\/|~[\\/]|[A-Za-z]:[\\/]|\\\\).+)$/)?.[1];
    if (!tail) continue;
    const file = normalizeFilePath(tail, cwd);
    if (file && KNOWN_EXT_SET.has(path.extname(file).toLowerCase()) && !shouldIgnoreArtifactPath(file) && fs.existsSync(file)) {
      unquoted.add(file);
    }
  }
  return Array.from(new Set([
    ...extractMarkdownFilePaths(text, cwd, requireExists),
    ...scanTextTokensForPaths(text, cwd, requireExists, false),
    ...quoted,
    ...unquoted,
  ]));
}

/**
 * Extracts literal output file paths (savefig/to_csv/ggsave/etc.) purely from in-memory
 * diff/source text — never calls fs.readFileSync on user workspace files (immune to iCloud/cloud-drive hangs).
 */
export function extractScriptOutputPathsFromSource(
  sourceText: string,
  scriptPath: string,
  cwd?: string
): string[] {
  if (!sourceText) return [];
  const ext = path.extname(scriptPath).toLowerCase();
  if (!SCRIPT_EXTS.has(ext)) return [];

  const content = sourceText.length > 64 * 1024 ? sourceText.slice(0, 64 * 1024) : sourceText;
  const bases = [cwd, path.dirname(scriptPath)].filter(Boolean) as string[];
  const found = new Set<string>();

  for (const regex of SCRIPT_OUTPUT_PATTERNS) {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
      const literal = m[1];
      if (!literal || literal.includes('{') || literal.includes('$') || literal.includes('%')) continue;
      for (const base of bases) {
        const normalized = normalizeFilePath(literal, base);
        if (!normalized || shouldIgnoreArtifactPath(normalized)) continue;
        if (fs.existsSync(normalized)) {
          found.add(normalized);
          break;
        }
      }
    }
  }

  return Array.from(found);
}

export function extractScriptOutputPaths(scriptPath: string, cwd?: string): string[] {
  const ext = path.extname(scriptPath).toLowerCase();
  if (!SCRIPT_EXTS.has(ext)) return [];

  let content: string;
  try {
    const st = fs.statSync(scriptPath);
    if (!st.isFile() || st.size > 128 * 1024 || isCloudDatalessFile(st)) return [];
    content = fs.readFileSync(scriptPath, 'utf8');
  } catch {
    return [];
  }

  return extractScriptOutputPathsFromSource(content, scriptPath, cwd);
}

const MAX_TIMEWINDOW_ENTRIES = 250;

export function scanTimeWindowDeliverables(
  cwd: string,
  startMs: number,
  endMs: number,
  maxDepth = 2
): string[] {
  if (!cwd) return [];
  const home = os.homedir();
  const normalizedCwd = normalizeFilePath(cwd);
  const tccProtectedPrefixes = [
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads'),
    path.join(home, 'Library', 'Mobile Documents'),
  ];
  if (
    !normalizedCwd ||
    normalizedCwd === '/' ||
    normalizedCwd === home ||
    tccProtectedPrefixes.some((p) => normalizedCwd === p || normalizedCwd.startsWith(p + path.sep))
  ) {
    return [];
  }

  try {
    if (!fs.statSync(normalizedCwd).isDirectory()) return [];
  } catch {
    return [];
  }

  const windowStart = startMs - 5_000;
  const windowEnd = endMs + 15_000;
  const results: string[] = [];
  let visited = 0;

  const queue: Array<{ dir: string; depth: number }> = [{ dir: normalizedCwd, depth: 0 }];
  while (queue.length > 0 && visited < MAX_TIMEWINDOW_ENTRIES) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (visited >= MAX_TIMEWINDOW_ENTRIES) break;
      visited++;
      const fullPath = path.join(current.dir, entry.name);
      if (shouldIgnoreArtifactPath(fullPath)) continue;

      if (entry.isDirectory()) {
        if (current.depth < maxDepth && !entry.name.startsWith('.')) {
          queue.push({ dir: fullPath, depth: current.depth + 1 });
        }
      } else if (entry.isFile()) {
        const { category } = classifyFile(fullPath);
        if (!DELIVERABLE_CATEGORIES.has(category)) continue;
        try {
          const st = fs.statSync(fullPath);
          const mtime = Math.floor(st.mtimeMs);
          if (mtime >= windowStart && mtime <= windowEnd) {
            results.push(fullPath);
          }
        } catch {
          // ignore
        }
      }
    }
  }

  return results;
}
