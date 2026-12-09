import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  computeFastContentHash,
  type ArtifactRecord,
  type RelocateCandidateDTO,
} from '@agent-atlas/core';

const execFileAsync = promisify(execFile);

/**
 * Searches macOS Spotlight (mdfind) for moved/relocated files matching filename,
 * and verifies whether content hash matches the original fingerprint.
 */
export async function findRelocateCandidates(
  artifact: ArtifactRecord,
  limit = 15
): Promise<RelocateCandidateDTO[]> {
  if (!artifact.fileName) return [];

  let stdout = '';
  try {
    const res = await execFileAsync('mdfind', ['-name', artifact.fileName], {
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch {
    return [];
  }

  const lines = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && l !== artifact.canonicalPath);

  const candidates: RelocateCandidateDTO[] = [];
  for (const candidatePath of lines) {
    if (candidates.length >= limit) break;
    if (path.basename(candidatePath) !== artifact.fileName) continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(candidatePath);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }

    let hashMatched = false;
    if (artifact.contentHash && (artifact.fileSize === 0 || st.size === artifact.fileSize)) {
      try {
        const h = computeFastContentHash(candidatePath, st.size);
        hashMatched = h === artifact.contentHash;
      } catch {
        hashMatched = false;
      }
    }

    candidates.push({
      path: candidatePath,
      fileSize: st.size,
      mtimeMs: Math.floor(st.mtimeMs),
      hashMatched,
    });
  }

  candidates.sort((a, b) => Number(b.hashMatched) - Number(a.hashMatched) || b.mtimeMs - a.mtimeMs);
  return candidates;
}
