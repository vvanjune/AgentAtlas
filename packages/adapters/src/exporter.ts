import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  type AtlasDatabase,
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

function sanitizeDirName(name: string): string {
  const cleaned = name.replace(/[/:*?"<>|\\]+/g, '_').trim();
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'untitled';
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

function resolveUniqueTargetPath(dir: string, fileName: string): string {
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  let candidate = path.join(dir, fileName);
  let counter = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}_${counter}${ext}`);
    counter++;
  }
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

  const nodes = db.listCollectionNodes(collection.id);
  const items = db.listCollectionItems(collection.id);

  // Build folder path map
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const getNodeRelPath = (nodeId: string | null): string => {
    const segs: string[] = [];
    let curId = nodeId;
    const guard = new Set<string>();
    while (curId && nodeById.has(curId) && !guard.has(curId)) {
      guard.add(curId);
      const n = nodeById.get(curId)!;
      segs.unshift(sanitizeDirName(n.name));
      curId = n.parentNodeId;
    }
    return segs.join(path.sep);
  };

  // Expand items (both single artifacts and whole sessions)
  const artifactJobs: Array<{ artifactId: string; folderRel: string; customLabel: string; itemNote: string }> = [];
  for (const item of items) {
    const folderRel = getNodeRelPath(item.nodeId);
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

  const manifestEntries: ManifestEntry[] = [];
  const errors: string[] = [];
  let exportedFiles = 0;
  let skippedMissing = 0;
  const seenExportKey = new Set<string>();

  for (const job of artifactJobs) {
    const dedupeKey = `${job.folderRel}::${job.artifactId}`;
    if (seenExportKey.has(dedupeKey)) continue;
    seenExportKey.add(dedupeKey);

    const prov = db.getArtifactProvenance(job.artifactId);
    if (!prov) continue;
    const art = prov.artifact;

    if (req.onlyFinal && art.statusFlag !== 'final') continue;

    if (!fs.existsSync(art.canonicalPath)) {
      skippedMissing++;
      continue;
    }

    const destDir = job.folderRel ? path.join(exportRoot, job.folderRel) : exportRoot;
    fs.mkdirSync(destDir, { recursive: true });

    const baseName = job.customLabel
      ? job.customLabel.endsWith(art.ext)
        ? sanitizeDirName(job.customLabel)
        : `${sanitizeDirName(job.customLabel)}${art.ext}`
      : art.fileName;

    const destPath = resolveUniqueTargetPath(destDir, baseName);

    try {
      if (req.mode === 'hardlink') {
        try {
          fs.linkSync(art.canonicalPath, destPath);
        } catch {
          fs.copyFileSync(art.canonicalPath, destPath);
        }
      } else {
        fs.copyFileSync(art.canonicalPath, destPath);
      }
      exportedFiles++;

      manifestEntries.push({
        exportedRelativePath: path.relative(exportRoot, destPath),
        originalPath: req.includePrivateProvenance ? art.canonicalPath : undefined,
        fileName: art.fileName,
        category: art.category,
        statusFlag: art.statusFlag,
        userNote: job.itemNote || art.userNote,
        contentHash: hashExportedFile(destPath),
        fileSize: fs.statSync(destPath).size,
        provenance: prov.events.slice(0, 5).map((e) => ({
          agentType: e.agentType,
          projectName: e.projectName,
          sessionTitle: e.sessionTitle,
          occurredAt: new Date(e.occurredAtMs).toISOString(),
          promptSnippet: req.includePrivateProvenance ? e.promptSnippet : '',
          commandSnippet: req.includePrivateProvenance ? e.commandSnippet : '',
        })),
      });
    } catch (err) {
      errors.push(`${art.fileName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const manifestMarkdownPath = path.join(exportRoot, 'PROVENANCE_MANIFEST.md');
  const manifestJsonPath = path.join(exportRoot, 'manifest.json');

  if (req.includeManifest !== false) {
    const mdLines: string[] = [
      `# ${collection.name} — 产出溯源归档清单`,
      '',
      `- **导出时间**：${new Date().toLocaleString('zh-CN')}`,
      `- **导出模式**：${req.mode === 'hardlink' ? '硬链接（与源文件共享内容，不可链接时复制）' : '独立复制'}`,
      `- **已归档文件数**：${exportedFiles}（跳过缺失文件：${skippedMissing}）`,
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

    fs.writeFileSync(manifestMarkdownPath, mdLines.join('\n'), 'utf8');
    fs.writeFileSync(
      manifestJsonPath,
      JSON.stringify(
        {
          collection: { id: collection.id, name: collection.name, description: collection.description },
          exportedAt: new Date().toISOString(),
          exportedFiles,
          skippedMissing,
          entries: manifestEntries,
        },
        null,
        2
      ),
      'utf8'
    );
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
