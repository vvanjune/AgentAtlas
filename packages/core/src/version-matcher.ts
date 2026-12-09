import path from 'node:path';
import type { ArtifactRecord, ArtifactVersionCandidateDTO } from './types.js';

/**
 * Regex patterns recognizing English & Chinese iteration / revision modifiers
 * commonly produced by Codex, Antigravity, WorkBuddy, and researchers.
 */
const MODIFIER_PATTERNS: RegExp[] = [
  // v1, v2, v2.1, v3b
  /^v\d+(?:\.\d+)*[a-z]?$/i,
  // ver1, ver2, rev, rev2
  /^(?:ver|rev)\d*[a-z]?$/i,
  // Common English version / status suffixes
  /^(?:revised|revision|final\d*|draft\d*|new\d*|updated?|fixed|fix\d*|edited|clean|copy\d*|bak|backup|old|vfinal|latest|prev|previous|vnew)$/i,
  // Date stamps: 20261110, 2026-11-10, 1024, 1101
  /^(?:20\d{6}|20\d{2}-\d{2}-\d{2}|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/,
  // Chinese "...版" (e.g. 修改版 / 添加版 / 名称版 / 导师建议版 / 红字版 / 专业版 / 矢量版 / 润色版 / 整合版)
  /^.{1,18}版$/,
  // Chinese revision / edit / polish / layout / draft phrases
  /^.{0,16}(?:修改|修订|改动|调整|更新|重绘|标红|润色|精简|优化|补充|添加|增加|新增|核查|核验|审核|整合|合并|配色|总览|初稿|终稿|定稿|红字稿|对照稿|修订稿|修订模式|成图|预览)$/,
];

const VISUAL_FORMAT_PRIORITY: Record<string, number> = {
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

export interface AnalyzedFileName {
  stem: string;
  leadNum: string | null;
  leadSub: string;
  core: string;
  coreParts: string[];
  modifierParts: string[];
}

function splitLeadingNumber(stem: string): { leadNum: string | null; leadSub: string; rest: string } {
  // Match leading figure/table/item numbering like "02_", "04b_", "Figure_1_", "Fig2-", "Table_3_"
  const m = stem.match(
    /^(?:(?:fig(?:ure)?|table|tab|supp(?:lement)?|s)[_\-\s]*)?0*(\d+)([a-z])?(?:[_\-\s]+)(.+)$/i
  );
  if (m && m[3]) {
    const rawNum = m[1];
    // Avoid treating 4-digit/8-digit date prefixes like "1024_" or "20261110_" as figure numbers
    if (rawNum.length >= 4) {
      return { leadNum: null, leadSub: '', rest: stem };
    }
    return {
      leadNum: rawNum,
      leadSub: (m[2] ?? '').toLowerCase(),
      rest: m[3],
    };
  }
  return { leadNum: null, leadSub: '', rest: stem };
}

export function analyzeArtifactFileName(fileName: string): AnalyzedFileName {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  const { leadNum, leadSub, rest } = splitLeadingNumber(stem);

  const parts = rest
    .split(/[_\-\s·()（）【】[\]]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const coreParts: string[] = [];
  const modifierParts: string[] = [];

  for (const part of parts) {
    if (MODIFIER_PATTERNS.some((pat) => pat.test(part))) {
      modifierParts.push(part);
    } else {
      coreParts.push(part);
    }
  }

  // Never strip everything away; fall back to first segment as core if all segments looked like modifiers
  if (coreParts.length === 0 && parts.length > 0) {
    coreParts.push(parts[0]);
    modifierParts.splice(0, modifierParts.length, ...parts.slice(1));
  }

  const core = coreParts.join('_').toLowerCase();
  return { stem, leadNum, leadSub, core, coreParts, modifierParts };
}

function extractBigrams(text: string): Set<string> {
  const compact = text.toLowerCase().replace(/[_\-\s+]+/g, '');
  const set = new Set<string>();
  if (compact.length < 2) {
    if (compact) set.add(compact);
    return set;
  }
  for (let i = 0; i < compact.length - 1; i++) {
    set.add(compact.slice(i, i + 2));
  }
  return set;
}

function diceSimilarity(a: string, b: string): number {
  const ba = extractBigrams(a);
  const bb = extractBigrams(b);
  if (ba.size === 0 || bb.size === 0) return 0;
  let inter = 0;
  for (const g of ba) {
    if (bb.has(g)) inter++;
  }
  return (2 * inter) / (ba.size + bb.size);
}

/**
 * Extracts a concise human-readable iteration label for an artifact (e.g. "图例修订 · v3", "导师建议版", "原版").
 */
export function buildVersionLabel(analyzed: AnalyzedFileName, baseCore?: string): string {
  const extraTokens: string[] = [];
  if (baseCore && analyzed.core.startsWith(`${baseCore}_`) && analyzed.core.length > baseCore.length + 1) {
    const tail = analyzed.core.slice(baseCore.length + 1).split('_').filter(Boolean);
    extraTokens.push(...tail);
  }
  // Put meaningful Chinese/version descriptors before plain numeric dates
  const nonDates = analyzed.modifierParts.filter((p) => !/^(?:20\d{6}|20\d{2}-\d{2}-\d{2})$/.test(p));
  const dates = analyzed.modifierParts.filter((p) => /^(?:20\d{6}|20\d{2}-\d{2}-\d{2})$/.test(p));
  const combined = [...extraTokens, ...nonDates, ...dates];

  if (combined.length > 0) {
    return combined.slice(0, 3).join(' · ');
  }
  if (analyzed.leadNum && analyzed.leadSub) {
    return `变体 ${analyzed.leadNum}${analyzed.leadSub}`;
  }
  return '原版';
}

export interface VersionMatchResult {
  score: number;
  matchReason: string;
  versionLabel: string;
}

export function matchArtifactVersion(
  target: Pick<ArtifactRecord, 'canonicalPath' | 'fileName'>,
  candidate: Pick<ArtifactRecord, 'canonicalPath' | 'fileName'>
): VersionMatchResult | null {
  const a = analyzeArtifactFileName(target.fileName);
  const b = analyzeArtifactFileName(candidate.fileName);
  if (!a.core || !b.core) return null;

  const sameDir = path.dirname(target.canonicalPath) === path.dirname(candidate.canonicalPath);

  // Hard guard: in the same directory, distinct primary numbering (e.g. 01_ vs 02_, 04_ vs 05_, Fig1 vs Fig2)
  // represents distinct figures/tables rather than versions of the same artifact.
  if (sameDir && a.leadNum !== null && b.leadNum !== null && a.leadNum !== b.leadNum) {
    return null;
  }

  // 1. Exact stripped core match (handles v1/v2, revised, xx修改版, xx添加版, xx名称版, 导师建议版_xxx, etc.)
  if (a.core === b.core && a.core.length >= 2) {
    return {
      score: sameDir ? 1.0 : 0.96,
      matchReason: sameDir ? '同名核心版本' : '跨目录同名版本',
      versionLabel: buildVersionLabel(b, a.core),
    };
  }

  // 2. Clean prefix extension separated by "_" (e.g. 年龄OR_按研究人群分组 -> 年龄OR_按研究人群分组_全线性横轴)
  const shorter = a.core.length <= b.core.length ? a.core : b.core;
  const longer = a.core.length <= b.core.length ? b.core : a.core;
  if (shorter.length >= 4 && longer.startsWith(`${shorter}_`)) {
    // Require either same directory or substantial shared prefix (>= 6 chars) for cross-directory match
    if (sameDir || shorter.length >= 6) {
      return {
        score: sameDir ? 0.9 : 0.84,
        matchReason: sameDir ? '同系列细分变体' : '跨目录细分变体',
        versionLabel: buildVersionLabel(b, shorter),
      };
    }
  }

  // 3. Core character-bigram similarity (catches minor renames like 04_年龄OR_按人群_全线性横轴 vs 04b_年龄OR_按参考图顺序_全线性横轴
  //    or 省级患病率地图 vs 省级感染率地图)
  const sim = diceSimilarity(a.core, b.core);
  if (sameDir && sim >= 0.62) {
    return {
      score: Number(sim.toFixed(3)),
      matchReason: `相似命名版本 (${Math.round(sim * 100)}%)`,
      versionLabel: buildVersionLabel(b),
    };
  }
  if (!sameDir && sim >= 0.78) {
    return {
      score: Number(sim.toFixed(3)),
      matchReason: `跨目录相似版本 (${Math.round(sim * 100)}%)`,
      versionLabel: buildVersionLabel(b),
    };
  }

  return null;
}

function isVisualArtifact(a: Pick<ArtifactRecord, 'category' | 'ext'>): boolean {
  return a.category === 'image' || a.ext.toLowerCase() === '.pdf';
}

function compareRepresentative(a: ArtifactRecord, b: ArtifactRecord): number {
  const existDiff = (b.existsOnDisk ? 1 : 0) - (a.existsOnDisk ? 1 : 0);
  if (existDiff !== 0) return existDiff;
  const ra = VISUAL_FORMAT_PRIORITY[a.ext.toLowerCase()] ?? 50;
  const rb = VISUAL_FORMAT_PRIORITY[b.ext.toLowerCase()] ?? 50;
  if (ra !== rb) return ra - rb;
  const finalDiff = (b.statusFlag === 'final' ? 1 : 0) - (a.statusFlag === 'final' ? 1 : 0);
  if (finalDiff !== 0) return finalDiff;
  return (b.mtimeMs || b.lastSeenMs) - (a.mtimeMs || a.lastSeenMs);
}

/**
 * Finds and deduplicates historical / iterative versions of `target` from `candidates`.
 * Multi-format exports of the same version (same `groupId`) are collapsed into a single
 * best representative (preferring on-disk PNG/image formats for side-by-side comparison).
 */
export function findArtifactVersionCandidates(
  target: ArtifactRecord,
  candidates: ArtifactRecord[],
  limit = 18
): ArtifactVersionCandidateDTO[] {
  const targetVisual = isVisualArtifact(target);
  const grouped = new Map<string, ArtifactRecord[]>();

  for (const cand of candidates) {
    if (cand.id === target.id) continue;
    // Same groupId means same version exported to another format (e.g. PNG & PDF), not a historical version
    if (target.groupId && cand.groupId && cand.groupId === target.groupId) continue;

    // Keep visual assets comparable across image & PDF; keep non-visual assets within same category
    if (targetVisual) {
      if (!isVisualArtifact(cand)) continue;
    } else if (cand.category !== target.category) {
      continue;
    }

    const bucketKey = cand.groupId ? `grp:${cand.groupId}` : `one:${cand.id}`;
    const list = grouped.get(bucketKey);
    if (list) list.push(cand);
    else grouped.set(bucketKey, [cand]);
  }

  const hits: ArtifactVersionCandidateDTO[] = [];
  const targetDir = path.dirname(target.canonicalPath);

  for (const members of grouped.values()) {
    members.sort(compareRepresentative);
    const rep = members[0];
    const match = matchArtifactVersion(target, rep);
    if (!match) continue;
    hits.push({
      artifact: rep,
      versionLabel: match.versionLabel,
      matchReason: match.matchReason,
      score: match.score,
      sameDir: path.dirname(rep.canonicalPath) === targetDir,
    });
  }

  // Sort primarily by recency (newest iteration first), breaking ties by match score
  hits.sort((a, b) => {
    const ta = a.artifact.mtimeMs || a.artifact.lastSeenMs;
    const tb = b.artifact.mtimeMs || b.artifact.lastSeenMs;
    if (tb !== ta) return tb - ta;
    return b.score - a.score;
  });

  return hits.slice(0, limit);
}
