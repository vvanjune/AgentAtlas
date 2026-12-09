import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

/**
 * Safely opens an external Agent SQLite database in strict read-only mode.
 * Never modifies, locks for write, or alters the source database.
 */
export function openExternalSqliteReadOnly(dbPath: string): DatabaseSync | null {
  if (!fs.existsSync(dbPath)) return null;

  // Attempt 1: Standard read-only open (sees active WAL data cleanly)
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 3000 });
    // Quick smoke query to confirm readable
    db.prepare('SELECT 1').get();
    return db;
  } catch {
    // Attempt 2: Immutable URI read-only fallback (works even in strict read-only directories where -shm cannot be created)
    try {
      const url = pathToFileURL(dbPath);
      url.search = 'mode=ro&immutable=1';
      const db = new DatabaseSync(url.href, { readOnly: true });
      db.prepare('SELECT 1').get();
      return db;
    } catch {
      return null;
    }
  }
}

export function parseTimestampMs(raw: unknown, fallbackMs = Date.now()): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Distinguish seconds vs milliseconds vs nanoseconds
    if (raw > 1e15) return Math.floor(raw / 1e6);
    if (raw > 1e12) return Math.floor(raw);
    return Math.floor(raw * 1000);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) return parseTimestampMs(num, fallbackMs);
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}
