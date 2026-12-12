import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  type AtlasDatabase,
  type ExportArtifactBundleItem,
  type ExportRequestDTO,
  type ExportResultDTO,
} from '@agent-atlas/core';

interface ManifestEntry {
  exportedRelativePath: string;
  originalPath?: string;
  fileName: string;
  category: string;
  statusFlag: string;
  userNote: string;
  contentHash: string;
  fileSize: number;
  provenance: Array<{
    agentType: string;
    projectName: string;
    sessionTitle: string;
    occurredAt: string;
    promptSnippet: string;
    commandSnippet: string;
  }>;
}

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i;
const RESERVED_MANIFEST_NAMES = new Set(['manifest.json', 'provenance_manifest.md']);

function sanitizeDirName(name: string): string {
  const cleaned = name.replace(/[\x00-\x1f/:*?"<>|\\]+/g, '_').trim().replace(/[. ]+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'untitled';
  return WINDOWS_RESERVED_NAME_RE.test(cleaned) ? `_${cleaned}` : cleaned;
}

function sanitizeFileName(name: string): string {
  name = name.replace(/[. ]+$/, '');
  const ext = path.extname(name);
  const rawStem = ext ? name.slice(0, -ext.length) : name;
  const cleanedStem = rawStem.replace(/[\x00-\x1f/:*?"<>|\\]+/g, '_').trim().replace(/[. ]+$/, '');
  const cleanedExt = ext.replace(/[\x00-\x1f/:*?"<>|\\]+/g, '_').trim();
  const stem =
    !cleanedStem || cleanedStem === '.' || cleanedStem === '..'
      ? 'untitled'
      : WINDOWS_RESERVED_NAME_RE.test(cleanedStem)
        ? `_${cleanedStem}`
        : cleanedStem;
  return `${stem}${cleanedExt}`;
}

function hashExportedFile(file: string): string {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.alloc(256 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (let count = fs.readSync(fd, buffer); count > 0; count = fs.readSync(fd, buffer)) {
      hash.update(buffer.subarray(0, count));
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

function resolveUniqueTargetPath(dir: string, fileName: string, usedLowerNames: Set<string>): string {
  const safeName = sanitizeFileName(fileName);
  const ext = path.extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  let candidateName = safeName;
  let candidate = path.join(dir, candidateName);
  let counter = 2;
  while (usedLowerNames.has(candidateName.toLowerCase()) || fs.existsSync(candidate)) {
    candidateName = `${stem}_${counter}${ext}`;
    candidate = path.join(dir, candidateName);
    counter++;
  }
  usedLowerNames.add(candidateName.toLowerCase());
  return candidate;
}

/**
 * Exports a virtual Collection tree into a clean directory bundle (without moving original files),
 * accompanied by PROVENANCE_MANIFEST.md and manifest.json for full paper/project traceability.
 */
export function exportCollectionBundle(db: AtlasDatabase, req: ExportRequestDTO): ExportResultDTO {
  const collections = db.listCollections();
  const collection = collections.find((c) => c.id === req.collectionId);
  if (!collection) {
    throw new Error(`未找到专题合集: ${req.collectionId}`);
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const exportRoot = fs.mkdtempSync(path.join(req.targetDir, `${sanitizeDirName(collection.name)}_bundle_${stamp}_`));
  const includeManifest = req.includeManifest !== false;

  const usedNamesByDir = new Map<string, Set<string>>();
  const getUsedSet = (dirPath: string): Set<string> => {
    let s = usedNamesByDir.get(dirPath);
    if (!s) {
      s = new Set<string>();
      if (includeManifest && dirPath === exportRoot) {
        for (const reserved of RESERVED_MANIFEST_NAMES) s.add(reserved);
      }
      usedNamesByDir.set(dirPath, s);
    }
    return s;
  };
  // Pre-seed exportRoot reservations immediately
  getUsedSet(exportRoot);

  const nodes = db.listCollectionNodes(collection.id);
  const items = db.listCollectionItems(collection.id);

  // Build conflict-free folder path map (respecting reserved manifest names & case-insensitive collisions)
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const nodeRelPathMap = new Map<string, string>();
  const resolveNodeRelPath = (nodeId: string | null, visiting = new Set<string>()): string => {
    if (!nodeId || !nodeById.has(nodeId) || visiting.has(nodeId)) return '';
    const cached = nodeRelPathMap.get(nodeId);
    if (cached !== undefined) return cached;

    visiting.add(nodeId);
    const n = nodeById.get(nodeId)!;
    const parentRel = n.parentNodeId ? resolveNodeRelPath(n.parentNodeId, visiting) : '';
    const parentAbs = parentRel ? path.join(exportRoot, parentRel) : exportRoot;
    const usedInParent = getUsedSet(parentAbs);

    const baseDirName = sanitizeDirName(n.name);
    let candidateName = baseDirName;
    let counter = 2;
    while (usedInParent.has(candidateName.toLowerCase())) {
      candidateName = `${baseDirName}_${counter}`;
      counter++;
    }
    usedInParent.add(candidateName.toLowerCase());

    const rel = parentRel ? path.join(parentRel, candidateName) : candidateName;
    nodeRelPathMap.set(nodeId, rel);
    return rel;
  };
  for (const n of nodes) {
    resolveNodeRelPath(n.id);
  }

  // Expand items (both single artifacts and whole sessions)
  const artifactJobs: Array<{ artifactId: string; folderRel: string; customLabel: string; itemNote: string }> = [];
  for (const item of items) {
    const folderRel = resolveNodeRelPath(item.nodeId);
    if (item.itemType === 'artifact') {
      artifactJobs.push({
        artifactId: item.refId,
        folderRel,
        customLabel: item.customLabel,
        itemNote: item.note,
      });
    } else if (item.itemType === 'session') {
      const sessArts = db.getSessionDeliveryFiles(item.refId);
      for (const a of sessArts) {
        artifactJobs.push({
          artifactId: a.id,
          folderRel,
          customLabel: '',
          itemNote: item.note,
        });
      }
    }
  }

  // Batch-load all required artifacts + top-5 provenance events (avoids O(N) full provenance queries)
  const exportDataMap: Map<string, ExportArtifactBundleItem> = db.getArtifactsForExport(
    artifactJobs.map((j) => j.artifactId)
  );

  const manifestEntries: ManifestEntry[] = [];
  const errors: string[] = [];
  let exportedFiles = 0;
  let skippedMissing = 0;
  const seenExportKey = new Set<string>();

  for (const job of artifactJobs) {
    const dedupeKey = `${job.folderRel}::${job.artifactId}`;
    if (seenExportKey.has(dedupeKey)) continue;
    seenExportKey.add(dedupeKey);

    const bundleItem = exportDataMap.get(job.artifactId);
    if (!bundleItem) {
      skippedMissing++;
      continue;
    }
    const art = bundleItem.artifact;

    if (req.onlyFinal && art.statusFlag !== 'final') continue;

    if (!fs.existsSync(art.canonicalPath)) {
      skippedMissing++;
      continue;
    }

    const destDir = job.folderRel ? path.join(exportRoot, job.folderRel) : exportRoot;


    const baseName = job.customLabel
      ? job.customLabel.endsWith(art.ext)
        ? sanitizeFileName(job.customLabel)
        : `${sanitizeDirName(job.customLabel)}${art.ext}`
      : art.fileName;

    const destPath = resolveUniqueTargetPath(destDir, baseName, getUsedSet(destDir));
    let createdDest = false;

    try {
      fs.mkdirSync(destDir, { recursive: true });
      if (fs.existsSync(destPath)) {
        throw new Error(`目标文件已存在，拒绝覆盖: ${path.basename(destPath)}`);
      }
      if (req.mode === 'hardlink') {
        try {
          fs.linkSync(art.canonicalPath, destPath);
        } catch {
          if (fs.existsSync(destPath)) {
            throw new Error(`硬链接回退复制时目标已存在: ${path.basename(destPath)}`);
          }
          fs.copyFileSync(art.canonicalPath, destPath, fs.constants.COPYFILE_EXCL);
        }
      } else {
        fs.copyFileSync(art.canonicalPath, destPath, fs.constants.COPYFILE_EXCL);
      }
      createdDest = true;

      const contentHash = hashExportedFile(destPath);
      const fileSize = fs.statSync(destPath).size;

      manifestEntries.push({
        exportedRelativePath: path.relative(exportRoot, destPath),
        originalPath: req.includePrivateProvenance ? art.canonicalPath : undefined,
        fileName: art.fileName,
        category: art.category,
        statusFlag: art.statusFlag,
        userNote: job.itemNote || art.userNote,
        contentHash,
        fileSize,
        provenance: bundleItem.events.map((e) => ({
          agentType: e.agentType,
          projectName: e.projectName,
          sessionTitle: e.sessionTitle,
          occurredAt: new Date(e.occurredAtMs).toISOString(),
          promptSnippet: req.includePrivateProvenance ? e.promptSnippet : '',
          commandSnippet: req.includePrivateProvenance ? e.commandSnippet : '',
        })),
      });
      exportedFiles++;
    } catch (err) {
      if (createdDest) {
        try {
          fs.unlinkSync(destPath);
        } catch {
          // ignore cleanup error
        }
      }
      errors.push(`${art.fileName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let manifestMarkdownPath = '';
  let manifestJsonPath = '';

  if (includeManifest) {
    const mdTarget = path.join(exportRoot, 'PROVENANCE_MANIFEST.md');
    const jsonTarget = path.join(exportRoot, 'manifest.json');

    const mdLines: string[] = [
      `# ${collection.name} — 产出溯源归档清单`,
      '',
      `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
      `- **导出模式**：${req.mode === 'hardlink' ? '硬链接（与源文件共享内容，不可链接时复制）' : '独立复制'}`,
      `- **已归档文件数**：${exportedFiles}（跳过缺失文件：${skippedMissing}${errors.length > 0 ? `，失败：${errors.length}` : ''}）`,
      collection.description ? `- **专题说明**：${collection.description}` : '',
      '',
      '---',
      '',
    ].filter(Boolean);

    for (const entry of manifestEntries) {
      mdLines.push(`## ${entry.exportedRelativePath}`);
      if (entry.originalPath) mdLines.push(`- **原文件路径**：\`${entry.originalPath}\``);
      mdLines.push(`- **类别 / 状态**：\`${entry.category}\` / \`${entry.statusFlag}\``);
      if (entry.userNote) mdLines.push(`- **备注**：${entry.userNote}`);
      if (entry.contentHash) mdLines.push(`- **SHA-256 指纹**：\`${entry.contentHash.slice(0, 24)}…\``);
      if (entry.provenance.length > 0) {
        mdLines.push('- **对话溯源**：');
        for (const p of entry.provenance) {
          mdLines.push(
            `  - **[${p.agentType}]** ${p.sessionTitle}（${p.occurredAt.slice(0, 16).replace('T', ' ')}）`
          );
          if (p.promptSnippet) mdLines.push(`    - 触发 Prompt：${p.promptSnippet}`);
          if (p.commandSnippet) mdLines.push(`    - 执行命令：\`${p.commandSnippet}\``);
        }
      }
      mdLines.push('');
    }

    try {
      fs.writeFileSync(mdTarget, mdLines.join('\n'), { encoding: 'utf8', flag: 'wx' });
      manifestMarkdownPath = mdTarget;
    } catch (err) {
      errors.push(`PROVENANCE_MANIFEST.md 写入失败: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      fs.writeFileSync(
        jsonTarget,
        JSON.stringify(
          {
            collection: { id: collection.id, name: collection.name, description: collection.description },
            exportedAt: new Date().toISOString(),
            exportedFiles,
            skippedMissing,
            failedFiles: errors.length,
            entries: manifestEntries,
          },
          null,
          2
        ),
        { encoding: 'utf8', flag: 'wx' }
      );
      manifestJsonPath = jsonTarget;
    } catch (err) {
      errors.push(`manifest.json 写入失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    exportRoot,
    exportedFiles,
    skippedMissing,
    manifestMarkdownPath,
    manifestJsonPath,
    errors,
  };
}
