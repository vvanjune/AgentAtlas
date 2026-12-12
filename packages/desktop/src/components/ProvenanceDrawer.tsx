import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  Clock,
  Code2,
  Database,
  ExternalLink,
  Eye,
  FileSearch,
  FileText,
  Filter,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCompare,
  History,
  Image as ImageIcon,
  Save,
  Star,
  Terminal,
  X,
} from 'lucide-react';
import type {
  ArtifactProvenanceDTO,
  ArtifactRecord,
  ArtifactRole,
  ArtifactStatus,
  ProvenanceEventDetail,
  RelocateCandidateDTO,
} from '@agent-atlas/core';
import type { TextPreviewDTO } from '../../electron/ipc-types';
import { OriginalChatActions } from './OriginalChatActions';
import {
  AGENT_META,
  CATEGORY_LABELS,
  EVENT_TYPE_LABELS,
  REASON_CODE_LABELS,
  ROLE_META,
  TIER_LABELS,
  canShowThumb,
  contentUrl,
  formatBytes,
  formatDateTime,
  pdfPreviewUrl,
  thumbUrl,
} from '../utils/format';
import { VersionCompareModal } from './VersionCompareModal';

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

function compareGroupFormats(
  a: { id: string; ext: string; fileName: string; existsOnDisk: boolean },
  b: { id: string; ext: string; fileName: string; existsOnDisk: boolean }
): number {
  const existDiff = (b.existsOnDisk ? 1 : 0) - (a.existsOnDisk ? 1 : 0);
  if (existDiff !== 0) return existDiff;
  const ra = FORMAT_PRIORITY[a.ext.toLowerCase()] ?? 50;
  const rb = FORMAT_PRIORITY[b.ext.toLowerCase()] ?? 50;
  if (ra !== rb) return ra - rb;
  return a.ext.localeCompare(b.ext) || a.fileName.localeCompare(b.fileName) || a.id.localeCompare(b.id);
}

function isMeaningfulProvenanceEvent(ev: ProvenanceEventDetail): boolean {
  return (
    ev.extractionTier === 'tier0_manifest' ||
    ev.extractionTier === 'tier_doc_backfill' ||
    ev.eventType !== 'viewed'
  );
}

function isVisualComparable(a: Pick<ArtifactRecord, 'category' | 'ext' | 'existsOnDisk'>): boolean {
  return a.existsOnDisk && (a.category === 'image' || a.ext.toLowerCase() === '.pdf');
}

function getParentFolderLabel(canonicalPath: string): string {
  const parts = canonicalPath.split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : '';
}

type RelatedGroupKey = 'visual' | 'document' | 'data' | 'code';

const RELATED_GROUP_META: Array<{
  key: RelatedGroupKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  iconClass: string;
}> = [
  { key: 'visual', label: '图表与图像', icon: ImageIcon, iconClass: 'text-indigo-500' },
  { key: 'document', label: '文档与引用', icon: FileText, iconClass: 'text-sky-500' },
  { key: 'data', label: '数据与表格', icon: Database, iconClass: 'text-emerald-500' },
  { key: 'code', label: '配套脚本与代码', icon: Code2, iconClass: 'text-violet-500' },
];

function bucketRelatedFiles(list: ArtifactRecord[]): Array<{ key: RelatedGroupKey; items: ArtifactRecord[] }> {
  const buckets: Record<RelatedGroupKey, ArtifactRecord[]> = {
    visual: [],
    document: [],
    data: [],
    code: [],
  };
  for (const item of list) {
    if (item.category === 'image') buckets.visual.push(item);
    else if (item.category === 'document' || item.category === 'citation') buckets.document.push(item);
    else if (item.category === 'data') buckets.data.push(item);
    else buckets.code.push(item);
  }
  return RELATED_GROUP_META.map((m) => ({ key: m.key, items: buckets[m.key] })).filter((g) => g.items.length > 0);
}

function RelatedThumb({ item }: { item: ArtifactRecord }) {
  const [err, setErr] = useState(false);
  const show = item.existsOnDisk && canShowThumb(item.category, item.ext) && !err;
  if (show) {
    return (
      <img
        src={thumbUrl(item.id, item.mtimeMs)}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setErr(true)}
        className="h-8 w-11 shrink-0 rounded-md border border-[var(--border-subtle)] bg-slate-100 object-cover dark:bg-slate-900"
      />
    );
  }
  return (
    <div className="flex h-8 w-11 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[9.5px] font-semibold uppercase text-[var(--text-muted)]">
      {item.category === 'citation' ? (
        <BookOpen className="h-3.5 w-3.5 text-amber-500" />
      ) : item.category === 'data' ? (
        <Database className="h-3.5 w-3.5 text-emerald-500" />
      ) : item.category === 'code' ? (
        <Code2 className="h-3.5 w-3.5 text-violet-500" />
      ) : (
        (item.ext || CATEGORY_LABELS[item.category]).replace(/^\./, '').slice(0, 4)
      )}
    </div>
  );
}

interface ProvenanceDrawerProps {
  artifactId: string | null;
  preferredSessionId?: string | null;
  width?: number;
  onClose: () => void;
  onSelectArtifact: (artifactId: string) => void;
  onArtifactUpdated: () => void;
  onOpenAddToCollection: (artifactId: string) => void;
  onProvenanceLoaded?: (artifactId: string, sessionIds: string[]) => void;
}

export function ProvenanceDrawer({
  artifactId,
  preferredSessionId,
  width = 450,
  onClose,
  onSelectArtifact,
  onArtifactUpdated,
  onOpenAddToCollection,
  onProvenanceLoaded,
}: ProvenanceDrawerProps) {
  const [data, setData] = useState<ArtifactProvenanceDTO | null>(null);
  const [textPreview, setTextPreview] = useState<TextPreviewDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [pdfPreviewState, setPdfPreviewState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [compactEvents, setCompactEvents] = useState(true);
  const [relatedTab, setRelatedTab] = useState<'session' | 'dir' | 'versions'>('session');
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareInitialId, setCompareInitialId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [relocating, setRelocating] = useState(false);
  const [candidates, setCandidates] = useState<RelocateCandidateDTO[] | null>(null);

  useEffect(() => {
    if (!artifactId) {
      setData(null);
      setTextPreview(null);
      setCompareOpen(false);
      onProvenanceLoaded?.('', []);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setCandidates(null);
    setTextPreview(null);
    setPdfPreviewState('loading');

    void window.atlasApi.getProvenance(artifactId).then(async (prov) => {
      if (cancelled) return;
      setData(prov);
      setNoteDraft(prov?.artifact.userNote ?? '');
      setLoading(false);

      if (prov) {
        // Default to first non-empty related tab when current tab has no items
        if (prov.sameSessionFiles.length > 0) setRelatedTab('session');
        else if (prov.versionCandidates.length > 0) setRelatedTab('versions');
        else if (prov.sameDirFiles.length > 0) setRelatedTab('dir');
        else setRelatedTab('session');

        // Pass primary producing/modifying session IDs to outline highlight (avoids noisy pure-viewed sessions)
        const keyEvs = prov.events.filter(isMeaningfulProvenanceEvent);
        const sourceEvs = keyEvs.length > 0 ? keyEvs : prov.events;
        onProvenanceLoaded?.(
          artifactId,
          Array.from(new Set(sourceEvs.map((e) => e.sessionId).filter(Boolean)))
        );
      } else {
        onProvenanceLoaded?.(artifactId, []);
      }

      if (
        prov &&
        prov.artifact.existsOnDisk &&
        prov.artifact.category !== 'image' &&
        prov.artifact.ext !== '.pdf'
      ) {
        const tp = await window.atlasApi.readTextPreview(artifactId);
        if (!cancelled) setTextPreview(tp);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [artifactId, onProvenanceLoaded]);

  const visualVersionCandidates = useMemo(
    () => (data?.versionCandidates ?? []).filter((c) => isVisualComparable(c.artifact)),
    [data?.versionCandidates]
  );

  const keyEvents = useMemo(
    () => (data?.events ?? []).filter(isMeaningfulProvenanceEvent),
    [data?.events]
  );

  const displayedEvents = useMemo(() => {
    if (!data) return [];
    if (compactEvents && keyEvents.length > 0) return keyEvents;
    return data.events;
  }, [data, compactEvents, keyEvents]);

  const sourceSessions = new Set(keyEvents.filter(event => event.canOpenChat).map(event => event.sessionId));
  const primaryChat = preferredSessionId === undefined
    ? sourceSessions.size === 1 ? sourceSessions.values().next().value : undefined
    : preferredSessionId;
  const hiddenNoiseCount = data ? data.events.length - keyEvents.length : 0;

  const groupedSessionFiles = useMemo(
    () => bucketRelatedFiles(data?.sameSessionFiles ?? []),
    [data?.sameSessionFiles]
  );

  const groupedDirFiles = useMemo(
    () => bucketRelatedFiles(data?.sameDirFiles ?? []),
    [data?.sameDirFiles]
  );

  const refreshCurrentProvenance = () => {
    if (!artifactId) return;
    void window.atlasApi.getProvenance(artifactId).then((prov) => {
      if (prov) {
        setData(prov);
        setNoteDraft(prov.artifact.userNote ?? '');
      }
    });
  };

  if (!artifactId) return null;

  const art = data?.artifact;

  const handleStatusChange = async (statusFlag: ArtifactStatus) => {
    if (!art) return;
    const updated = await window.atlasApi.updateArtifactMeta(art.id, { statusFlag });
    if (updated && data) {
      setData({ ...data, artifact: updated });
      onArtifactUpdated();
    }
  };

  const handleRoleOverride = async (userRoleOverride: ArtifactRole | '') => {
    if (!art) return;
    const updated = await window.atlasApi.updateArtifactMeta(art.id, { userRoleOverride });
    if (updated && data) {
      setData({ ...data, artifact: updated });
      onArtifactUpdated();
    }
  };

  const handleSaveNote = async () => {
    if (!art) return;
    setSavingNote(true);
    try {
      const updated = await window.atlasApi.updateArtifactMeta(art.id, { userNote: noteDraft });
      if (updated && data) {
        setData({ ...data, artifact: updated });
        onArtifactUpdated();
      }
    } finally {
      setSavingNote(false);
    }
  };

  const handleFindMoved = async () => {
    if (!art) return;
    setRelocating(true);
    try {
      const list = await window.atlasApi.findRelocateCandidates(art.id);
      setCandidates(list);
    } finally {
      setRelocating(false);
    }
  };

  const handleApplyRelocate = async (newPath: string) => {
    if (!art) return;
    const updated = await window.atlasApi.applyRelocatePath(art.id, newPath);
    if (updated && data) {
      setData({ ...data, artifact: updated });
      setCandidates(null);
      onArtifactUpdated();
    }
  };

  return (
    <aside
      style={{ width }}
      className="flex h-full shrink-0 flex-col bg-[var(--bg-panel)] shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-semibold" title={art?.fileName}>
              {art?.fileName ?? '加载溯源中…'}
            </h3>
            {art && (
              <span
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${ROLE_META[art.role].badgeBg} ${ROLE_META[art.role].badgeText}`}
              >
                {ROLE_META[art.role].label}
              </span>
            )}
            {art && (
              <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                {CATEGORY_LABELS[art.category]}
              </span>
            )}
          </div>
          {art && (
            <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]" title={art.canonicalPath}>
              {art.canonicalPath}
            </div>
          )}
          {art?.purpose && (
            <div className="mt-1 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
              用途：{art.purpose}
            </div>
          )}
          {primaryChat && <div className="mt-2 text-xs"><OriginalChatActions key={primaryChat} sessionId={primaryChat} /></div>}
        </div>
        <button
          onClick={onClose}
          className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {!art || !data ? (
        <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
          正在读取溯源脉络…
        </div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {/* Missing file alert + Spotlight fingerprint relocator */}
          {!art.existsOnDisk && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs dark:border-rose-500/35 dark:bg-rose-500/10">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium text-rose-700 dark:text-rose-300">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>原路径文件已移动或删除</span>
                </div>
                <button
                  onClick={() => void handleFindMoved()}
                  disabled={relocating}
                  className="flex items-center gap-1 rounded-lg bg-rose-200/80 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-200 dark:bg-rose-500/20 dark:text-rose-200 dark:hover:bg-rose-500/35"
                >
                  <FileSearch className="h-3.5 w-3.5" />
                  {window.atlasApi.platform === 'win32' ? '选择文件的新位置' : relocating ? 'Spotlight 检索中…' : '本机寻回'}
                </button>
              </div>

              {candidates && (
                <div className="mt-2.5 space-y-1.5 border-t border-rose-200 pt-2 dark:border-rose-500/20">
                  {candidates.length === 0 ? (
                    <div className="text-[11px] text-rose-700 dark:text-rose-200/80">{window.atlasApi.platform === 'win32' ? '尚未选择可用文件。' : '未在磁盘找到同名文件。'}</div>
                  ) : (
                    candidates.map((c) => (
                      <div
                        key={c.path}
                        className="flex items-center justify-between gap-2 rounded-lg bg-white/90 px-2 py-1.5 dark:bg-slate-950/40"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            {c.hashMatched && (
                              <span className="flex items-center gap-0.5 rounded bg-emerald-100 px-1 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300">
                                <CheckCircle2 className="h-3 w-3" /> 指纹完全匹配
                              </span>
                            )}
                            <span className="text-[10px] text-[var(--text-muted)]">{formatBytes(c.fileSize)}</span>
                          </div>
                          <div className="truncate font-mono text-[10px] text-[var(--text-secondary)]" title={c.path}>
                            {c.path}
                          </div>
                        </div>
                        <button
                          onClick={() => void handleApplyRelocate(c.path)}
                          className="shrink-0 rounded bg-indigo-600 px-2 py-1 text-[10px] font-medium text-white hover:bg-indigo-500"
                        >
                          重新绑定
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {/* Native Preview Area */}
          {art.existsOnDisk && (
            <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
              {art.category === 'image' ? (
                <div className="flex max-h-64 items-center justify-center bg-[repeating-conic-gradient(rgba(148,163,184,0.08)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-2">
                  <img
                    src={contentUrl(art.id)}
                    alt={art.fileName}
                    className="max-h-60 max-w-full rounded object-contain"
                  />
                </div>
              ) : art.ext === '.pdf' ? (
                <div
                  onClick={() => void window.atlasApi.quickLookFile(art.id)}
                  title={window.atlasApi.platform === 'win32' ? '点击或按空格键使用默认 PDF 应用' : '点击或按空格键使用 Quick Look 查看完整 PDF'}
                  className="group relative flex min-h-[210px] max-h-72 w-full cursor-pointer items-center justify-center bg-[repeating-conic-gradient(rgba(148,163,184,0.08)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-2"
                >
                  {pdfPreviewState !== 'error' ? (
                    <>
                      {pdfPreviewState === 'loading' && (
                        <div className="absolute inset-0 flex items-center justify-center text-xs text-[var(--text-muted)]">
                          正在渲染 PDF 高清预览…
                        </div>
                      )}
                      <img
                        key={art.id}
                        src={pdfPreviewUrl(art.id, art.mtimeMs)}
                        alt={art.fileName}
                        decoding="async"
                        onLoad={() => setPdfPreviewState('ready')}
                        onError={() => setPdfPreviewState('error')}
                        className={`max-h-64 max-w-full rounded bg-white object-contain shadow-sm transition-opacity ${
                          pdfPreviewState === 'ready' ? 'opacity-100' : 'opacity-0'
                        }`}
                      />
                    </>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
                      <Eye className="h-7 w-7 text-indigo-500/80" />
                      <span className="text-xs font-medium text-[var(--text-secondary)]">
                        PDF 矢量文档 ({formatBytes(art.fileSize)})
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        点击此处或按空格键打开完整 PDF
                      </span>
                    </div>
                  )}
                  <span className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-slate-900/80 px-2 py-0.5 text-[10px] font-medium text-slate-100 opacity-90 shadow-sm transition group-hover:bg-indigo-600">
                    PDF 预览 · 点击或按空格打开
                  </span>
                </div>
              ) : textPreview?.kind === 'csv' && textPreview.rows ? (
                <div className="max-h-56 overflow-auto text-[11px]">
                  <table className="w-full border-collapse text-left font-mono">
                    <tbody>
                      {textPreview.rows.slice(0, 40).map((row, ri) => (
                        <tr
                          key={ri}
                          className={
                            ri === 0
                              ? 'sticky top-0 bg-[var(--bg-elevated)] font-semibold'
                              : ri % 2 === 0
                                ? 'bg-[var(--bg-panel)]/40'
                                : ''
                          }
                        >
                          {row.map((cell, ci) => (
                            <td
                              key={ci}
                              className="max-w-[140px] truncate border-b border-r border-[var(--border-subtle)] px-2 py-1"
                              title={cell}
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : textPreview?.kind === 'text' && textPreview.content ? (
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {textPreview.content.slice(0, 8000)}
                </pre>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 p-6 text-center">
                  <img
                    src={thumbUrl(art.id, art.mtimeMs)}
                    alt=""
                    decoding="async"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                    className="max-h-36 rounded shadow"
                  />
                  <span className="text-xs text-[var(--text-muted)]">
                    {formatBytes(art.fileSize)} · 按空格或点击下方的预览按钮
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Native macOS Action Bar */}
          <div className="grid grid-cols-4 gap-1.5">
            <button
              disabled={!art.existsOnDisk}
              onClick={() => void window.atlasApi.quickLookFile(art.id)}
              className="flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] py-1.5 text-[11px] font-medium hover:border-indigo-400/50 disabled:opacity-40"
            >
              <Eye className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" /> {window.atlasApi.platform === 'win32' ? '系统预览' : 'Quick Look'}
            </button>
            <button
              disabled={!art.existsOnDisk}
              onClick={() => void window.atlasApi.revealInFinder(art.id)}
              className="flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] py-1.5 text-[11px] font-medium hover:border-indigo-400/50 disabled:opacity-40"
            >
              <FolderOpen className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" /> {window.atlasApi.platform === 'win32' ? '所在文件夹' : 'Finder'}
            </button>
            <button
              disabled={!art.existsOnDisk}
              onClick={() => void window.atlasApi.openFileExternally(art.id)}
              className="flex items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] py-1.5 text-[11px] font-medium hover:border-indigo-400/50 disabled:opacity-40"
            >
              <ExternalLink className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> 打开
            </button>
            <button
              onClick={() => onOpenAddToCollection(art.id)}
              className="flex items-center justify-center gap-1 rounded-lg border border-indigo-400/60 bg-indigo-100 py-1.5 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-200/80 dark:border-indigo-400/40 dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500/25"
            >
              <FolderPlus className="h-3.5 w-3.5" /> 收入专题
            </button>
          </div>

          {/* Same-result multi-format switcher (fixed deterministic order: PNG / SVG / PDF / TIFF) */}
          {(() => {
            if (!art.groupId) return null;
            const groupSiblings = data.sameGroupFormats ?? data.siblings.filter((s) => s.groupId === art.groupId);
            if (groupSiblings.length === 0) return null;
            const orderedFormats = [art, ...groupSiblings].sort(compareGroupFormats);
            return (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-indigo-300/60 bg-indigo-50/70 px-3 py-2 text-[11px] dark:border-indigo-500/30 dark:bg-indigo-500/10">
                <span className="font-medium text-indigo-800 dark:text-indigo-200">同成果格式：</span>
                {orderedFormats.map((item) => {
                  const isCurrent = item.id === art.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={isCurrent}
                      onClick={() => {
                        if (!isCurrent) onSelectArtifact(item.id);
                      }}
                      title={item.fileName}
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                        isCurrent
                          ? 'cursor-default border-indigo-600 bg-indigo-600 text-white'
                          : 'cursor-pointer border-indigo-300 bg-white text-indigo-800 hover:bg-indigo-100 dark:border-indigo-400/40 dark:bg-slate-900 dark:text-indigo-200 dark:hover:bg-indigo-500/20'
                      }`}
                    >
                      {(item.ext || 'FILE').replace(/^\./, '')}
                    </button>
                  );
                })}
              </div>
            );
          })()}

          {/* Quick Historical Version Compare Banner (for visual artifacts with detected iterations) */}
          {isVisualComparable(art) && visualVersionCandidates.length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-300/70 bg-amber-50/80 px-3 py-2 text-[11px] dark:border-amber-400/35 dark:bg-amber-500/10">
              <div className="flex min-w-0 items-center gap-1.5 text-amber-900 dark:text-amber-200">
                <History className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span className="truncate font-medium">
                  检测到 {visualVersionCandidates.length} 个历史/修订版本（
                  {visualVersionCandidates
                    .slice(0, 2)
                    .map((v) => v.versionLabel)
                    .join('、')}
                  {visualVersionCandidates.length > 2 ? '…' : ''}）
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCompareInitialId(visualVersionCandidates[0]?.artifact.id ?? null);
                  setCompareOpen(true);
                }}
                className="flex shrink-0 items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
              >
                <GitCompare className="h-3 w-3" />
                双图对比
              </button>
            </div>
          )}

          {/* Status Flag, Role Override & User Note */}
          <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-3 dark:bg-[var(--bg-elevated)]/45">
            {/* Role Classification & Reason Codes + Manual Override */}
            <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">用途归类</span>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  {(['deliverable', 'support', 'reference', 'process'] as ArtifactRole[]).map((rk) => {
                    const active = art.role === rk;
                    return (
                      <button
                        key={rk}
                        onClick={() => void handleRoleOverride(rk)}
                        title={`手动改判为「${ROLE_META[rk].label}」`}
                        className={`rounded-md px-2 py-0.5 text-[10.5px] transition ${
                          active
                            ? `${ROLE_META[rk].badgeBg} ${ROLE_META[rk].badgeText} font-semibold`
                            : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {ROLE_META[rk].label}
                      </button>
                    );
                  })}
                  {art.userRoleOverride && (
                    <button
                      onClick={() => void handleRoleOverride('')}
                      title="清除手动改判，恢复自动判定"
                      className="rounded-md px-1.5 py-0.5 text-[10px] text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      恢复自动
                    </button>
                  )}
                </div>
              </div>
              {art.reasonCodes.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] text-[var(--text-muted)]">判定依据：</span>
                  {art.reasonCodes.map((rc) => (
                    <span
                      key={rc}
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        rc === 'manifest_hash_mismatch'
                          ? 'bg-amber-100 font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                          : 'bg-[var(--bg-panel)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {REASON_CODE_LABELS[rc] ?? rc}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">采纳状态</span>
              <div className="flex items-center gap-1">
                {(['final', 'candidate', 'deprecated', 'none'] as ArtifactStatus[]).map((st) => (
                  <button
                    key={st}
                    onClick={() => void handleStatusChange(st)}
                    className={`rounded-md px-2 py-0.5 text-[11px] transition ${
                      art.statusFlag === st
                        ? st === 'final'
                          ? 'bg-amber-400 font-semibold text-slate-950'
                          : st === 'candidate'
                            ? 'bg-sky-100 font-semibold text-sky-800 dark:bg-sky-500/30 dark:text-sky-300'
                            : st === 'deprecated'
                              ? 'bg-rose-100 font-semibold text-rose-800 dark:bg-rose-500/30 dark:text-rose-300'
                              : 'bg-slate-200 font-semibold text-slate-800 dark:bg-slate-600/40 dark:text-slate-200'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {st === 'final' ? '★ 终稿' : st === 'candidate' ? '候选' : st === 'deprecated' ? '废弃' : '清除'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span>记忆备注（可被全局搜索召回）</span>
                {noteDraft !== art.userNote && (
                  <button
                    onClick={() => void handleSaveNote()}
                    disabled={savingNote}
                    className="flex items-center gap-1 font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400 dark:hover:text-indigo-300"
                  >
                    <Save className="h-3 w-3" /> {savingNote ? '保存中…' : '保存备注'}
                  </button>
                )}
              </div>
              <textarea
                rows={2}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onBlur={() => {
                  if (noteDraft !== art.userNote) void handleSaveNote();
                }}
                placeholder="例如：论文 Figure 3 最终版，对应审稿人 R2 问题 1…"
                className="w-full resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-xs outline-none focus:border-indigo-400"
              />
            </div>

            {data.collections.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[10px] text-[var(--text-muted)]">已收入专题：</span>
                {data.collections.map((c) => (
                  <span
                    key={c.itemId}
                    className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-medium text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300"
                  >
                    {c.collectionName}
                    {c.nodeName ? ` / ${c.nodeName}` : ''}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Provenance Timeline (with noise-reduction toggle) */}
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <h4 className="flex items-center gap-1.5 text-xs font-semibold">
                <Clock className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                全链路对话溯源 ({displayedEvents.length}
                {compactEvents && hiddenNoiseCount > 0 && keyEvents.length > 0 ? `/${data.events.length}` : ''})
              </h4>
              {hiddenNoiseCount > 0 && keyEvents.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCompactEvents((v) => !v)}
                  title={
                    compactEvents
                      ? `当前精简模式已折叠 ${hiddenNoiseCount} 条“仅查看核验”记录，点击展开全部`
                      : '点击切换为精简模式，隐藏纯查看噪音记录'
                  }
                  className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium ${
                    compactEvents
                      ? 'border-indigo-300/70 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-400/35 dark:bg-indigo-500/15 dark:text-indigo-300'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Filter className="h-2.5 w-2.5" />
                  {compactEvents ? `已隐藏 ${hiddenNoiseCount} 条查看` : '精简噪音'}
                </button>
              )}
            </div>
            <div className="mb-2 text-[10px] text-[var(--text-muted)]">
              {art.mtimeMs > 0 ? `修改于 ${formatDateTime(art.mtimeMs)} · ` : ''}
              {formatBytes(art.fileSize)}
              {art.contentHash ? ` · SHA ${art.contentHash.slice(0, 8)}` : ''}
            </div>

            <div className="space-y-2.5">
              {displayedEvents.map((ev) => {
                const meta = AGENT_META[ev.agentType];
                return (
                  <div
                    key={ev.id}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/55 p-3 text-xs dark:bg-[var(--bg-elevated)]/35"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${meta.bg} ${meta.text}`}>
                          {meta.label}
                        </span>
                        <span className="font-medium text-[var(--text-primary)]">
                          {EVENT_TYPE_LABELS[ev.eventType] ?? ev.eventType}
                        </span>
                      </div>
                      <span className="text-[10px] text-[var(--text-muted)]">{formatDateTime(ev.occurredAtMs)}</span>
                    </div>

                    <div className="mt-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300/90">
                      对话：{ev.sessionTitle}
                      {ev.projectName ? ` · 项目 ${ev.projectName}` : ''}
                    </div>
                    {ev.canOpenChat && <div className="mt-1.5"><OriginalChatActions sessionId={ev.sessionId} /></div>}

                    {ev.promptSnippet && (
                      <div className="mt-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                        <span className="mr-1 font-semibold text-indigo-600 dark:text-indigo-400">Prompt:</span>
                        {ev.promptSnippet}
                      </div>
                    )}

                    {ev.commandSnippet && (
                      <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1.5 font-mono text-[10px] text-emerald-800 dark:border-transparent dark:bg-slate-950/60 dark:text-emerald-300/90">
                        <Terminal className="mt-0.5 h-3 w-3 shrink-0" />
                        <span className="break-all">{ev.commandSnippet}</span>
                      </div>
                    )}

                    {ev.agentSummary && ev.agentSummary !== ev.promptSnippet && (
                      <div className="mt-1.5 line-clamp-3 text-[11px] text-[var(--text-muted)]">
                        {ev.agentSummary}
                      </div>
                    )}

                    <div className="mt-2 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                      <span>提取来源：{TIER_LABELS[ev.extractionTier] ?? ev.extractionTier}</span>
                      <span>置信度 {Math.round(ev.confidence * 100)}%</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Lineage (Upstream scripts / Downstream figures) */}
          {(data.upstream.length > 0 || data.downstream.length > 0) && (
            <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <GitBranch className="h-3.5 w-3.5 text-emerald-400" /> 文件血缘关系
              </div>
              {data.upstream.length > 0 && (
                <div>
                  <div className="mb-1 text-[10px] text-[var(--text-muted)]">上游生成脚本 / 来源：</div>
                  <div className="flex flex-wrap gap-1.5">
                    {data.upstream.map((u) => (
                      <button
                        key={u.id}
                        onClick={() => onSelectArtifact(u.id)}
                        className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] hover:border-indigo-400"
                      >
                        <ArrowUpRight className="h-3 w-3 text-emerald-400" /> {u.fileName}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {data.downstream.length > 0 && (
                <div>
                  <div className="mb-1 text-[10px] text-[var(--text-muted)]">下游生成图表 / 产物：</div>
                  <div className="flex flex-wrap gap-1.5">
                    {data.downstream.map((d) => (
                      <button
                        key={d.id}
                        onClick={() => onSelectArtifact(d.id)}
                        className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] hover:border-indigo-400"
                      >
                        <ArrowDownRight className="h-3 w-3 text-indigo-400" /> {d.fileName}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Split Related Files (Same Session / Same Dir / Historical Versions) with role grouping & mini thumbnails */}
          {(data.sameSessionFiles.length > 0 ||
            data.sameDirFiles.length > 0 ||
            data.versionCandidates.length > 0) && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 p-3">
              {/* Tab Header */}
              <div className="mb-2.5 flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setRelatedTab('session')}
                  className={`flex-1 rounded-md px-2 py-1 font-medium ${
                    relatedTab === 'session'
                      ? 'bg-indigo-600 text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  同对话 ({data.sameSessionFiles.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRelatedTab('dir')}
                  className={`flex-1 rounded-md px-2 py-1 font-medium ${
                    relatedTab === 'dir'
                      ? 'bg-indigo-600 text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  同目录 ({data.sameDirFiles.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRelatedTab('versions')}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 font-medium ${
                    relatedTab === 'versions'
                      ? 'bg-amber-500 font-semibold text-slate-950'
                      : data.versionCandidates.length > 0
                        ? 'text-amber-700 hover:text-amber-900 dark:text-amber-300'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>历史版本</span>
                  <span>({data.versionCandidates.length})</span>
                </button>
              </div>

              {/* Tab 1 & 2: Grouped Session / Same-Dir Files with mini thumbnails */}
              {(relatedTab === 'session' || relatedTab === 'dir') && (() => {
                const groups = relatedTab === 'session' ? groupedSessionFiles : groupedDirFiles;
                if (groups.length === 0) {
                  return (
                    <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                      {relatedTab === 'session'
                        ? '本次对话暂无其他配套产出文件'
                        : '同文件夹下暂无来自其他对话的文件'}
                    </div>
                  );
                }
                return (
                  <div className="space-y-3">
                    {groups.map((grp) => {
                      const meta = RELATED_GROUP_META.find((m) => m.key === grp.key)!;
                      const GroupIcon = meta.icon;
                      return (
                        <div key={grp.key}>
                          <div className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                            <GroupIcon className={`h-3 w-3 ${meta.iconClass}`} />
                            <span>
                              {meta.label} ({grp.items.length})
                            </span>
                          </div>
                          <div className="space-y-1">
                            {grp.items.slice(0, 12).map((s) => (
                              <div
                                key={s.id}
                                onClick={() => onSelectArtifact(s.id)}
                                className="group flex cursor-pointer items-center gap-2 rounded-lg border border-transparent px-1.5 py-1 hover:border-[var(--border-subtle)] hover:bg-[var(--bg-panel)]"
                              >
                                <RelatedThumb item={s} />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1">
                                    <span className="truncate text-xs font-medium text-[var(--text-primary)]" title={s.fileName}>
                                      {s.fileName}
                                    </span>
                                    {s.statusFlag === 'final' && (
                                      <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                                    <span>{formatBytes(s.fileSize)}</span>
                                    <span>·</span>
                                    <span>{formatDateTime(s.mtimeMs || s.lastSeenMs).slice(5)}</span>
                                  </div>
                                </div>
                                {s.existsOnDisk && (
                                  <button
                                    type="button"
                                    title={window.atlasApi.platform === 'win32' ? '系统预览' : 'Quick Look 预览'}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void window.atlasApi.quickLookFile(s.id);
                                    }}
                                    className="shrink-0 rounded p-1 text-[var(--text-muted)] opacity-0 hover:bg-[var(--bg-elevated)] hover:text-indigo-600 group-hover:opacity-100 dark:hover:text-indigo-400"
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Tab 3: Historical / Iterative Versions with one-click visual comparison */}
              {relatedTab === 'versions' && (
                data.versionCandidates.length === 0 ? (
                  <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">
                    未在同目录或同项目中检测到该文件的历史修改版本
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {data.versionCandidates.map((vc) => {
                      const s = vc.artifact;
                      const canCompare = isVisualComparable(art) && isVisualComparable(s);
                      const folder = !vc.sameDir ? getParentFolderLabel(s.canonicalPath) : '';
                      return (
                        <div
                          key={s.id}
                          onClick={() => onSelectArtifact(s.id)}
                          className="group flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-panel)]/70 p-1.5 hover:border-amber-400/70 hover:bg-[var(--bg-panel)]"
                        >
                          <RelatedThumb item={s} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
                                {vc.versionLabel}
                              </span>
                              {s.statusFlag === 'final' && (
                                <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />
                              )}
                              <span className="truncate text-[10px] text-[var(--text-muted)]">{vc.matchReason}</span>
                            </div>
                            <div className="mt-0.5 truncate text-xs font-medium text-[var(--text-primary)]" title={s.fileName}>
                              {s.fileName}
                            </div>
                            <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                              <span>{formatDateTime(s.mtimeMs || s.lastSeenMs).slice(5)}</span>
                              <span>·</span>
                              <span>{formatBytes(s.fileSize)}</span>
                              {folder && (
                                <>
                                  <span>·</span>
                                  <span className="truncate font-mono" title={s.canonicalPath}>
                                    {folder}/
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {canCompare && (
                              <button
                                type="button"
                                title="与当前文件双图并排 / 卷帘对比"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCompareInitialId(s.id);
                                  setCompareOpen(true);
                                }}
                                className="flex items-center gap-1 rounded-lg border border-amber-400/70 bg-amber-100/90 px-2 py-1 text-[10.5px] font-semibold text-amber-950 hover:bg-amber-200 dark:border-amber-400/45 dark:bg-amber-500/20 dark:text-amber-200 dark:hover:bg-amber-500/35"
                              >
                                <GitCompare className="h-3 w-3" />
                                对比
                              </button>
                            )}
                            {!canCompare && s.existsOnDisk && (
                              <button
                                type="button"
                                title={window.atlasApi.platform === 'win32' ? '系统预览' : 'Quick Look 预览'}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void window.atlasApi.quickLookFile(s.id);
                                }}
                                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-indigo-600 dark:hover:text-indigo-400"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              )}
            </div>
          )}
        </div>
      )}

      {art && data && visualVersionCandidates.length > 0 && (
        <VersionCompareModal
          open={compareOpen}
          currentArtifact={art}
          currentVersionLabel={data.currentVersionLabel}
          candidates={visualVersionCandidates}
          initialCompareId={compareInitialId}
          onClose={() => setCompareOpen(false)}
          onJumpToArtifact={(id) => onSelectArtifact(id)}
          onArtifactUpdated={() => {
            refreshCurrentProvenance();
            onArtifactUpdated();
          }}
        />
      )}
    </aside>
  );
}
