import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import dagre from '@dagrejs/dagre';
import {
  AlertTriangle,
  BookOpen,
  ChevronRight,
  Code2,
  Database,
  FileText,
  Folder,
  FolderKanban,
  Image as ImageIcon,
  Layers,
  MessageSquare,
  Sparkles,
  Star,
} from 'lucide-react';
import type { ArtifactCategory, ArtifactWithContext, TreeNodeDTO } from '@agent-atlas/core';
import { AGENT_META, canShowThumb, formatRelativeTime, thumbUrl } from '../utils/format';
import { OriginalChatActions } from './OriginalChatActions';

interface AtlasFlowNodeData extends Record<string, unknown> {
  treeNode: TreeNodeDTO;
  expanded: boolean;
  hasChildren: boolean;
  isSelected: boolean;
  isOnActivePath: boolean;
  isLoadingOverflow?: boolean;
  onToggleExpand: (nodeId: string) => void;
  onSelectArtifact: (artifact: ArtifactWithContext, nodeId: string, evt: React.MouseEvent) => void;
  onContextMenuArtifact: (artifact: ArtifactWithContext, nodeId: string, evt: React.MouseEvent) => void;
  onHoverArtifact: (artifactId: string | null) => void;
  onSelectContainer: (node: TreeNodeDTO) => void;
}

function CategoryGlyph({ category, className }: { category: ArtifactCategory; className?: string }) {
  switch (category) {
    case 'image':
      return <ImageIcon className={className} />;
    case 'document':
      return <FileText className={className} />;
    case 'data':
      return <Database className={className} />;
    case 'citation':
      return <BookOpen className={className} />;
    case 'code':
      return <Code2 className={className} />;
    default:
      return <FileText className={className} />;
  }
}

function AtlasNodeCard({ data }: NodeProps<Node<AtlasFlowNodeData>>) {
  const {
    treeNode,
    expanded,
    hasChildren,
    isSelected,
    isOnActivePath,
    isLoadingOverflow,
    onToggleExpand,
    onSelectArtifact,
    onContextMenuArtifact,
    onHoverArtifact,
    onSelectContainer,
  } = data;
  const [thumbFailed, setThumbFailed] = useState(false);

  const agentMeta = treeNode.agentType ? AGENT_META[treeNode.agentType] : null;
  const ringClass = isSelected
    ? 'ring-2 ring-indigo-400 border-indigo-400/80 shadow-lg shadow-indigo-500/20'
    : isOnActivePath
      ? 'border-indigo-400/60 shadow-md shadow-indigo-500/10'
      : 'border-[var(--border-subtle)] hover:border-indigo-400/40';

  if (treeNode.nodeType === 'root') {
    return (
      <div
        className={`w-[240px] rounded-2xl border bg-gradient-to-br from-indigo-500/15 via-[var(--bg-panel)] to-emerald-500/10 px-4 py-3.5 shadow-sm backdrop-blur-md transition dark:from-indigo-600/25 dark:to-emerald-500/15 ${ringClass}`}
        onClick={() => onSelectContainer(treeNode)}
      >
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-100 text-indigo-700 dark:bg-indigo-500/25 dark:text-indigo-300">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{treeNode.label}</div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              {treeNode.stats?.sessions ?? 0} 对话 · {treeNode.stats?.deliverables ?? treeNode.stats?.artifacts ?? 0} 成果
            </div>
          </div>
        </div>
        <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-indigo-400" />
      </div>
    );
  }

  if (treeNode.nodeType === 'agent') {
    const color = agentMeta?.color ?? '#818cf8';
    return (
      <div
        className={`w-[230px] cursor-pointer rounded-xl border bg-[var(--bg-panel)] px-3.5 py-3 transition ${ringClass}`}
        onClick={() => {
          onToggleExpand(treeNode.id);
          onSelectContainer(treeNode);
        }}
      >
        <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-slate-400" />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <span className="truncate text-sm font-semibold">{treeNode.label}</span>
          </div>
          {hasChildren && (
            <ChevronRight
              className={`h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
          )}
        </div>
        <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          <span>{treeNode.stats?.sessions ?? 0} 对话</span>
          <span>·</span>
          <span>{treeNode.stats?.deliverables ?? 0} 成果物</span>
          <span>·</span>
          <span>{treeNode.children.length} 项目</span>
        </div>
        <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0" style={{ backgroundColor: color }} />
      </div>
    );
  }

  if (treeNode.nodeType === 'project' || treeNode.nodeType === 'collection' || treeNode.nodeType === 'folder') {
    const isCol = treeNode.nodeType === 'collection';
    const isFolder = treeNode.nodeType === 'folder';
    return (
      <div
        className={`w-[260px] cursor-pointer rounded-xl border bg-[var(--bg-panel)] px-3.5 py-2.5 transition ${ringClass}`}
        onClick={() => {
          if (hasChildren) onToggleExpand(treeNode.id);
          onSelectContainer(treeNode);
        }}
      >
        <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-slate-400" />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {isCol ? (
              <Layers className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
            ) : isFolder ? (
              <Folder className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            ) : (
              <FolderKanban className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
            )}
            <span className="truncate text-[13px] font-semibold">{treeNode.label}</span>
          </div>
          {hasChildren && (
            <ChevronRight
              className={`h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
          )}
        </div>

        {treeNode.subtitle && (
          <div className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]" title={treeNode.subtitle}>
            {treeNode.subtitle}
          </div>
        )}

        <div className="mt-2 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1">
            {(treeNode.agents ?? []).map((ag) => (
              <span
                key={ag}
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${AGENT_META[ag].bg} ${AGENT_META[ag].text}`}
              >
                {AGENT_META[ag].short}
              </span>
            ))}
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            {treeNode.stats?.sessions !== undefined && `${treeNode.stats.sessions} 对话 · `}
            {treeNode.stats?.deliverables ?? treeNode.stats?.artifacts ?? treeNode.children.length} 项
          </div>
        </div>
        <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-sky-400" />
      </div>
    );
  }

  if (treeNode.nodeType === 'session') {
    const sess = treeNode.session;
    return (
      <div
        className={`w-[270px] cursor-pointer rounded-xl border bg-[var(--bg-panel)] px-3 py-2.5 transition ${ringClass}`}
        onClick={() => {
          if (hasChildren) onToggleExpand(treeNode.id);
          onSelectContainer(treeNode);
        }}
      >
        <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-slate-400" />
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            <MessageSquare
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              style={{ color: agentMeta?.color ?? '#94a3b8' }}
            />
            <span className="line-clamp-2 text-[12px] font-medium leading-snug">{treeNode.label}</span>
          </div>
          {sess?.canOpenChat && <OriginalChatActions sessionId={sess.id} compact />}
          {hasChildren && (
            <ChevronRight
              className={`mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
          )}
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>{sess ? formatRelativeTime(sess.updatedAtMs) : ''}</span>
          <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[var(--text-secondary)]">
            {treeNode.stats?.deliverables ?? 0} 成果 / {treeNode.stats?.artifacts ?? 0} 文件
          </span>
        </div>
        <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-indigo-400" />
      </div>
    );
  }

  if (treeNode.nodeType === 'artifact' && treeNode.artifact) {
    const art = treeNode.artifact;
    const showImg = art.existsOnDisk && canShowThumb(art.category, art.ext) && !thumbFailed;

    return (
      <div
        className={`w-[235px] cursor-pointer overflow-hidden rounded-xl border bg-[var(--bg-panel)] transition ${ringClass}`}
        onMouseEnter={() => onHoverArtifact(art.id)}
        onMouseLeave={() => onHoverArtifact(null)}
        onClick={(e) => {
          e.stopPropagation();
          onSelectArtifact(art, treeNode.id, e);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onContextMenuArtifact(art, treeNode.id, e);
        }}
      >
        <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-indigo-400" />
        {showImg && (
          <div className="relative h-[92px] w-full overflow-hidden bg-slate-100 dark:bg-slate-900/60">
            <img
              src={thumbUrl(art.id, art.mtimeMs)}
              alt={art.fileName}
              loading="lazy"
              decoding="async"
              onError={() => setThumbFailed(true)}
              className="h-full w-full object-cover"
            />
            {art.statusFlag === 'final' && (
              <span className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-semibold text-slate-950 shadow">
                <Star className="h-2.5 w-2.5 fill-current" /> 终稿
              </span>
            )}
          </div>
        )}
        <div className="px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <CategoryGlyph category={art.category} className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
            <span className="truncate text-[12px] font-medium" title={art.fileName}>
              {treeNode.label}
            </span>
            {!showImg && art.statusFlag === 'final' && (
              <Star className="h-3 w-3 shrink-0 fill-amber-500 text-amber-500 dark:fill-amber-400 dark:text-amber-400" />
            )}
            {!art.existsOnDisk && (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          {art.latestPrompt && (
            <div className="mt-1 line-clamp-1 text-[10px] text-[var(--text-muted)]" title={art.latestPrompt}>
              “{art.latestPrompt}”
            </div>
          )}
        </div>
      </div>
    );
  }

  // Overflow expand button node (distinct pill look so it never blends with branch lines)
  return (
    <div
      className="flex h-[38px] w-[210px] cursor-pointer items-center justify-center rounded-full border border-dashed border-indigo-400/70 bg-indigo-50/90 px-3.5 text-[11px] font-semibold text-indigo-700 shadow-sm transition hover:border-indigo-500 hover:bg-indigo-100 dark:border-indigo-400/45 dark:bg-[var(--bg-panel)]/90 dark:text-indigo-300 dark:hover:border-indigo-400 dark:hover:bg-indigo-500/15"
      onClick={() => onSelectContainer(treeNode)}
    >
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-indigo-400/70" />
      <span className="truncate">{isLoadingOverflow ? '正在加载更多…' : treeNode.label}</span>
    </div>
  );
}

const nodeTypes = { atlasNode: AtlasNodeCard };

function estimateNodeSize(n: TreeNodeDTO): { width: number; height: number } {
  switch (n.nodeType) {
    case 'root':
      return { width: 240, height: 68 };
    case 'agent':
      return { width: 230, height: 68 };
    case 'project':
    case 'collection':
    case 'folder':
      return { width: 260, height: 84 };
    case 'session':
      return { width: 270, height: 74 };
    case 'artifact': {
      const hasImg = n.artifact && n.artifact.existsOnDisk && canShowThumb(n.artifact.category, n.artifact.ext);
      return { width: 235, height: hasImg ? 148 : 62 };
    }
    default:
      return { width: 210, height: 38 };
  }
}

function layoutTreeToFlow(
  root: TreeNodeDTO,
  expandedIds: Set<string>,
  projectPageLimits: Record<string, number>,
  selectedArtifactId: string | null,
  activeNodeId: string | null,
  loadingOverflowIds: Set<string>,
  handlers: {
    onToggleExpand: (nodeId: string) => void;
    onExpandMoreChildren: (parentId: string) => void;
    onSelectArtifact: (artifact: ArtifactWithContext, nodeId: string, evt: React.MouseEvent) => void;
    onContextMenuArtifact: (artifact: ArtifactWithContext, nodeId: string, evt: React.MouseEvent) => void;
    onHoverArtifact: (artifactId: string | null) => void;
    onSelectContainer: (node: TreeNodeDTO, parentId?: string) => void;
  }
): { nodes: Node<AtlasFlowNodeData>[]; edges: Edge[] } {
  // Compute active ancestor path for glow highlighting
  const activePathSet = new Set<string>();
  const findPath = (cur: TreeNodeDTO, trail: string[]): boolean => {
    const nextTrail = [...trail, cur.id];
    if (
      (activeNodeId && cur.id === activeNodeId) ||
      (selectedArtifactId && cur.nodeType === 'artifact' && cur.refId === selectedArtifactId)
    ) {
      for (const id of nextTrail) activePathSet.add(id);
      return true;
    }
    let matched = false;
    for (const ch of cur.children) {
      if (findPath(ch, nextTrail)) matched = true;
    }
    return matched;
  };
  findPath(root, []);

  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'LR', nodesep: 28, ranksep: 92, edgesep: 18, marginx: 32, marginy: 32 });

  const visibleNodes: TreeNodeDTO[] = [];
  const rawEdges: Array<{ source: string; target: string; agentType?: string; active: boolean; isOverflow?: boolean }> = [];
  const overflowParentMap = new Map<string, string>();

  const traverse = (node: TreeNodeDTO) => {
    visibleNodes.push(node);
    const sz = estimateNodeSize(node);
    g.setNode(node.id, { width: sz.width, height: sz.height });

    const isExpanded = node.nodeType === 'root' || expandedIds.has(node.id);
    if (isExpanded && node.children.length > 0) {
      // Cap large fan-out levels on canvas for readability, with clickable "+展开更多" node
      const defaultLimit =
        node.nodeType === 'agent'
          ? 4
          : node.nodeType === 'root' && node.id === 'root_unified_projects'
            ? 6
            : node.nodeType === 'project'
              ? 5
              : 8;
      const limit = projectPageLimits[node.id] ?? defaultLimit;

      let shownChildren = node.children.slice(0, limit);
      // Always ensure any child on the active search/selected path is visible
      if (node.children.length > limit) {
        const shownIds = new Set(shownChildren.map((c) => c.id));
        for (const ch of node.children.slice(limit)) {
          if (activePathSet.has(ch.id) && !shownIds.has(ch.id)) {
            shownChildren = [...shownChildren, ch];
          }
        }
      }

      for (const child of shownChildren) {
        if (child.nodeType === 'overflow') {
          overflowParentMap.set(child.id, node.id);
        }
        g.setEdge(node.id, child.id);
        rawEdges.push({
          source: node.id,
          target: child.id,
          agentType: child.agentType,
          active: activePathSet.has(node.id) && activePathSet.has(child.id),
          isOverflow: child.nodeType === 'overflow',
        });
        traverse(child);
      }

      const hiddenCount = node.children.length - shownChildren.length;
      if (hiddenCount > 0) {
        const moreNode: TreeNodeDTO = {
          id: `more_${node.id}`,
          nodeType: 'overflow',
          label: `+ 展开其余 ${hiddenCount} 项`,
          agentType: node.agentType,
          refId: node.id,
          children: [],
        };
        visibleNodes.push(moreNode);
        const msz = estimateNodeSize(moreNode);
        g.setNode(moreNode.id, { width: msz.width, height: msz.height });
        g.setEdge(node.id, moreNode.id);
        rawEdges.push({ source: node.id, target: moreNode.id, agentType: node.agentType, active: false, isOverflow: true });
      }
    }
  };
  traverse(root);
  dagre.layout(g);

  const nodes: Node<AtlasFlowNodeData>[] = visibleNodes.map((n) => {
    const pos = g.node(n.id);
    const sz = estimateNodeSize(n);
    const isSelected =
      (n.nodeType === 'artifact' && Boolean(selectedArtifactId) && n.refId === selectedArtifactId) ||
      (Boolean(activeNodeId) && n.id === activeNodeId);

    return {
      id: n.id,
      type: 'atlasNode',
      position: { x: pos.x - sz.width / 2, y: pos.y - sz.height / 2 },
      data: {
        treeNode: n,
        expanded: n.nodeType === 'root' || expandedIds.has(n.id),
        hasChildren: n.children.length > 0,
        isSelected,
        isOnActivePath: activePathSet.has(n.id),
        isLoadingOverflow: n.nodeType === 'overflow' && loadingOverflowIds.has(n.id),
        onToggleExpand: handlers.onToggleExpand,
        onSelectArtifact: handlers.onSelectArtifact,
        onContextMenuArtifact: handlers.onContextMenuArtifact,
        onHoverArtifact: handlers.onHoverArtifact,
        onSelectContainer: (clicked) => {
          if (clicked.nodeType === 'overflow' && clicked.id.startsWith('more_') && clicked.refId) {
            handlers.onExpandMoreChildren(clicked.refId);
          } else {
            handlers.onSelectContainer(clicked, overflowParentMap.get(clicked.id));
          }
        },
      },
    };
  });

  const edges: Edge[] = rawEdges.map((e) => {
    const agentColor =
      e.agentType && e.agentType in AGENT_META
        ? AGENT_META[e.agentType as keyof typeof AGENT_META].color
        : '#64748b';
    // Use smooth cubic bezier ('default') instead of right-angle 'smoothstep' so sibling & expand edges fan out cleanly without vertical overlap
    return {
      id: `${e.source}->${e.target}`,
      source: e.source,
      target: e.target,
      type: 'default',
      animated: e.active,
      style: e.isOverflow
        ? {
            stroke: '#818cf8',
            strokeWidth: 1.4,
            strokeDasharray: '5 4',
            opacity: 0.6,
          }
        : {
            stroke: e.active ? '#818cf8' : agentColor,
            strokeWidth: e.active ? 2.6 : 1.6,
            opacity: e.active ? 1 : 0.52,
          },
    };
  });

  return { nodes, edges };
}

interface TreeCanvasProps {
  tree: TreeNodeDTO | null;
  focusedRootNode: TreeNodeDTO | null;
  selectedArtifactId: string | null;
  selectedArtifactSessionIds?: string[];
  onLoadOverflow?: (parentNodeId: string, overflowNode: TreeNodeDTO) => Promise<void> | void;
  onClickArtifact: (artifact: ArtifactWithContext, evt: React.MouseEvent) => void;
  onContextMenuArtifact: (artifact: ArtifactWithContext, evt: React.MouseEvent) => void;
  onHoverArtifact: (artifactId: string | null) => void;
  onSelectContainer: (node: TreeNodeDTO) => void;
  onResetFocus: () => void;
}

function TreeCanvasInner({
  tree,
  focusedRootNode,
  selectedArtifactId,
  selectedArtifactSessionIds,
  onLoadOverflow,
  onClickArtifact,
  onContextMenuArtifact,
  onHoverArtifact,
  onSelectContainer,
  onResetFocus,
}: TreeCanvasProps) {
  const effectiveRoot = focusedRootNode ?? tree;
  const hasCanvas = Boolean(effectiveRoot && effectiveRoot.children.length > 0);
  const { fitView, getViewport, setViewport } = useReactFlow();
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [pageLimits, setPageLimits] = useState<Record<string, number>>({});
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [loadingOverflowIds, setLoadingOverflowIds] = useState<Set<string>>(new Set());
  const autoExpandAttemptsRef = useRef<Set<string>>(new Set());

  // Automatic macOS Trackpad (2-finger pan + pinch zoom) vs Mouse (wheel zoom + drag pan) router.
  // Uses Chromium WheelEvent signatures (ctrlKey pinch, wheelDelta % 120 discrete clicks, deltaX, and 160ms gesture session latching).
  useEffect(() => {
    const container = canvasWrapRef.current;
    if (!container) return;

    const MIN_ZOOM = 0.18;
    const MAX_ZOOM = 1.8;
    let gestureKind: 'trackpad-pan' | 'mouse-zoom' | null = null;
    let lastEventTs = 0;

    const zoomAtCursor = (clientX: number, clientY: number, scaleFactor: number) => {
      const rect = container.getBoundingClientRect();
      const vp = getViewport();
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, vp.zoom * scaleFactor));
      if (nextZoom === vp.zoom) return;
      const mouseX = clientX - rect.left;
      const mouseY = clientY - rect.top;
      const ratio = nextZoom / vp.zoom;
      const nextX = mouseX - (mouseX - vp.x) * ratio;
      const nextY = mouseY - (mouseY - vp.y) * ratio;
      void setViewport({ x: nextX, y: nextY, zoom: nextZoom });
    };

    const onWheel = (e: WheelEvent) => {
      // Allow native scrolling inside any nested scrollable element if ever present
      e.preventDefault();
      e.stopPropagation();

      const now = performance.now();
      const dt = now - lastEventTs;
      lastEventTs = now;

      // 1. Trackpad pinch-to-zoom (macOS Chromium sets ctrlKey=true) or explicit Cmd/Ctrl + wheel zoom
      if (e.ctrlKey || e.metaKey) {
        gestureKind = null;
        const clamped = Math.max(-80, Math.min(80, e.deltaY));
        zoomAtCursor(e.clientX, e.clientY, Math.exp(-clamped * 0.01));
        return;
      }

      // Reset latched gesture if idle for > 160ms
      if (dt > 160) {
        gestureKind = null;
      }

      // 2. Classify gesture on the first event of a stream (and allow upgrade to trackpad-pan if horizontal delta appears)
      const wheelDeltaY = (e as unknown as { wheelDeltaY?: number }).wheelDeltaY ?? 0;
      const wheelDeltaX = (e as unknown as { wheelDeltaX?: number }).wheelDeltaX ?? 0;

      if (Math.abs(e.deltaX) > 0 || Math.abs(wheelDeltaX) > 0) {
        gestureKind = 'trackpad-pan';
      } else if (!gestureKind) {
        const isLineOrPageMode = e.deltaMode !== 0;
        const isDiscreteMouseDetent =
          e.deltaX === 0 &&
          wheelDeltaY !== 0 &&
          Math.abs(wheelDeltaY) >= 120 &&
          wheelDeltaY % 120 === 0;
        const isLargePureVerticalJump =
          e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY);

        if (isLineOrPageMode || isDiscreteMouseDetent || isLargePureVerticalJump) {
          gestureKind = 'mouse-zoom';
        } else {
          gestureKind = 'trackpad-pan';
        }
      }

      // 3. Execute matched gesture smoothly
      if (gestureKind === 'mouse-zoom') {
        const normalizedDelta =
          e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
        const clamped = Math.max(-180, Math.min(180, normalizedDelta));
        zoomAtCursor(e.clientX, e.clientY, Math.exp(-clamped * 0.0022));
      } else {
        const vp = getViewport();
        void setViewport({
          x: vp.x - e.deltaX * 1.15,
          y: vp.y - e.deltaY * 1.15,
          zoom: vp.zoom,
        });
      }
    };

    container.addEventListener('wheel', onWheel, { passive: false, capture: true });
    return () => container.removeEventListener('wheel', onWheel, { capture: true });
  }, [getViewport, setViewport, hasCanvas]);

  // Smart default expansion:
  // - Panorama root: expand Root -> Agents -> top 4 projects per agent (crisp, readable overview!)
  // - Focused project/collection: expand Project -> top 2 sessions -> visual artifacts with thumbnails!
  useEffect(() => {
    if (!effectiveRoot) return;
    const init = new Set<string>([effectiveRoot.id]);
    if (effectiveRoot.nodeType === 'root') {
      for (const c1 of effectiveRoot.children.slice(0, 4)) {
        init.add(c1.id);
        if (c1.nodeType === 'collection' || c1.nodeType === 'folder') {
          for (const sub of c1.children.slice(0, 3)) init.add(sub.id);
        }
      }
    } else {
      // Focused on a specific project or agent branch: open its top sessions so charts/artifacts shine!
      for (const child of effectiveRoot.children.slice(0, 2)) {
        init.add(child.id);
      }
    }
    setExpandedIds(init);
    setPageLimits({});
    const t = setTimeout(() => {
      void fitView({ padding: 0.14, maxZoom: 1.05, duration: 320 });
    }, 90);
    return () => clearTimeout(t);
  }, [effectiveRoot?.id, fitView]);

  // Auto-expand ancestor path when selectedArtifactId changes (e.g. from Cmd+K search)
  useEffect(() => {
    if (!effectiveRoot || !selectedArtifactId) return;
    const ancestors: string[] = [];
    const locate = (cur: TreeNodeDTO, trail: string[]): boolean => {
      if (cur.nodeType === 'artifact' && cur.refId === selectedArtifactId) {
        ancestors.push(...trail);
        setActiveNodeId(cur.id);
        return true;
      }
      for (const ch of cur.children) {
        if (locate(ch, [...trail, cur.id])) return true;
      }
      return false;
    };
    if (locate(effectiveRoot, [])) {
      setExpandedIds((prev) => {
        const next = new Set(prev);
        for (const id of ancestors) next.add(id);
        return next;
      });
      return;
    }

    // If the selected artifact lives behind a backend session overflow node inside effectiveRoot, load it on demand
    if (onLoadOverflow && selectedArtifactSessionIds && selectedArtifactSessionIds.length > 0) {
      const sessSet = new Set(selectedArtifactSessionIds);
      const findSessionOverflow = (
        cur: TreeNodeDTO,
        trail: string[]
      ): { sessNode: TreeNodeDTO; ovNode: TreeNodeDTO; trail: string[] } | null => {
        if (cur.nodeType === 'session' && cur.refId && sessSet.has(cur.refId)) {
          const ov = cur.children.find((c) => c.nodeType === 'overflow' && c.overflow);
          if (ov) return { sessNode: cur, ovNode: ov, trail };
        }
        for (const ch of cur.children) {
          const hit = findSessionOverflow(ch, [...trail, cur.id]);
          if (hit) return hit;
        }
        return null;
      };
      const match = findSessionOverflow(effectiveRoot, []);
      if (match && match.ovNode.overflow) {
        const attemptKey = `${selectedArtifactId}::${match.ovNode.id}::${match.ovNode.overflow.offset}`;
        if (!autoExpandAttemptsRef.current.has(attemptKey)) {
          autoExpandAttemptsRef.current.add(attemptKey);
          setExpandedIds((prev) => {
            const next = new Set(prev);
            for (const id of match.trail) next.add(id);
            next.add(match.sessNode.id);
            return next;
          });
          setPageLimits((prev) => ({
            ...prev,
            [match.sessNode.id]: Math.max(prev[match.sessNode.id] ?? 8, match.sessNode.children.length + 36),
          }));
          void onLoadOverflow(match.sessNode.id, match.ovNode);
        }
      }
    }
  }, [effectiveRoot, selectedArtifactId, selectedArtifactSessionIds, onLoadOverflow]);

  const { nodes: computedNodes, edges: computedEdges } = useMemo(() => {
    if (!effectiveRoot) return { nodes: [], edges: [] };
    return layoutTreeToFlow(effectiveRoot, expandedIds, pageLimits, selectedArtifactId, activeNodeId, loadingOverflowIds, {
      onToggleExpand: (nodeId) => {
        setExpandedIds((prev) => {
          const next = new Set(prev);
          if (next.has(nodeId)) next.delete(nodeId);
          else next.add(nodeId);
          return next;
        });
      },
      onExpandMoreChildren: (parentId) => {
        setPageLimits((prev) => ({
          ...prev,
          [parentId]: (prev[parentId] ?? 8) + 12,
        }));
      },
      onSelectArtifact: (art, nodeId, evt) => {
        setActiveNodeId(nodeId);
        onClickArtifact(art, evt);
      },
      onContextMenuArtifact: (art, nodeId, evt) => {
        setActiveNodeId(nodeId);
        onContextMenuArtifact(art, evt);
      },
      onHoverArtifact,
      onSelectContainer: (node, parentId) => {
        if (node.nodeType === 'overflow' && node.overflow && parentId && onLoadOverflow) {
          if (loadingOverflowIds.has(node.id)) return;
          setLoadingOverflowIds((prev) => {
            const next = new Set(prev);
            next.add(node.id);
            return next;
          });
          setPageLimits((prev) => ({
            ...prev,
            [parentId]: Math.max(prev[parentId] ?? 8, node.overflow!.offset + 36),
          }));
          void Promise.resolve(onLoadOverflow(parentId, node)).finally(() => {
            setLoadingOverflowIds((prev) => {
              const next = new Set(prev);
              next.delete(node.id);
              return next;
            });
          });
          return;
        }
        setActiveNodeId(node.id);
        onSelectContainer(node);
      },
    });
  }, [
    effectiveRoot,
    expandedIds,
    pageLimits,
    selectedArtifactId,
    activeNodeId,
    loadingOverflowIds,
    onLoadOverflow,
    onClickArtifact,
    onContextMenuArtifact,
    onHoverArtifact,
    onSelectContainer,
  ]);

  const [nodes, setNodes, onNodesChange] = useNodesState(computedNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(computedEdges);

  useEffect(() => {
    setNodes(computedNodes);
    setEdges(computedEdges);
  }, [computedNodes, computedEdges, setNodes, setEdges]);

  const handleExpandAllVisible = () => {
    if (!effectiveRoot) return;
    const next = new Set<string>();
    let budget = 140;
    const walk = (n: TreeNodeDTO) => {
      if (budget <= 0) return;
      next.add(n.id);
      budget--;
      for (const ch of n.children.slice(0, 12)) walk(ch);
    };
    walk(effectiveRoot);
    setExpandedIds(next);
    setTimeout(() => void fitView({ padding: 0.14, duration: 300 }), 50);
  };

  const handleCollapseAll = () => {
    if (!effectiveRoot) return;
    setExpandedIds(new Set([effectiveRoot.id]));
    setTimeout(() => void fitView({ padding: 0.25, duration: 300 }), 50);
  };

  if (!effectiveRoot || effectiveRoot.children.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-[var(--text-secondary)]">
        <Sparkles className="h-10 w-10 text-indigo-400/60" />
        <p className="text-sm font-medium">当前筛选条件下暂无树节点</p>
        <p className="text-xs text-[var(--text-muted)]">可点击右上角「同步」采集本地 Agent，或放宽左侧筛选条件</p>
      </div>
    );
  }

  return (
    <div ref={canvasWrapRef} className="relative h-full w-full">
      {/* Floating Canvas Toolbar */}
      <div className="absolute left-3 top-3 z-10 flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 px-2 py-1.5 text-xs shadow-lg backdrop-blur-md">
        {focusedRootNode && (
          <button
            onClick={onResetFocus}
            className="rounded-lg bg-indigo-100 px-2.5 py-1 font-semibold text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-500/20 dark:text-indigo-300 dark:hover:bg-indigo-500/30"
          >
            ← 返回全景树
          </button>
        )}
        <button
          onClick={handleExpandAllVisible}
          className="rounded-lg px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          展开分支
        </button>
        <button
          onClick={handleCollapseAll}
          className="rounded-lg px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          全部收起
        </button>
        <button
          onClick={() => void fitView({ padding: 0.16, duration: 300 })}
          className="rounded-lg px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
        >
          适配画布
        </button>
        <span className="ml-1 border-l border-[var(--border-subtle)] pl-2 text-[11px] text-[var(--text-muted)]">
          {nodes.length} 节点
        </span>
      </div>

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        fitView
        minZoom={0.18}
        maxZoom={1.8}
        panOnScroll={false}
        panOnDrag={true}
        zoomOnScroll={false}
        zoomOnPinch={false}
        zoomOnDoubleClick={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={22} size={1} color="rgba(100,116,139,0.22)" />
        <Controls position="bottom-left" />
        <MiniMap
          position="bottom-right"
          pannable
          zoomable
          nodeColor={(n) => {
            const d = n.data as AtlasFlowNodeData | undefined;
            const ag = d?.treeNode?.agentType;
            return ag ? AGENT_META[ag].color : '#6366f1';
          }}
        />
      </ReactFlow>
    </div>
  );
}

export function TreeCanvas(props: TreeCanvasProps) {
  return (
    <ReactFlowProvider>
      <TreeCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
