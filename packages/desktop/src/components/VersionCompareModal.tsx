import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Columns2,
  Eye,
  FolderOpen,
  GitCompare,
  SlidersHorizontal,
  Star,
  X,
  ZoomIn,
} from 'lucide-react';
import type { ArtifactRecord, ArtifactVersionCandidateDTO } from '@agent-atlas/core';
import {
  contentUrl,
  formatBytes,
  formatDateTime,
  pdfPreviewUrl,
  thumbUrl,
} from '../utils/format';

interface VersionCompareModalProps {
  open: boolean;
  currentArtifact: ArtifactRecord;
  currentVersionLabel: string;
  candidates: ArtifactVersionCandidateDTO[];
  initialCompareId?: string | null;
  onClose: () => void;
  onJumpToArtifact: (artifactId: string) => void;
  onArtifactUpdated: () => void;
}

interface CompareEntry {
  artifact: ArtifactRecord;
  versionLabel: string;
  matchReason: string;
  isCurrent: boolean;
}

type CompareMode = 'side-by-side' | 'slider';
type ZoomLevel = 'fit' | 1 | 1.5 | 2;

function getVisualPreviewSrc(art: ArtifactRecord): string {
  if (art.ext.toLowerCase() === '.pdf') {
    return pdfPreviewUrl(art.id, art.mtimeMs);
  }
  return contentUrl(art.id);
}

function getParentFolderName(canonicalPath: string): string {
  const parts = canonicalPath.split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : '';
}

export function VersionCompareModal({
  open,
  currentArtifact,
  currentVersionLabel,
  candidates,
  initialCompareId,
  onClose,
  onJumpToArtifact,
  onArtifactUpdated,
}: VersionCompareModalProps) {
  const [mode, setMode] = useState<CompareMode>('side-by-side');
  const [zoom, setZoom] = useState<ZoomLevel>('fit');
  const [splitPct, setSplitPct] = useState<number>(50);
  const [draggingSlider, setDraggingSlider] = useState(false);
  const [statusMap, setStatusMap] = useState<Record<string, ArtifactRecord['statusFlag']>>({});

  const entries = useMemo<CompareEntry[]>(() => {
    const visualCandidates = candidates.filter(
      (c) => c.artifact.existsOnDisk && (c.artifact.category === 'image' || c.artifact.ext.toLowerCase() === '.pdf')
    );
    const list: CompareEntry[] = [
      {
        artifact: currentArtifact,
        versionLabel: currentVersionLabel || '当前版本',
        matchReason: '当前查看',
        isCurrent: true,
      },
      ...visualCandidates.map((c) => ({
        artifact: c.artifact,
        versionLabel: c.versionLabel,
        matchReason: c.matchReason,
        isCurrent: false,
      })),
    ];
    // Sort chronologically (oldest -> newest) so the bottom timeline reads naturally left-to-right
    return list.sort((a, b) => {
      const ta = a.artifact.mtimeMs || a.artifact.lastSeenMs;
      const tb = b.artifact.mtimeMs || b.artifact.lastSeenMs;
      return ta - tb;
    });
  }, [currentArtifact, currentVersionLabel, candidates]);

  const [leftId, setLeftId] = useState<string>('');
  const [rightId, setRightId] = useState<string>(currentArtifact.id);

  // Initialize left (comparison baseline) and right (current) whenever modal opens
  useEffect(() => {
    if (!open) return;
    setStatusMap({});
    setZoom('fit');
    setSplitPct(50);

    const visualCandidates = candidates.filter(
      (c) => c.artifact.existsOnDisk && (c.artifact.category === 'image' || c.artifact.ext.toLowerCase() === '.pdf')
    );
    const preferredLeft =
      (initialCompareId && visualCandidates.find((c) => c.artifact.id === initialCompareId)?.artifact.id) ||
      visualCandidates[0]?.artifact.id ||
      '';
    setLeftId(preferredLeft);
    setRightId(currentArtifact.id);
  }, [open, currentArtifact.id, initialCompareId, candidates]);

  // Keyboard shortcuts: Esc to close, Left/Right arrows nudge slider in slider mode
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (mode === 'slider' && e.key === 'ArrowLeft') {
        e.preventDefault();
        setSplitPct((p) => Math.max(0, p - 2));
      } else if (mode === 'slider' && e.key === 'ArrowRight') {
        e.preventDefault();
        setSplitPct((p) => Math.min(100, p + 2));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, mode, onClose]);

  const leftScrollRef = useRef<HTMLDivElement>(null);
  const rightScrollRef = useRef<HTMLDivElement>(null);
  const syncingScrollRef = useRef(false);
  const sliderBoxRef = useRef<HTMLDivElement>(null);

  const syncScroll = (source: 'left' | 'right') => {
    if (syncingScrollRef.current) return;
    const src = source === 'left' ? leftScrollRef.current : rightScrollRef.current;
    const dst = source === 'left' ? rightScrollRef.current : leftScrollRef.current;
    if (!src || !dst) return;
    syncingScrollRef.current = true;
    const maxSrcX = Math.max(1, src.scrollWidth - src.clientWidth);
    const maxSrcY = Math.max(1, src.scrollHeight - src.clientHeight);
    const ratioX = src.scrollLeft / maxSrcX;
    const ratioY = src.scrollTop / maxSrcY;
    dst.scrollLeft = ratioX * Math.max(0, dst.scrollWidth - dst.clientWidth);
    dst.scrollTop = ratioY * Math.max(0, dst.scrollHeight - dst.clientHeight);
    requestAnimationFrame(() => {
      syncingScrollRef.current = false;
    });
  };

  useEffect(() => {
    if (!draggingSlider) return;
    const updateFromClientX = (clientX: number) => {
      const box = sliderBoxRef.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      setSplitPct(Math.max(0, Math.min(100, pct)));
    };
    const onMove = (e: MouseEvent) => updateFromClientX(e.clientX);
    const onUp = () => setDraggingSlider(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSlider]);

  if (!open) return null;

  const leftEntry = entries.find((e) => e.artifact.id === leftId) ?? entries[0];
  const rightEntry = entries.find((e) => e.artifact.id === rightId) ?? entries[entries.length - 1];

  const getStatus = (art: ArtifactRecord) => statusMap[art.id] ?? art.statusFlag;

  const handleToggleFinal = async (art: ArtifactRecord) => {
    const cur = getStatus(art);
    const next = cur === 'final' ? 'none' : 'final';
    setStatusMap((prev) => ({ ...prev, [art.id]: next }));
    await window.atlasApi.updateArtifactMeta(art.id, { statusFlag: next });
    onArtifactUpdated();
  };

  const handleSwap = () => {
    setLeftId(rightEntry.artifact.id);
    setRightId(leftEntry.artifact.id);
  };

  const renderMetaBar = (entry: CompareEntry, sideLabel: string) => {
    const art = entry.artifact;
    const isFinal = getStatus(art) === 'final';
    const folder = getParentFolderName(art.canonicalPath);
    return (
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/55 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                entry.isCurrent
                  ? 'bg-indigo-600 text-white'
                  : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
              }`}
            >
              {sideLabel}
            </span>
            <span className="shrink-0 rounded bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
              {entry.versionLabel}
            </span>
            <span className="truncate text-xs font-semibold" title={art.fileName}>
              {art.fileName}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-[var(--text-muted)]">
            <span>{formatDateTime(art.mtimeMs || art.lastSeenMs)}</span>
            <span>·</span>
            <span>{formatBytes(art.fileSize)}</span>
            {folder && (
              <>
                <span>·</span>
                <span className="truncate font-mono" title={art.canonicalPath}>
                  {folder}/
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void handleToggleFinal(art)}
            title={isFinal ? '取消终稿标记' : '标记此版本为 ★ 终稿'}
            className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium ${
              isFinal
                ? 'border-amber-400 bg-amber-400 font-semibold text-slate-950'
                : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-amber-400'
            }`}
          >
            <Star className={`h-3 w-3 ${isFinal ? 'fill-current' : ''}`} />
            <span>{isFinal ? '终稿' : '标终稿'}</span>
          </button>
          <button
            type="button"
            onClick={() => void window.atlasApi.quickLookFile(art.id)}
            title={window.atlasApi.platform === 'win32' ? '系统预览' : 'Quick Look 预览'}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[var(--text-secondary)] hover:border-indigo-400 hover:text-[var(--text-primary)]"
          >
            <Eye className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void window.atlasApi.revealInFinder(art.id)}
            title={window.atlasApi.platform === 'win32' ? '在文件资源管理器中定位' : '在 Finder 中定位'}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[var(--text-secondary)] hover:border-indigo-400 hover:text-[var(--text-primary)]"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
      onClick={onClose}
    >
      <div
        className="flex h-[88vh] w-[94vw] max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <GitCompare className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-sm font-semibold">历史版本对比</h2>
            <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
              共 {entries.length} 个可比版本
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Switch */}
            <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMode('side-by-side')}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                  mode === 'side-by-side'
                    ? 'bg-indigo-600 text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Columns2 className="h-3.5 w-3.5" />
                左右并排
              </button>
              <button
                type="button"
                onClick={() => setMode('slider')}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                  mode === 'slider'
                    ? 'bg-indigo-600 text-white'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                卷帘叠加
              </button>
            </div>

            {/* Zoom controls (side-by-side mode) */}
            {mode === 'side-by-side' && (
              <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                <ZoomIn className="mx-1.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                {(['fit', 1, 1.5, 2] as ZoomLevel[]).map((z) => (
                  <button
                    key={String(z)}
                    type="button"
                    onClick={() => setZoom(z)}
                    className={`rounded-md px-2 py-1 font-medium ${
                      zoom === z
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {z === 'fit' ? '适配' : `${Math.round(z * 100)}%`}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={handleSwap}
              title="互换左右对比版本"
              className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium hover:border-indigo-400"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
              互换左右
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              title="关闭 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Main Comparison Stage */}
        {mode === 'side-by-side' ? (
          <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-[var(--border-subtle)]">
            {/* Left Pane */}
            <div className="flex min-h-0 flex-col">
              {renderMetaBar(leftEntry, '左图')}
              <div
                ref={leftScrollRef}
                onScroll={() => syncScroll('left')}
                className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(rgba(148,163,184,0.08)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-4"
              >
                <img
                  key={leftEntry.artifact.id}
                  src={getVisualPreviewSrc(leftEntry.artifact)}
                  alt={leftEntry.artifact.fileName}
                  draggable={false}
                  style={
                    zoom === 'fit'
                      ? undefined
                      : { width: `${zoom * 100}%`, maxWidth: 'none', maxHeight: 'none' }
                  }
                  className={
                    zoom === 'fit'
                      ? 'max-h-full max-w-full rounded bg-white object-contain shadow-md'
                      : 'rounded bg-white shadow-md'
                  }
                />
              </div>
            </div>

            {/* Right Pane */}
            <div className="flex min-h-0 flex-col">
              {renderMetaBar(rightEntry, '右图')}
              <div
                ref={rightScrollRef}
                onScroll={() => syncScroll('right')}
                className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(rgba(148,163,184,0.08)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-4"
              >
                <img
                  key={rightEntry.artifact.id}
                  src={getVisualPreviewSrc(rightEntry.artifact)}
                  alt={rightEntry.artifact.fileName}
                  draggable={false}
                  style={
                    zoom === 'fit'
                      ? undefined
                      : { width: `${zoom * 100}%`, maxWidth: 'none', maxHeight: 'none' }
                  }
                  className={
                    zoom === 'fit'
                      ? 'max-h-full max-w-full rounded bg-white object-contain shadow-md'
                      : 'rounded bg-white shadow-md'
                  }
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="grid grid-cols-2 divide-x divide-[var(--border-subtle)]">
              {renderMetaBar(leftEntry, '卷帘左侧')}
              {renderMetaBar(rightEntry, '卷帘右侧')}
            </div>

            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[repeating-conic-gradient(rgba(148,163,184,0.08)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-4">
              <div
                ref={sliderBoxRef}
                onMouseDown={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (rect.width > 0) {
                    setSplitPct(Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)));
                  }
                  setDraggingSlider(true);
                }}
                className="relative flex h-full w-full max-w-5xl cursor-ew-resize select-none items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-white/95 shadow-lg dark:bg-slate-900/90"
              >
                {/* Right (bottom layer) */}
                <img
                  key={`r_${rightEntry.artifact.id}`}
                  src={getVisualPreviewSrc(rightEntry.artifact)}
                  alt={rightEntry.artifact.fileName}
                  draggable={false}
                  className="pointer-events-none max-h-full max-w-full object-contain"
                />

                {/* Left (clipped overlay layer) */}
                <div
                  style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                  className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/95 dark:bg-slate-900/90"
                >
                  <img
                    key={`l_${leftEntry.artifact.id}`}
                    src={getVisualPreviewSrc(leftEntry.artifact)}
                    alt={leftEntry.artifact.fileName}
                    draggable={false}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>

                {/* Vertical divider & handle */}
                <div
                  style={{ left: `${splitPct}%` }}
                  className="pointer-events-none absolute bottom-0 top-0 -ml-[1px] w-[2px] bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,0.9)]"
                >
                  <div className="absolute left-1/2 top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-indigo-600 text-white shadow-lg">
                    <ArrowLeftRight className="h-4 w-4" />
                  </div>
                </div>

                {/* Floating side badges */}
                <div className="pointer-events-none absolute left-3 top-3 rounded-md bg-slate-900/80 px-2 py-1 text-[11px] font-medium text-white">
                  左：{leftEntry.versionLabel}
                </div>
                <div className="pointer-events-none absolute right-3 top-3 rounded-md bg-indigo-600/90 px-2 py-1 text-[11px] font-medium text-white">
                  右：{rightEntry.versionLabel}
                </div>
                <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-slate-900/75 px-3 py-1 text-[10.5px] text-slate-100">
                  左右拖动滑块或按 ← / → 键像素级对比细节
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Bottom Version Timeline Selector */}
        <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-4 py-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>版本时间线（单击切换左图对比，右键或点「看溯源」切换主查看项）</span>
            <button
              type="button"
              onClick={() => {
                onJumpToArtifact(leftEntry.artifact.id);
                onClose();
              }}
              className="text-indigo-600 hover:underline dark:text-indigo-400"
            >
              在右侧抽屉查看左图完整溯源 →
            </button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-0.5">
            {entries.map((entry) => {
              const art = entry.artifact;
              const isLeft = art.id === leftEntry.artifact.id;
              const isRight = art.id === rightEntry.artifact.id;
              const isFinal = getStatus(art) === 'final';
              return (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => {
                    if (isRight) return;
                    setLeftId(art.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (art.id !== leftEntry.artifact.id) setRightId(art.id);
                  }}
                  title={`${art.fileName}\n${art.canonicalPath}\n左键设为左图，右键设为右图`}
                  className={`flex shrink-0 items-center gap-2 rounded-xl border px-2 py-1.5 text-left ${
                    isLeft
                      ? 'border-amber-500 bg-amber-100/80 dark:border-amber-400 dark:bg-amber-500/20'
                      : isRight
                        ? 'border-indigo-500 bg-indigo-100/80 dark:border-indigo-400 dark:bg-indigo-500/20'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:border-indigo-400/60'
                  }`}
                >
                  <img
                    src={thumbUrl(art.id, art.mtimeMs)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="h-9 w-12 shrink-0 rounded bg-slate-200 object-cover dark:bg-slate-800"
                  />
                  <div className="max-w-[165px] min-w-0">
                    <div className="flex items-center gap-1">
                      {isLeft && (
                        <span className="rounded bg-amber-500 px-1 text-[9px] font-bold text-slate-950">左</span>
                      )}
                      {isRight && (
                        <span className="rounded bg-indigo-600 px-1 text-[9px] font-bold text-white">右</span>
                      )}
                      <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                        {entry.versionLabel}
                      </span>
                      {isFinal && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />}
                    </div>
                    <div className="truncate text-[10px] text-[var(--text-muted)]" title={art.fileName}>
                      {art.fileName}
                    </div>
                    <div className="text-[9.5px] text-[var(--text-muted)]">
                      {formatDateTime(art.mtimeMs || art.lastSeenMs).slice(5)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
