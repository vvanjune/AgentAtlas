import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowUpAZ,
  ArrowUpNarrowWide,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  CornerLeftUp,
  Database,
  Eye,
  FileText,
  Folder,
  FolderKanban,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  Star,
} from 'lucide-react';
import type {
  ArtifactWithContext,
  BranchArtifactGroupDTO,
  BranchKind,
  TreeFilterOptions,
  TreeNodeDTO,
} from '@agent-atlas/core';
import {
  AGENT_META,
  CATEGORY_LABELS,
  ROLE_META,
  canShowThumb,
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  getArtifactDisplayTimeMs,
  thumbUrl,
} from '../utils/format';
import { ResizeHandle } from './ResizeHandle';
import { OriginalChatActions } from './OriginalChatActions';

interface OutlineGalleryViewProps {
  tree: TreeNodeDTO | null;
  treeFilterOptions?: TreeFilterOptions;
  dataVersion?: number;
  selectedArtifactId: string | null;
  selectedArtifactSessionIds?: string[];
  autoRevealOutlineSession?: boolean;
  mergeMultiFormat?: boolean;
  onMergeMultiFormatChange?: (next: boolean) => void;
  outlineWidth?: number;
  onOutlineWidthChange?: (width: number) => void;
  canExitFocus?: boolean;
  onExitFocus?: () => void;
  onLoadOverflow?: (parentNodeId: string, overflowNode: TreeNodeDTO) => Promise<void> | void;
  onClickArtifact: (artifact: ArtifactWithContext, evt: React.MouseEvent) => void;
  onContextMenuArtifact: (artifact: ArtifactWithContext, evt: React.MouseEvent) => void;
  onHoverArtifact: (artifactId: string | null) => void;
  onToggleStar: (artifact: ArtifactWithContext) => void;
  onAddToCollection: (artifactId: string) => void;
  onQuickLook: (artifactId: string) => void;
}

function collectArtifactsUnder(node: TreeNodeDTO): ArtifactWithContext[] {
  const seen = new Set<string>();
  const out: ArtifactWithContext[] = [];
  const walk = (n: TreeNodeDTO) => {
    if (n.nodeType === 'artifact' && n.artifact && !seen.has(n.artifact.id)) {
      seen.add(n.artifact.id);
      out.push(n.artifact);
    }
    for (const ch of n.children) walk(ch);
  };
  walk(node);
  return out;
}

function CategoryIcon({ cat }: { cat: ArtifactWithContext['category'] }) {
  switch (cat) {
    case 'image':
      return <ImageIcon className="h-7 w-7 text-indigo-600 dark:text-indigo-400" />;
    case 'document':
      return <FileText className="h-7 w-7 text-sky-600 dark:text-sky-400" />;
    case 'data':
      return <Database className="h-7 w-7 text-emerald-600 dark:text-emerald-400" />;
    case 'citation':
      return <BookOpen className="h-7 w-7 text-amber-600 dark:text-amber-400" />;
    case 'code':
      return <Code2 className="h-7 w-7 text-violet-600 dark:text-violet-400" />;
    default:
      return <FileText className="h-7 w-7 text-slate-500 dark:text-slate-400" />;
  }
}

interface GalleryEntry {
  key: string;
  primary: ArtifactWithContext;
  variants: ArtifactWithContext[];
}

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

function formatExtLabel(ext: string): string {
  return (ext || '').replace(/^\./, '').toUpperCase() || 'FILE';
}

function getFormatRank(a: ArtifactWithContext): number {
  return FORMAT_PRIORITY[a.ext.toLowerCase()] ?? 50;
}

function groupGalleryArtifacts(list: ArtifactWithContext[], mergeMultiFormat: boolean): GalleryEntry[] {
  if (!mergeMultiFormat) {
    return list.map((a) => ({ key: a.id, primary: a, variants: [a] }));
  }

  const buckets = new Map<string, ArtifactWithContext[]>();
  const order: string[] = [];

  for (const art of list) {
    const k = art.groupId ? `grp:${art.groupId}` : `one:${art.id}`;
    const existing = buckets.get(k);
    if (existing) {
      existing.push(art);
    } else {
      buckets.set(k, [art]);
      order.push(k);
    }
  }

  return order.map((k) => {
    const members = buckets.get(k)!;
    if (members.length === 1) {
      return { key: members[0].id, primary: members[0], variants: members };
    }
    const sortedMembers = [...members].sort((a, b) => {
      const existDiff = (b.existsOnDisk ? 1 : 0) - (a.existsOnDisk ? 1 : 0);
      if (existDiff !== 0) return existDiff;
      const rankDiff = getFormatRank(a) - getFormatRank(b);
      if (rankDiff !== 0) return rankDiff;
      return (b.statusFlag === 'final' ? 1 : 0) - (a.statusFlag === 'final' ? 1 : 0);
    });
    return {
      key: k,
      primary: sortedMembers[0],
      variants: sortedMembers,
    };
  });
}

function stripExtForGroupTitle(primary: ArtifactWithContext, isMulti: boolean): string {
  if (!isMulti || !primary.ext) return primary.fileName;
  const idx = primary.fileName.toLowerCase().lastIndexOf(primary.ext.toLowerCase());
  return idx > 0 ? primary.fileName.slice(0, idx) : primary.fileName;
}

const ArtifactGalleryCard = React.memo(function ArtifactGalleryCard({
  entry,
  selectedVariantId,
  onSelectArtifact,
  onContextMenuArtifact,
  onHover,
  onToggleStar,
  onAddToCollection,
  onQuickLook,
}: {
  entry: GalleryEntry;
  selectedVariantId: string | null;
  onSelectArtifact: (art: ArtifactWithContext, evt: React.MouseEvent) => void;
  onContextMenuArtifact: (art: ArtifactWithContext, evt: React.MouseEvent) => void;
  onHover: (artifactId: string | null) => void;
  onToggleStar: (art: ArtifactWithContext) => void;
  onAddToCollection: (artifactId: string) => void;
  onQuickLook: (artifactId: string) => void;
}) {
  const { primary: artifact, variants } = entry;
  const isMulti = variants.length > 1;
  const selected = selectedVariantId !== null;
  const activeVariant = (selectedVariantId ? variants.find((v) => v.id === selectedVariantId) : null) ?? artifact;
  const [imgErr, setImgErr] = useState(false);
  const showThumb = artifact.existsOnDisk && canShowThumb(artifact.category, artifact.ext) && !imgErr;
  const displayTitle = stripExtForGroupTitle(artifact, isMulti);
  const displaySummary =
    artifact.userNote ||
    artifact.purpose ||
    variants.find((v) => v.purpose)?.purpose ||
    artifact.latestPrompt ||
    artifact.latestSessionTitle ||
    artifact.canonicalPath;
  const anyFinal = variants.some((v) => v.statusFlag === 'final');

  return (
    <div
      data-artifact-id={artifact.id}
      data-group-ids={variants.map((v) => v.id).join(' ')}
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 268px' }}
      onMouseEnter={() => onHover(activeVariant.id)}
      onMouseLeave={() => onHover(null)}
      onClick={(e) => onSelectArtifact(activeVariant, e)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenuArtifact(activeVariant, e);
      }}
      className={`group flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-[var(--bg-panel)] ${
        selected
          ? 'border-indigo-400 ring-2 ring-indigo-400/75 shadow-lg shadow-indigo-500/20'
          : 'border-[var(--border-subtle)] hover:border-indigo-400/50'
      }`}
    >
      <div className="relative flex h-36 items-center justify-center overflow-hidden bg-[var(--bg-elevated)]/80">
        {showThumb ? (
          <img
            src={thumbUrl(artifact.id, artifact.mtimeMs)}
            alt={artifact.fileName}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setImgErr(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex flex-col items-center gap-1.5">
            <CategoryIcon cat={artifact.category} />
            <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              {artifact.ext || CATEGORY_LABELS[artifact.category]}
            </span>
          </div>
        )}

        {/* Top badges (solid translucent bg — avoids hundreds of GPU backdrop-blur layers during scroll) */}
        <div className="absolute left-2 top-2 flex items-center gap-1">
          {artifact.agents.map((ag) => (
            <span
              key={ag}
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold shadow-sm ${AGENT_META[ag].bg} ${AGENT_META[ag].text}`}
            >
              {AGENT_META[ag].short}
            </span>
          ))}
          {artifact.role !== 'deliverable' && (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold shadow-sm ${ROLE_META[artifact.role].badgeBg} ${ROLE_META[artifact.role].badgeText}`}
            >
              {ROLE_META[artifact.role].short}
            </span>
          )}
        </div>

        {/* Hover quick actions */}
        <div className="absolute right-2 top-2 flex items-center gap-1 opacity-90 transition-opacity group-hover:opacity-100">
          {activeVariant.existsOnDisk && (
            <button
              title={window.atlasApi.platform === 'win32' ? '系统预览 (空格)' : 'Quick Look 预览 (空格)'}
              onClick={(e) => {
                e.stopPropagation();
                onQuickLook(activeVariant.id);
              }}
              className="rounded-lg bg-slate-900/85 p-1.5 text-slate-100 hover:bg-indigo-600"
            >
              <Eye className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            title="加入文章专题"
            onClick={(e) => {
              e.stopPropagation();
              onAddToCollection(activeVariant.id);
            }}
            className="rounded-lg bg-slate-900/85 p-1.5 text-slate-100 hover:bg-indigo-600"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <button
            title={anyFinal ? '取消终稿标记' : '标记为终稿 ★'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleStar(activeVariant);
            }}
            className={`rounded-lg p-1.5 ${
              anyFinal
                ? 'bg-amber-400 text-slate-950'
                : 'bg-slate-900/85 text-slate-100 hover:bg-amber-400 hover:text-slate-950'
            }`}
          >
            <Star className={`h-3.5 w-3.5 ${anyFinal ? 'fill-current' : ''}`} />
          </button>
        </div>

        {!artifact.existsOnDisk && (
          <span className="absolute bottom-2 left-2 flex items-center gap-1 rounded-md bg-rose-500/90 px-1.5 py-0.5 text-[10px] font-medium text-white">
            <AlertTriangle className="h-3 w-3" /> 已移动/缺失
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col justify-between p-3">
        <div>
          <div className="truncate text-[13px] font-semibold" title={artifact.fileName}>
            {displayTitle}
          </div>

          {/* Multi-format entry pills (PNG / SVG / PDF / TIFF) */}
          {isMulti && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {variants.map((v) => {
                const isVarSel = v.id === selectedVariantId;
                return (
                  <button
                    key={v.id}
                    onMouseEnter={() => onHover(v.id)}
                    onMouseLeave={() => onHover(activeVariant.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectArtifact(v, e);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onContextMenuArtifact(v, e);
                    }}
                    title={`${v.fileName}（左键查看溯源，右键弹出菜单，悬停按空格预览）`}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase transition-colors ${
                      isVarSel
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300'
                    }`}
                  >
                    {formatExtLabel(v.ext)}
                  </button>
                );
              })}
            </div>
          )}

          <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {displaySummary}
          </div>
        </div>
        <div className="mt-2.5 flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-[10px] text-[var(--text-muted)]">
          <span title={artifact.mtimeMs > 0 ? `文件修改时间：${formatDateTime(artifact.mtimeMs)}` : `最近对话时间：${formatDateTime(artifact.latestOccurredAtMs)}`}>
            {formatRelativeTime(getArtifactDisplayTimeMs(artifact))}
          </span>
          <span>
            {isMulti ? `${variants.length} 种格式 · ` : ''}
            {formatBytes(activeVariant.fileSize)}
          </span>
        </div>
      </div>
    </div>
  );
});

type ArtifactSortBy = 'time' | 'name' | 'size';
type BranchSortBy = 'recent' | 'name' | 'count';

const zhCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function getNodeTimestamp(n: TreeNodeDTO): number {
  if (n.session) return n.session.updatedAtMs;
  if (n.project) return n.project.updatedAtMs;
  if (n.artifact) return getArtifactDisplayTimeMs(n.artifact);
  return 0;
}

export function OutlineGalleryView({
  tree,
  treeFilterOptions,
  dataVersion = 0,
  selectedArtifactId,
  selectedArtifactSessionIds,
  autoRevealOutlineSession = true,
  mergeMultiFormat: controlledMerge,
  onMergeMultiFormatChange,
  outlineWidth: controlledOutlineWidth,
  onOutlineWidthChange,
  canExitFocus = false,
  onExitFocus,
  onLoadOverflow,
  onClickArtifact,
  onContextMenuArtifact,
  onHoverArtifact,
  onToggleStar,
  onAddToCollection,
  onQuickLook,
}: OutlineGalleryViewProps) {
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);
  const prevTreeRootIdRef = useRef<string | null>(null);

  // Only reset selected outline sub-branch when switching to a genuinely different root (e.g. clicking another project in sidebar),
  // never when the same tree simply refreshes in-place after a background sync or filter update.
  useEffect(() => {
    const nextRootId = tree?.id ?? null;
    if (prevTreeRootIdRef.current !== null && prevTreeRootIdRef.current !== nextRootId) {
      setSelectedBranchId(null);
    }
    prevTreeRootIdRef.current = nextRootId;
  }, [tree?.id]);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  const [sortBy, setSortBy] = useState<ArtifactSortBy>('time');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [branchSortBy, setBranchSortBy] = useState<BranchSortBy>('recent');
  const [localMergeMultiFormat, setLocalMergeMultiFormat] = useState(true);
  const mergeMultiFormat = controlledMerge ?? localMergeMultiFormat;
  const setMergeMultiFormat = (updater: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof updater === 'function' ? updater(mergeMultiFormat) : updater;
    setLocalMergeMultiFormat(next);
    onMergeMultiFormatChange?.(next);
  };
  const [visibleCount, setVisibleCount] = useState(60);
  const [localOutlineWidth, setLocalOutlineWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('atlas_outline_w'));
      if (Number.isFinite(saved) && saved >= 180 && saved <= 480) return Math.round(saved);
    } catch {
      // ignore
    }
    return 272;
  });
  const outlineWidth = controlledOutlineWidth ?? localOutlineWidth;
  const setOutlineWidth = (next: number) => {
    setLocalOutlineWidth(next);
    onOutlineWidthChange?.(next);
  };

  useEffect(() => {
    try {
      localStorage.setItem('atlas_outline_w', String(outlineWidth));
    } catch {
      // ignore
    }
  }, [outlineWidth]);
  const outlineScrollRef = useRef<HTMLDivElement>(null);
  const galleryScrollRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const lastWidthRef = useRef<number>(0);
  const selectedArtifactIdRef = useRef<string | null>(selectedArtifactId);
  selectedArtifactIdRef.current = selectedArtifactId;
  const prevSelectedArtifactIdRef = useRef<string | null>(selectedArtifactId);
  const pendingCenterOnOpenRef = useRef<boolean>(false);

  const centerSelectedCard = (behavior: ScrollBehavior = 'instant') => {
    const targetId = selectedArtifactIdRef.current;
    if (!targetId || !galleryScrollRef.current) return;
    const container = galleryScrollRef.current;
    const escaped = CSS.escape(targetId);
    const el =
      container.querySelector<HTMLElement>(`[data-artifact-id="${escaped}"]`) ??
      container.querySelector<HTMLElement>(`[data-group-ids~="${escaped}"]`);
    if (el) {
      el.scrollIntoView({ behavior, block: 'center', inline: 'nearest' });
    }
  };

  // Only center the clicked card when the right detail drawer transitions from CLOSED -> OPEN.
  // Once the right detail drawer is already open, clicking other images must keep the gallery scroll position untouched.
  useEffect(() => {
    const wasClosed = prevSelectedArtifactIdRef.current === null;
    prevSelectedArtifactIdRef.current = selectedArtifactId;

    if (!selectedArtifactId || !wasClosed) {
      pendingCenterOnOpenRef.current = false;
      return;
    }

    pendingCenterOnOpenRef.current = true;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        centerSelectedCard('instant');
      });
    });
    const clearTimer = window.setTimeout(() => {
      pendingCenterOnOpenRef.current = false;
    }, 350);

    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(clearTimer);
    };
  }, [selectedArtifactId]);

  // Recenter once during the drawer-open width reflow window (never when switching images while drawer is already open)
  useEffect(() => {
    const el = galleryScrollRef.current;
    if (!el) return;
    lastWidthRef.current = el.clientWidth;
    const ro = new ResizeObserver((entries) => {
      const nextWidth = Math.round(entries[0]?.contentRect.width ?? 0);
      if (nextWidth > 0 && Math.abs(nextWidth - lastWidthRef.current) >= 24) {
        lastWidthRef.current = nextWidth;
        if (pendingCenterOnOpenRef.current && selectedArtifactIdRef.current) {
          pendingCenterOnOpenRef.current = false;
          requestAnimationFrame(() => centerSelectedCard('instant'));
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const handleClickSort = (next: ArtifactSortBy) => {
    if (sortBy === next) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(next);
      setSortDir(next === 'name' ? 'asc' : 'desc');
    }
  };

  const selectedBranch = useMemo(() => {
    if (!tree) return null;
    if (!selectedBranchId) return tree;
    const find = (n: TreeNodeDTO): TreeNodeDTO | null => {
      if (n.id === selectedBranchId) return n;
      for (const ch of n.children) {
        const hit = find(ch);
        if (hit) return hit;
      }
      return null;
    };
    return find(tree) ?? tree;
  }, [tree, selectedBranchId]);

  const deferredSelectedBranch = useDeferredValue(selectedBranch);

  const useRemoteBranchQuery = Boolean(treeFilterOptions && typeof window !== 'undefined' && window.atlasApi?.queryBranchArtifacts);
  const [remoteState, setRemoteState] = useState<{
    groups: BranchArtifactGroupDTO[];
    totalArtifacts: number;
    totalGroups: number;
    hasMore: boolean;
  } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingOverflowIds, setLoadingOverflowIds] = useState<Record<string, boolean>>({});
  const querySeqRef = useRef(0);
  // A global search hit may never belong to the active branch.
  const requestedSelection = useRef<string | null>(null);

  const branchQueryTarget = useMemo<{
    branchKind: BranchKind;
    branchRefId?: string;
    branchAgentType?: TreeNodeDTO['agentType'];
    branchCollectionId?: string;
  } | null>(() => {
    if (!deferredSelectedBranch) return null;
    const node = deferredSelectedBranch;
    if (node.nodeType === 'root') {
      return { branchKind: 'root' };
    }
    if (node.nodeType === 'agent') {
      return { branchKind: 'agent', branchAgentType: node.agentType };
    }
    if (node.nodeType === 'project') {
      return {
        branchKind: node.id.startsWith('uproj_') ? 'unified_project' : 'project',
        branchRefId: node.refId,
      };
    }
    if (node.nodeType === 'session') {
      return { branchKind: 'session', branchRefId: node.refId };
    }
    if (node.nodeType === 'collection') {
      return { branchKind: 'collection', branchRefId: node.refId };
    }
    if (node.nodeType === 'folder') {
      let colId: string | undefined;
      if (tree) {
        const findCol = (cur: TreeNodeDTO, currentColId?: string): string | undefined => {
          const nextCol = cur.nodeType === 'collection' ? cur.refId : currentColId;
          if (cur.id === node.id) return nextCol;
          for (const ch of cur.children) {
            const hit = findCol(ch, nextCol);
            if (hit) return hit;
          }
          return undefined;
        };
        colId = findCol(tree);
      }
      return { branchKind: 'folder', branchRefId: node.refId, branchCollectionId: colId };
    }
    return { branchKind: 'root' };
  }, [deferredSelectedBranch, tree]);

  // Initial / filter-reset remote branch query (independent of truncated tree)
  useEffect(() => {
    if (!useRemoteBranchQuery || !treeFilterOptions || !branchQueryTarget) {
      setRemoteState(null);
      return;
    }
    const seq = ++querySeqRef.current;
    requestedSelection.current = selectedArtifactIdRef.current;
    setLoadingMore(false);
    if (galleryScrollRef.current) galleryScrollRef.current.scrollTop = 0;

    void window.atlasApi
      .queryBranchArtifacts({
        ...treeFilterOptions,
        branchKind: branchQueryTarget.branchKind,
        branchRefId: branchQueryTarget.branchRefId,
        branchAgentType: branchQueryTarget.branchAgentType,
        branchCollectionId: branchQueryTarget.branchCollectionId,
        sortBy,
        sortDir,
        mergeMultiFormat,
        offset: 0,
        limit: 60,
        ensureArtifactId: selectedArtifactIdRef.current ?? undefined,
      })
      .then((page) => {
        if (seq !== querySeqRef.current) return;
        setRemoteState({
          groups: page.groups,
          totalArtifacts: page.totalArtifacts,
          totalGroups: page.totalGroups,
          hasMore: page.hasMore,
        });
      });
  }, [
    useRemoteBranchQuery,
    treeFilterOptions,
    branchQueryTarget,
    sortBy,
    sortDir,
    mergeMultiFormat,
    dataVersion,
  ]);

  const localGalleryArtifacts = useMemo(() => {
    if (useRemoteBranchQuery || !deferredSelectedBranch) return [];
    const list = collectArtifactsUnder(deferredSelectedBranch);
    const dirMul = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortBy === 'name') {
        return zhCollator.compare(a.fileName, b.fileName) * dirMul;
      }
      if (sortBy === 'size') {
        return (a.fileSize - b.fileSize) * dirMul || zhCollator.compare(a.fileName, b.fileName);
      }
      const ta = getArtifactDisplayTimeMs(a);
      const tb = getArtifactDisplayTimeMs(b);
      return (ta - tb) * dirMul || zhCollator.compare(a.fileName, b.fileName);
    });
  }, [useRemoteBranchQuery, deferredSelectedBranch, sortBy, sortDir]);

  const localGalleryEntries = useMemo(() => {
    if (useRemoteBranchQuery) return [];
    return groupGalleryArtifacts(localGalleryArtifacts, mergeMultiFormat);
  }, [useRemoteBranchQuery, localGalleryArtifacts, mergeMultiFormat]);

  const galleryEntries: GalleryEntry[] = useRemoteBranchQuery
    ? (remoteState?.groups ?? [])
    : localGalleryEntries;
  const totalArtifactCount = useRemoteBranchQuery
    ? (remoteState?.totalArtifacts ?? 0)
    : localGalleryArtifacts.length;
  const totalGroupCount = useRemoteBranchQuery
    ? (remoteState?.totalGroups ?? 0)
    : localGalleryEntries.length;

  // Reset incremental render window when branch / sort / grouping changes in fallback local mode
  useEffect(() => {
    if (useRemoteBranchQuery) return;
    setVisibleCount(60);
    if (galleryScrollRef.current) galleryScrollRef.current.scrollTop = 0;
  }, [useRemoteBranchQuery, deferredSelectedBranch?.id, sortBy, sortDir, mergeMultiFormat]);

  // Ensure selected artifact (e.g. picked from Cmd+K search) is loaded and within rendered window
  useEffect(() => {
    if (!selectedArtifactId) {
      requestedSelection.current = null;
      return;
    }
    const idx = galleryEntries.findIndex((e) => e.variants.some((v) => v.id === selectedArtifactId));
    if (idx >= 0) {
      if (!useRemoteBranchQuery && idx >= visibleCount) {
        setVisibleCount(idx + 30);
      }
      return;
    }
    if (useRemoteBranchQuery && remoteState?.hasMore && treeFilterOptions && branchQueryTarget) {
      if (requestedSelection.current === selectedArtifactId) return;
      requestedSelection.current = selectedArtifactId;
      setLoadingMore(false);
      const seq = ++querySeqRef.current;
      void window.atlasApi
        .queryBranchArtifacts({
          ...treeFilterOptions,
          branchKind: branchQueryTarget.branchKind,
          branchRefId: branchQueryTarget.branchRefId,
          branchAgentType: branchQueryTarget.branchAgentType,
          branchCollectionId: branchQueryTarget.branchCollectionId,
          sortBy,
          sortDir,
          mergeMultiFormat,
          offset: 0,
          limit: Math.max(60, remoteState.groups.length),
          ensureArtifactId: selectedArtifactId,
        })
        .then((page) => {
          if (seq !== querySeqRef.current) return;
          setRemoteState({
            groups: page.groups,
            totalArtifacts: page.totalArtifacts,
            totalGroups: page.totalGroups,
            hasMore: page.hasMore,
          });
          if (pendingCenterOnOpenRef.current) {
            requestAnimationFrame(() => centerSelectedCard('instant'));
          }
        });
    }
  }, [
    selectedArtifactId,
    galleryEntries,
    visibleCount,
    useRemoteBranchQuery,
    remoteState?.hasMore,
    remoteState?.groups.length,
    treeFilterOptions,
    branchQueryTarget,
    sortBy,
    sortDir,
    mergeMultiFormat,
  ]);

  const canLoadMore = useRemoteBranchQuery
    ? Boolean(remoteState?.hasMore)
    : visibleCount < galleryEntries.length;

  // Seamless infinite scroll appending 60 cards ahead of viewport (rootMargin 700px)
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    const root = galleryScrollRef.current;
    if (!sentinel || !root || !canLoadMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (!useRemoteBranchQuery) {
          setVisibleCount((prev) => Math.min(galleryEntries.length, prev + 60));
          return;
        }
        if (loadingMore || !remoteState?.hasMore || !treeFilterOptions || !branchQueryTarget) return;
        const seq = querySeqRef.current;
        setLoadingMore(true);
        void window.atlasApi
          .queryBranchArtifacts({
            ...treeFilterOptions,
            branchKind: branchQueryTarget.branchKind,
            branchRefId: branchQueryTarget.branchRefId,
            branchAgentType: branchQueryTarget.branchAgentType,
            branchCollectionId: branchQueryTarget.branchCollectionId,
            sortBy,
            sortDir,
            mergeMultiFormat,
            offset: remoteState.groups.length,
            limit: 60,
          })
          .then((page) => {
            if (seq !== querySeqRef.current) return;
            setRemoteState((prev) => {
              if (!prev) return prev;
              const seenKeys = new Set(prev.groups.map((g) => g.key));
              const merged = [...prev.groups];
              for (const g of page.groups) {
                if (!seenKeys.has(g.key)) {
                  seenKeys.add(g.key);
                  merged.push(g);
                }
              }
              return {
                groups: merged,
                totalArtifacts: page.totalArtifacts,
                totalGroups: page.totalGroups,
                hasMore: page.hasMore,
              };
            });
          })
          .finally(() => {
            if (seq === querySeqRef.current) {
              setLoadingMore(false);
            }
          });
      },
      { root, rootMargin: '700px 0px' }
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [
    canLoadMore,
    useRemoteBranchQuery,
    visibleCount,
    galleryEntries.length,
    loadingMore,
    remoteState?.hasMore,
    remoteState?.groups.length,
    treeFilterOptions,
    branchQueryTarget,
    sortBy,
    sortDir,
    mergeMultiFormat,
  ]);

  const renderedEntries = useMemo(
    () => (useRemoteBranchQuery ? galleryEntries : galleryEntries.slice(0, visibleCount)),
    [useRemoteBranchQuery, galleryEntries, visibleCount]
  );

  // Build reverse index from artifactId / sessionId -> outline branch node IDs & ancestor paths
  const outlineIndex = useMemo(() => {
    const artifactToBranches = new Map<string, Set<string>>();
    const sessionRefToBranches = new Map<string, Set<string>>();
    const branchAncestors = new Map<string, string[]>();
    const branchLabels = new Map<string, string>();
    const branchTypes = new Map<string, TreeNodeDTO['nodeType']>();

    if (!tree) {
      return { artifactToBranches, sessionRefToBranches, branchAncestors, branchLabels, branchTypes };
    }

    const walk = (node: TreeNodeDTO, ancestors: string[]) => {
      if (node.nodeType === 'artifact') {
        const ownerBranch = ancestors[ancestors.length - 1];
        const artId = node.artifact?.id ?? node.refId;
        if (artId && ownerBranch) {
          let set = artifactToBranches.get(artId);
          if (!set) {
            set = new Set();
            artifactToBranches.set(artId, set);
          }
          set.add(ownerBranch);
        }
        return;
      }
      if (node.nodeType === 'overflow') return;

      branchAncestors.set(node.id, ancestors);
      branchLabels.set(node.id, node.label);
      branchTypes.set(node.id, node.nodeType);

      if (node.nodeType === 'session') {
        const sid = node.session?.id ?? node.refId;
        if (sid) {
          let set = sessionRefToBranches.get(sid);
          if (!set) {
            set = new Set();
            sessionRefToBranches.set(sid, set);
          }
          set.add(node.id);
        }
      }

      const nextAncestors = [...ancestors, node.id];
      for (const ch of node.children) {
        walk(ch, nextAncestors);
      }
    };

    walk(tree, []);
    return { artifactToBranches, sessionRefToBranches, branchAncestors, branchLabels, branchTypes };
  }, [tree]);

  // Resolve which outline branch node(s) (typically sessions) belong to the currently viewed artifact
  const { linkedBranchIds, linkedAncestorIds } = useMemo(() => {
    const branches = new Set<string>();
    const ancestors = new Set<string>();
    if (!selectedArtifactId) return { linkedBranchIds: branches, linkedAncestorIds: ancestors };

    // 1. Direct tree ownership match
    const direct = outlineIndex.artifactToBranches.get(selectedArtifactId);
    if (direct) {
      for (const bid of direct) branches.add(bid);
    }

    // 2. Provenance session IDs match (covers artifacts beyond the per-session 18-child tree cap & multi-session files)
    if (selectedArtifactSessionIds && selectedArtifactSessionIds.length > 0) {
      for (const sid of selectedArtifactSessionIds) {
        const matched = outlineIndex.sessionRefToBranches.get(sid);
        if (matched) {
          for (const bid of matched) branches.add(bid);
        }
      }
    }

    // 3. Multi-format merged group fallback (e.g. switching to a sibling PDF/SVG whose session is attached via group sibling)
    if (branches.size === 0) {
      const entry = galleryEntries.find((e) => e.variants.some((v) => v.id === selectedArtifactId));
      if (entry) {
        for (const v of entry.variants) {
          const hit = outlineIndex.artifactToBranches.get(v.id);
          if (hit) {
            for (const bid of hit) branches.add(bid);
          }
          if (v.latestSessionId) {
            const sessHit = outlineIndex.sessionRefToBranches.get(v.latestSessionId);
            if (sessHit) {
              for (const bid of sessHit) branches.add(bid);
            }
          }
        }
      }
    }

    for (const bid of branches) {
      const ancs = outlineIndex.branchAncestors.get(bid);
      if (ancs) {
        for (const a of ancs) ancestors.add(a);
      }
    }

    return { linkedBranchIds: branches, linkedAncestorIds: ancestors };
  }, [selectedArtifactId, selectedArtifactSessionIds, outlineIndex, galleryEntries]);

  const linkedBranchKey = useMemo(
    () => Array.from(linkedBranchIds).sort().join('|'),
    [linkedBranchIds]
  );

  const scrollLinkedBranchIntoView = (behavior: ScrollBehavior = 'auto') => {
    const container = outlineScrollRef.current;
    if (!container || linkedBranchIds.size === 0) return;

    const elements: HTMLElement[] = [];
    for (const bid of linkedBranchIds) {
      const el = container.querySelector<HTMLElement>(`[data-outline-branch-id="${CSS.escape(bid)}"]`);
      if (el) elements.push(el);
    }
    if (elements.length === 0) return;

    // If any linked session row is already comfortably visible inside the outline viewport, avoid unnecessary scroll jumps
    const cRect = container.getBoundingClientRect();
    const alreadyVisible = elements.some((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= cRect.top + 8 && r.bottom <= cRect.bottom - 8;
    });
    if (!alreadyVisible) {
      elements[0].scrollIntoView({ behavior, block: 'nearest', inline: 'nearest' });
    }
  };

  // Auto-expand collapsed ancestor nodes and reveal the highlighted session row when viewing an artifact
  useEffect(() => {
    if (!selectedArtifactId || !autoRevealOutlineSession || !linkedBranchKey) return;

    if (linkedAncestorIds.size > 0) {
      setOpenMap((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const ancId of linkedAncestorIds) {
          if (next[ancId] !== true) {
            next[ancId] = true;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }

    const raf = requestAnimationFrame(() => scrollLinkedBranchIntoView('auto'));
    return () => {
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedArtifactId, autoRevealOutlineSession, linkedBranchKey]);

  const toggleOpen = (id: string) => setOpenMap((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));

  // Compute parent branch for "Go Up" button (walks up outline tree first, then exits project focus to global root)
  const { parentBranchId, parentBranchLabel, canGoUp } = useMemo(() => {
    if (!tree || !selectedBranch) {
      return { parentBranchId: null, parentBranchLabel: null, canGoUp: false };
    }
    const ancs = outlineIndex.branchAncestors.get(selectedBranch.id) ?? [];
    if (ancs.length > 0) {
      const pid = ancs[ancs.length - 1];
      return {
        parentBranchId: pid,
        parentBranchLabel: outlineIndex.branchLabels.get(pid) ?? '上级目录',
        canGoUp: true,
      };
    }
    if (canExitFocus && onExitFocus) {
      return {
        parentBranchId: null,
        parentBranchLabel: '全局根目录',
        canGoUp: true,
      };
    }
    return { parentBranchId: null, parentBranchLabel: null, canGoUp: false };
  }, [tree, selectedBranch, outlineIndex, canExitFocus, onExitFocus]);

  const handleGoUp = () => {
    if (parentBranchId) {
      setSelectedBranchId(parentBranchId);
      requestAnimationFrame(() => {
        const container = outlineScrollRef.current;
        if (!container) return;
        const el = container.querySelector<HTMLElement>(`[data-outline-branch-id="${CSS.escape(parentBranchId)}"]`);
        el?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
      });
    } else if (canExitFocus && onExitFocus) {
      onExitFocus();
    }
  };

  const sortBranchChildren = (children: TreeNodeDTO[]): TreeNodeDTO[] => {
    const branches = children.filter((c) => c.nodeType !== 'artifact' && c.nodeType !== 'overflow');
    if (branches.length <= 1) return branches;
    // Keep top-level agent order fixed (Antigravity / Codex / WorkBuddy)
    if (branches.every((b) => b.nodeType === 'agent')) return branches;
    return [...branches].sort((a, b) => {
      if (branchSortBy === 'name') {
        return zhCollator.compare(a.label, b.label);
      }
      if (branchSortBy === 'count') {
        return (b.stats?.deliverables ?? b.stats?.artifacts ?? 0) - (a.stats?.deliverables ?? a.stats?.artifacts ?? 0);
      }
      return getNodeTimestamp(b) - getNodeTimestamp(a);
    });
  };

  const renderTreeRow = (node: TreeNodeDTO, depth: number) => {
    if (node.nodeType === 'artifact' || node.nodeType === 'overflow') return null;
    const branchChildren = sortBranchChildren(node.children);
    const overflowSessionsNode = node.children.find(
      (c) => c.nodeType === 'overflow' && c.overflow && c.overflow.kind !== 'session_artifacts'
    );
    const hasBranchChildren = branchChildren.length > 0;
    const isOpen = openMap[node.id] ?? depth < 2;
    const isActive = (selectedBranch?.id ?? tree?.id) === node.id;
    const isLinked = linkedBranchIds.has(node.id);
    const hasHiddenLinkedDescendant = !isOpen && !isLinked && linkedAncestorIds.has(node.id);

    return (
      <div key={node.id}>
        <div
          data-outline-branch-id={node.id}
          onClick={() => setSelectedBranchId(node.id)}
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className={`relative flex cursor-pointer items-center gap-1.5 rounded-lg border py-1.5 pr-2 text-xs font-medium ${
            isLinked && isActive
              ? 'border-amber-400/90 bg-amber-100/95 text-amber-950 dark:border-amber-400/70 dark:bg-amber-500/25 dark:text-amber-100'
              : isLinked
                ? 'border-amber-400/75 bg-amber-100/80 text-amber-950 dark:border-amber-400/55 dark:bg-amber-500/20 dark:text-amber-100'
                : isActive
                  ? 'border-indigo-300/80 bg-indigo-100 text-indigo-800 dark:border-indigo-400/35 dark:bg-indigo-500/20 dark:text-indigo-200'
                  : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
          }`}
        >
          {isLinked && (
            <span
              aria-hidden
              className="absolute bottom-1 left-0.5 top-1 w-[3px] rounded-full bg-amber-500"
            />
          )}
          {hasBranchChildren ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                toggleOpen(node.id);
              }}
              className="p-0.5 text-[var(--text-muted)]"
            >
              {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
          ) : (
            <span className="w-4" />
          )}

          {node.nodeType === 'agent' && node.agentType && (
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: AGENT_META[node.agentType].color }}
            />
          )}
          {node.nodeType === 'project' && <FolderKanban className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />}
          {(node.nodeType === 'collection' || node.nodeType === 'folder') && (
            <Folder className={`h-3.5 w-3.5 shrink-0 ${isLinked ? 'text-amber-600 dark:text-amber-300' : 'text-amber-600 dark:text-amber-400'}`} />
          )}
          {node.nodeType === 'session' && (
            <MessageSquare
              className={`h-3.5 w-3.5 shrink-0 ${
                isLinked ? 'text-amber-600 dark:text-amber-300' : 'text-slate-500 dark:text-slate-400'
              }`}
            />
          )}

          <span className="min-w-0 flex-1 truncate" title={isLinked ? `${node.label}（当前查看的图片属于此对话）` : node.label}>
            {node.label}
          </span>
          {(isLinked || hasHiddenLinkedDescendant) && (
            <span
              title={isLinked ? '当前正在查看的文件属于此对话' : '正在查看的文件属于此折叠分支内的对话'}
              className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
            />
          )}
          <span className={`shrink-0 text-[10px] ${isLinked ? 'text-amber-800/85 dark:text-amber-200/85' : 'text-[var(--text-muted)]'}`}>
            {node.stats?.deliverables ?? node.stats?.artifacts ?? ''}
          </span>
          {node.session?.canOpenChat && <OriginalChatActions sessionId={node.session.id} compact />}
        </div>
        {isOpen && hasBranchChildren && branchChildren.map((ch) => renderTreeRow(ch, depth + 1))}
        {isOpen && overflowSessionsNode && onLoadOverflow && (
          <button
            type="button"
            disabled={Boolean(loadingOverflowIds[overflowSessionsNode.id])}
            onClick={() => {
              if (loadingOverflowIds[overflowSessionsNode.id]) return;
              setLoadingOverflowIds((prev) => ({ ...prev, [overflowSessionsNode.id]: true }));
              void Promise.resolve(onLoadOverflow(node.id, overflowSessionsNode)).finally(() => {
                setLoadingOverflowIds((prev) => ({ ...prev, [overflowSessionsNode.id]: false }));
              });
            }}
            style={{ paddingLeft: `${(depth + 1) * 14 + 24}px` }}
            className="mt-0.5 flex w-full items-center gap-1.5 rounded-lg py-1 pr-2 text-left text-[11px] font-medium text-indigo-600 hover:bg-indigo-500/10 disabled:opacity-50 dark:text-indigo-400"
          >
            <span>
              {loadingOverflowIds[overflowSessionsNode.id]
                ? '正在加载历史对话…'
                : `+ ${overflowSessionsNode.label}`}
            </span>
          </button>
        )}
      </div>
    );
  };

  if (!tree) return null;

  return (
    <div className="flex h-full min-h-0">
      {/* Outline branch tree (resizable) */}
      <div
        style={{ width: outlineWidth }}
        className="flex shrink-0 flex-col bg-[var(--bg-panel)]/50"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            目录分支大纲
          </span>
          <div className="flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[10px]">
            {(
              [
                ['recent', '时间'],
                ['name', '名称'],
                ['count', '数量'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setBranchSortBy(k)}
                className={`rounded px-1.5 py-0.5 transition ${
                  branchSortBy === k
                    ? 'bg-indigo-500 font-medium text-white'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 px-2.5 py-1.5">
          <button
            type="button"
            disabled={!canGoUp}
            onClick={handleGoUp}
            title={parentBranchLabel ? `返回上级：${parentBranchLabel}` : '当前已在最顶层'}
            className="flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:border-indigo-400 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:text-indigo-300"
          >
            <CornerLeftUp className="h-3 w-3" />
            <span>返回上级</span>
          </button>
          <span
            className="min-w-0 truncate text-[10.5px] text-[var(--text-muted)]"
            title={parentBranchLabel ? `上级：${parentBranchLabel}` : '已在最顶层'}
          >
            {parentBranchLabel ? `上级：${parentBranchLabel}` : '已在最顶层'}
          </span>
        </div>
        <div ref={outlineScrollRef} className="flex-1 overflow-y-auto p-2">
          {renderTreeRow(tree, 0)}
        </div>
        {linkedBranchIds.size > 0 && (
          <div className="flex items-center justify-between gap-2 border-t border-amber-400/30 bg-amber-50/80 px-2.5 py-1.5 text-[10.5px] text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.8)]" />
              <span className="truncate">
                所属 {linkedBranchIds.size} 个小对话已亮起
              </span>
            </span>
            <button
              onClick={() => {
                // Force scroll even if partially visible, and expand ancestors
                if (linkedAncestorIds.size > 0) {
                  setOpenMap((prev) => {
                    const next = { ...prev };
                    for (const ancId of linkedAncestorIds) next[ancId] = true;
                    return next;
                  });
                }
                requestAnimationFrame(() => {
                  const container = outlineScrollRef.current;
                  const firstId = Array.from(linkedBranchIds)[0];
                  if (!container || !firstId) return;
                  const el = container.querySelector<HTMLElement>(`[data-outline-branch-id="${CSS.escape(firstId)}"]`);
                  el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
                });
              }}
              className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 hover:bg-amber-500/30 dark:text-amber-200"
            >
              定位
            </button>
          </div>
        )}
      </div>

      {/* Outline <-> Gallery Resize Divider */}
      <ResizeHandle
        width={outlineWidth}
        minWidth={180}
        maxWidth={480}
        defaultWidth={272}
        direction="grow-right"
        onChange={setOutlineWidth}
      />

      {/* Gallery Grid */}
      <div ref={galleryScrollRef} className="min-w-0 flex-1 overflow-y-auto p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold">{selectedBranch?.label}</h2>
            <p className="text-xs text-[var(--text-muted)]">
              {mergeMultiFormat && totalGroupCount !== totalArtifactCount
                ? `共 ${totalGroupCount} 项成果（含 ${totalArtifactCount} 个独立文件）`
                : `共 ${totalArtifactCount} 个文件`}
            </p>
          </div>

          {/* Multi-format toggle + Artifact Sort Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setMergeMultiFormat((v) => !v)}
              title="将同一图件导出的 PNG / SVG / PDF / TIFF 合并为一张主卡片"
              className={`flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
                mergeMultiFormat
                  ? 'border-indigo-400 bg-indigo-100 text-indigo-800 dark:border-indigo-400/50 dark:bg-indigo-500/20 dark:text-indigo-200'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>合并多格式</span>
            </button>

            <div className="flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 text-xs">
            <button
              onClick={() => handleClickSort('time')}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
                sortBy === 'time'
                  ? 'bg-indigo-500 text-white shadow-sm'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
              }`}
              title="按生成/修改时间排序（再次点击切换升降序）"
            >
              <Clock className="h-3.5 w-3.5" />
              <span>按时间</span>
              {sortBy === 'time' &&
                (sortDir === 'desc' ? (
                  <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                ) : (
                  <ArrowUpNarrowWide className="h-3.5 w-3.5" />
                ))}
            </button>
            <button
              onClick={() => handleClickSort('name')}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
                sortBy === 'name'
                  ? 'bg-indigo-500 text-white shadow-sm'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
              }`}
              title="按文件名称自然排序（再次点击切换 A→Z / Z→A）"
            >
              {sortBy === 'name' && sortDir === 'desc' ? (
                <ArrowUpAZ className="h-3.5 w-3.5" />
              ) : (
                <ArrowDownAZ className="h-3.5 w-3.5" />
              )}
              <span>按名称</span>
            </button>
            <button
              onClick={() => handleClickSort('size')}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
                sortBy === 'size'
                  ? 'bg-indigo-500 text-white shadow-sm'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
              }`}
              title="按文件大小排序（再次点击切换升降序）"
            >
              <HardDrive className="h-3.5 w-3.5" />
              <span>按大小</span>
              {sortBy === 'size' &&
                (sortDir === 'desc' ? (
                  <ArrowDownWideNarrow className="h-3.5 w-3.5" />
                ) : (
                  <ArrowUpNarrowWide className="h-3.5 w-3.5" />
                ))}
            </button>
            </div>
          </div>
        </div>

        {galleryEntries.length === 0 ? (
          <div className="flex h-64 items-center justify-center text-sm text-[var(--text-muted)]">
            该分支下暂无符合筛选条件的文件
          </div>
        ) : (
          <>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(215px,1fr))] gap-4">
              {renderedEntries.map((entry) => {
                const selectedVariantId =
                  selectedArtifactId && entry.variants.some((v) => v.id === selectedArtifactId)
                    ? selectedArtifactId
                    : null;
                return (
                  <ArtifactGalleryCard
                    key={entry.key}
                    entry={entry}
                    selectedVariantId={selectedVariantId}
                    onSelectArtifact={onClickArtifact}
                    onContextMenuArtifact={onContextMenuArtifact}
                    onHover={onHoverArtifact}
                    onToggleStar={onToggleStar}
                    onAddToCollection={onAddToCollection}
                    onQuickLook={onQuickLook}
                  />
                );
              })}
            </div>
            {canLoadMore && (
              <div ref={loadMoreRef} className="flex items-center justify-center py-6 text-xs text-[var(--text-muted)]">
                已渲染 {renderedEntries.length} / {totalGroupCount} 项，继续滚动自动加载…
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
