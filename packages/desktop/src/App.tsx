import React, { startTransition, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  FolderKanban,
  GitFork,
  Layers,
  LayoutGrid,
  Moon,
  Network,
  Package,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  Trash2,
} from 'lucide-react';
import type {
  AgentType,
  ArtifactCategory,
  ArtifactRole,
  ArtifactWithContext,
  CollectionRecord,
  OverviewStatsDTO,
  SyncProgressEvent,
  TreeFilterOptions,
  TreeMode,
  TreeNodeDTO,
} from '@agent-atlas/core';
import type { AtlasSettings } from '../electron/ipc-types';
import { ArtifactActionMenu, type ArtifactActionMenuState } from './components/ArtifactActionMenu';
import { AddToCollectionModal, ExportBundleModal } from './components/CollectionModals';
import { CommandSearchModal } from './components/CommandSearchModal';
import { OutlineGalleryView } from './components/OutlineGalleryView';
import { DeliveryBatchesView } from './components/DeliveryBatchesView';
import { ProvenanceDrawer } from './components/ProvenanceDrawer';
import { ResizeHandle } from './components/ResizeHandle';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { TreeCanvas } from './components/TreeCanvas';
import { AGENT_META, ROLE_META, formatRelativeTime } from './utils/format';

const DELIVERABLE_CATS: ArtifactCategory[] = ['image', 'document', 'data', 'citation'];
const ALL_CATS: ArtifactCategory[] = ['image', 'document', 'data', 'citation', 'code', 'other'];
const ALL_ROLES: ArtifactRole[] = ['deliverable', 'support', 'reference', 'process', 'unknown'];

const INITIAL_SETTINGS: AtlasSettings = {
  enabledAgents: ['antigravity', 'codex', 'workbuddy'],
  autoSyncOnStartup: true,
  backgroundWatchEnabled: true,
  watchDebounceSec: 12,
  theme: (() => {
    try {
      const saved = localStorage.getItem('atlas_dark_mode');
      return saved === 'false' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  })(),
  defaultLayoutView: 'canvas',
  defaultTreeMode: 'agent',
  defaultMergeMultiFormat: true,
  autoRevealOutlineSession: true,
  limitSessionsPerProject: 28,
};

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = Number(localStorage.getItem(key));
    if (Number.isFinite(raw) && raw >= min && raw <= max) return Math.round(raw);
  } catch {
    // ignore
  }
  return fallback;
}

export function App() {
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readStoredWidth('atlas_sidebar_w', 256, 210, 420));
  const [outlineWidth, setOutlineWidth] = useState<number>(() => readStoredWidth('atlas_outline_w', 272, 180, 480));
  const [drawerWidth, setDrawerWidth] = useState<number>(() => readStoredWidth('atlas_drawer_w', 450, 320, 760));

  useEffect(() => {
    try {
      localStorage.setItem('atlas_sidebar_w', String(sidebarWidth));
    } catch {
      // ignore
    }
  }, [sidebarWidth]);

  useEffect(() => {
    try {
      localStorage.setItem('atlas_outline_w', String(outlineWidth));
    } catch {
      // ignore
    }
  }, [outlineWidth]);

  useEffect(() => {
    try {
      localStorage.setItem('atlas_drawer_w', String(drawerWidth));
    } catch {
      // ignore
    }
  }, [drawerWidth]);

  const [settings, setSettings] = useState<AtlasSettings>(INITIAL_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('agents');
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : true
  );
  const darkMode = settings.theme === 'system' ? systemDark : settings.theme === 'dark';

  const [treeMode, setTreeMode] = useState<TreeMode>('agent');
  const [layoutView, setLayoutView] = useState<'canvas' | 'gallery' | 'deliveries'>('canvas');
  const [mergeMultiFormat, setMergeMultiFormat] = useState<boolean>(true);

  const [agentFilter, setAgentFilter] = useState<AgentType | 'all'>('all');
  const [selectedCategories, setSelectedCategories] = useState<ArtifactCategory[]>(DELIVERABLE_CATS);
  const [selectedRoles, setSelectedRoles] = useState<ArtifactRole[]>(['deliverable']);
  const [statusFilter, setStatusFilter] = useState<'all' | 'final' | 'candidate' | 'missing'>('all');
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>('');
  const [projectSortBy, setProjectSortBy] = useState<'count' | 'recent' | 'name'>('count');

  const toggleCategory = (cat: ArtifactCategory) => {
    setSelectedCategories((prev) => (prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]));
  };

  const toggleRole = (role: ArtifactRole) => {
    setSelectedRoles((prev) => (prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]));
  };

  const isDeliverablePreset =
    selectedCategories.length === DELIVERABLE_CATS.length &&
    DELIVERABLE_CATS.every((c) => selectedCategories.includes(c));
  const isAllPreset = selectedCategories.length === ALL_CATS.length;
  const isDeliverableRoleOnly = selectedRoles.length === 1 && selectedRoles[0] === 'deliverable';
  const isAllRoles = selectedRoles.length === ALL_ROLES.length;

  const [stats, setStats] = useState<OverviewStatsDTO | null>(null);
  const [tree, setTree] = useState<TreeNodeDTO | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [focusedRootId, setFocusedRootId] = useState<string | null>(null);
  const [focusedRootFallback, setFocusedRootFallback] = useState<Pick<TreeNodeDTO, 'id' | 'label' | 'subtitle' | 'refId' | 'project'> | null>(null);
  const [collections, setCollections] = useState<CollectionRecord[]>([]);

  const handleFocusProject = useCallback((node: TreeNodeDTO | null) => {
    if (!node) {
      setFocusedRootId(null);
      setFocusedRootFallback(null);
    } else {
      setFocusedRootId(node.id);
      setFocusedRootFallback({ id: node.id, label: node.label, subtitle: node.subtitle, refId: node.refId, project: node.project });
    }
  }, []);

  // Clear project focus only when the user explicitly switches tree mode (Agent / Unified Project / Collection)
  useEffect(() => {
    setFocusedRootId(null);
    setFocusedRootFallback(null);
  }, [treeMode]);

  // Resolve live focused project node from latest `tree` so background syncs & filter edits never kick you back to root
  const focusedRootNode = useMemo<TreeNodeDTO | null>(() => {
    if (!focusedRootId || !tree) return null;
    const findNode = (n: TreeNodeDTO): TreeNodeDTO | null => {
      if (n.id === focusedRootId) return n;
      for (const ch of n.children) {
        const hit = findNode(ch);
        if (hit) return hit;
      }
      return null;
    };
    const found = findNode(tree);
    if (found) return found;
    // Keep user anchored on the focused project (empty state) even if temporary filter yields 0 files
    if (focusedRootFallback && focusedRootFallback.id === focusedRootId) {
      return {
        ...focusedRootFallback,
        nodeType: 'project',
        stats: { sessions: 0, artifacts: 0, deliverables: 0 },
        children: [],
      };
    }
    return null;
  }, [focusedRootId, focusedRootFallback, tree]);

  // Defer heavy main-stage tree/gallery re-renders so sidebar project highlight updates instantaneously on click
  const deferredStageTree = useDeferredValue(focusedRootNode ?? tree);
  const deferredFocusedRootNode = useDeferredValue(focusedRootNode);

  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [selectedDelivery, setSelectedDelivery] = useState<{artifactId: string; sessionId: string | null} | null>(null);
  const [selectedArtifactSessions, setSelectedArtifactSessions] = useState<{
    artifactId: string;
    sessionIds: string[];
  }>({ artifactId: '', sessionIds: [] });
  const [actionMenu, setActionMenu] = useState<ArtifactActionMenuState | null>(null);
  const hoveredArtifactIdRef = useRef<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  const handleHoverArtifact = useCallback((id: string | null) => {
    hoveredArtifactIdRef.current = id;
  }, []);

  const handleProvenanceLoaded = useCallback((artifactId: string, sessionIds: string[]) => {
    setSelectedArtifactSessions((prev) => {
      if (
        prev.artifactId === artifactId &&
        prev.sessionIds.length === sessionIds.length &&
        prev.sessionIds.every((id, idx) => id === sessionIds[idx])
      ) {
        return prev;
      }
      return { artifactId, sessionIds };
    });
  }, []);

  const [syncProgress, setSyncProgress] = useState<SyncProgressEvent | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [addToColArtifactId, setAddToColArtifactId] = useState<string | null>(null);
  const [exportingCollection, setExportingCollection] = useState<CollectionRecord | null>(null);
  const [newColName, setNewColName] = useState('');
  const [projectSearch, setProjectSearch] = useState('');

  // Listen to macOS system appearance when theme is 'system'
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Apply resolved dark class on root html and persist quick-boot hint
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('atlas_dark_mode', String(darkMode));
    } catch {
      // ignore
    }
  }, [darkMode]);

  const handleUpdateSettings = useCallback(async (patch: Partial<AtlasSettings>) => {
    // Optimistic immediate UI update so toggles/buttons respond in <1ms without waiting for IPC roundtrip
    setSettings((prev) => ({ ...prev, ...patch }));
    if (patch.defaultMergeMultiFormat !== undefined) {
      setMergeMultiFormat(patch.defaultMergeMultiFormat);
    }
    try {
      const saved = await window.atlasApi.updateSettings(patch);
      setSettings((prev) => {
        // Preserve array reference if enabledAgents contents didn't change
        const sameAgents =
          prev.enabledAgents.length === saved.enabledAgents.length &&
          prev.enabledAgents.every((a, i) => a === saved.enabledAgents[i]);
        return sameAgents ? { ...saved, enabledAgents: prev.enabledAgents } : saved;
      });
    } catch {
      // ignore
    }
  }, []);

  const enabledAgentsKey = settings.enabledAgents.join(',');
  const stableEnabledAgents = useMemo<AgentType[]>(
    () => (enabledAgentsKey ? (enabledAgentsKey.split(',') as AgentType[]) : []),
    [enabledAgentsKey]
  );

  // Ensure active agentFilter stays valid if user disables that agent in Settings
  useEffect(() => {
    if (agentFilter !== 'all' && !stableEnabledAgents.includes(agentFilter)) {
      setAgentFilter('all');
    }
  }, [agentFilter, stableEnabledAgents]);

  const openSettings = useCallback((tab: SettingsTab = 'agents') => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  }, []);

  const handleResetPanelWidths = useCallback(() => {
    setSidebarWidth(256);
    setOutlineWidth(272);
    setDrawerWidth(450);
  }, []);

  const currentTreeFilterOptions = useMemo<TreeFilterOptions>(
    () => ({
      mode: treeMode,
      agentFilter,
      enabledAgents: stableEnabledAgents,
      categories: selectedCategories,
      roles: selectedRoles,
      statusFilter,
      collectionId: treeMode === 'collection' && selectedCollectionId ? selectedCollectionId : undefined,
      limitSessionsPerProject: settings.limitSessionsPerProject,
    }),
    [
      treeMode,
      agentFilter,
      stableEnabledAgents,
      settings.limitSessionsPerProject,
      selectedCategories,
      selectedRoles,
      statusFilter,
      selectedCollectionId,
    ]
  );

  const loadDataSeqRef = useRef(0);
  const loadData = useCallback(async () => {
    const seq = ++loadDataSeqRef.current;
    const [nextStats, nextTree, nextCols] = await Promise.all([
      window.atlasApi.getOverviewStats(stableEnabledAgents),
      window.atlasApi.getTree(currentTreeFilterOptions),
      window.atlasApi.listCollections(),
    ]);
    if (seq !== loadDataSeqRef.current) return;
    startTransition(() => {
      setStats(nextStats);
      setTree(nextTree);
      setCollections(nextCols);
    });
  }, [stableEnabledAgents, currentTreeFilterOptions]);

  const handleLoadOverflow = useCallback(
    async (parentNodeId: string, overflowNode: TreeNodeDTO) => {
      if (!overflowNode.overflow) return;
      const seq = loadDataSeqRef.current;
      const res = await window.atlasApi.loadTreeOverflow({
        ...overflowNode.overflow,
        filter: currentTreeFilterOptions,
      });
      if (seq !== loadDataSeqRef.current) return;
      setTree((prevTree) => {
        if (!prevTree) return prevTree;
        const patchNode = (node: TreeNodeDTO): TreeNodeDTO => {
          if (node.id === parentNodeId) {
            const withoutOld = node.children.filter((c) => c.id !== overflowNode.id);
            const seenIds = new Set(withoutOld.map((c) => c.id));
            const merged = [...withoutOld];
            for (const added of res.nodes) {
              if (!seenIds.has(added.id)) {
                seenIds.add(added.id);
                merged.push(added);
              }
            }
            if (res.overflowNode) {
              merged.push(res.overflowNode);
            }
            return { ...node, children: merged };
          }
          let changed = false;
          const nextChildren = node.children.map((ch) => {
            const nextCh = patchNode(ch);
            if (nextCh !== ch) changed = true;
            return nextCh;
          });
          return changed ? { ...node, children: nextChildren } : node;
        };
        return patchNode(prevTree);
      });
    },
    [currentTreeFilterOptions]
  );

  const triggerSync = useCallback(
    async (forceFull = false, agentsOverride?: AgentType[]) => {
      if (syncing) return;
      const targetAgents = agentsOverride ?? stableEnabledAgents;
      if (targetAgents.length === 0) {
        setSyncProgress({
          phase: 'completed',
          message: '未启用任何 Agent 来源，请先在设置中勾选',
          hasChanges: false,
        });
        return;
      }
      setSyncing(true);
      try {
        await window.atlasApi.syncAll({ agents: targetAgents, forceFull });
      } catch (err) {
        setSyncProgress({
          phase: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setSyncing(false);
      }
    },
    [syncing, stableEnabledAgents]
  );

  // Load persisted settings on startup, apply launch defaults, and optionally trigger startup sync
  useEffect(() => {
    let cancelled = false;
    void window.atlasApi
      .getSettings()
      .then(async (loaded) => {
        if (cancelled) return;
        setSettings(loaded);
        setLayoutView(loaded.defaultLayoutView);
        setTreeMode(loaded.defaultTreeMode);
        setMergeMultiFormat(loaded.defaultMergeMultiFormat);
        setSettingsLoaded(true);

        if (loaded.autoSyncOnStartup && loaded.enabledAgents.length > 0) {
          setSyncing(true);
          try {
            await window.atlasApi.syncAll({ agents: loaded.enabledAgents, forceFull: false });
          } catch (err) {
            if (!cancelled) {
              setSyncProgress({
                phase: 'error',
                message: err instanceof Error ? err.message : String(err),
              });
            }
          } finally {
            if (!cancelled) setSyncing(false);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setSettingsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Query tree whenever settings/filters change (after settings are loaded)
  useEffect(() => {
    if (!settingsLoaded) return;
    void loadData();
  }, [settingsLoaded, loadData]);

  const loadDataRef = useRef(loadData);
  loadDataRef.current = loadData;

  // Subscribe to Electron IPC sync progress & native menu shortcuts
  useEffect(() => {
    const unsubProgress = window.atlasApi.onSyncProgress((ev) => {
      setSyncProgress(ev);
      if ((ev.phase === 'completed' || ev.phase === 'error') && ev.hasChanges) {
        setDataVersion((v) => v + 1);
        void loadDataRef.current();
      }
    });
    const unsubMenu = window.atlasApi.onMenuCommand((cmd) => {
      if (cmd === 'open-search') setSearchOpen(true);
      else if (cmd === 'open-settings') openSettings('agents');
      else if (cmd === 'trigger-sync') void triggerSync(false);
      else if (cmd === 'trigger-full-sync') void triggerSync(true);
      else if (cmd === 'mode-agent') setTreeMode('agent');
      else if (cmd === 'mode-project') setTreeMode('project');
      else if (cmd === 'mode-collection') setTreeMode('collection');
      else if (cmd === 'toggle-layout') {
        setLayoutView((v) => {
          if (treeMode === 'collection') return v === 'canvas' ? 'gallery' : 'canvas';
          if (v === 'gallery') return 'canvas';
          if (v === 'canvas') return 'deliveries';
          return 'gallery';
        });
      }
    });
    return () => {
      unsubProgress();
      unsubMenu();
    };
  }, [loadData, triggerSync, openSettings, treeMode]);

  // Global keyboard shortcuts (Cmd+, -> Settings, Cmd+K -> Search, Spacebar -> macOS Quick Look)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        openSettings('agents');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.code === 'Space' && !e.repeat && !target?.closest('button, a, [contenteditable=true]') && !inInput && !searchOpen && !settingsOpen) {
        const quickLookTargetId = hoveredArtifactIdRef.current ?? actionMenu?.artifact.id ?? selectedArtifactId;
        if (quickLookTargetId) {
          e.preventDefault();
          void window.atlasApi.quickLookFile(quickLookTargetId);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedArtifactId, actionMenu, searchOpen, settingsOpen, openSettings]);

  const handleClickArtifact = useCallback((artifact: ArtifactWithContext) => {
    setActionMenu(null);
    setSelectedDelivery(null);
    setSelectedArtifactId(artifact.id);
  }, []);

  const handleContextMenuArtifact = useCallback((artifact: ArtifactWithContext, evt: React.MouseEvent) => {
    setActionMenu({ artifact, x: evt.clientX, y: evt.clientY });
  }, []);

  const handleToggleStar = useCallback(
    async (artifact: ArtifactWithContext) => {
      const nextFlag = artifact.statusFlag === 'final' ? 'none' : 'final';
      await window.atlasApi.updateArtifactMeta(artifact.id, { statusFlag: nextFlag });
      setDataVersion((v) => v + 1);
      await loadData();
    },
    [loadData]
  );

  const handleResetDeliveryFilters = useCallback(() => {
    setSelectedCategories(ALL_CATS);
    setSelectedRoles(['deliverable', 'support']);
    setStatusFilter('all');
  }, []);

  const handleOpenAddToCollection = useCallback((id: string) => {
    setAddToColArtifactId(id);
  }, []);

  const handleQuickLook = useCallback((id: string) => {
    void window.atlasApi.quickLookFile(id);
  }, []);

  const handleCreateCollection = async () => {
    if (!newColName.trim()) return;
    const col = await window.atlasApi.createCollection({ name: newColName.trim() });
    await window.atlasApi.createCollectionNode({ collectionId: col.id, name: '01_正文图表' });
    await window.atlasApi.createCollectionNode({ collectionId: col.id, name: '02_数据与表格' });
    await window.atlasApi.createCollectionNode({ collectionId: col.id, name: '03_引用与补充材料' });
    setNewColName('');
    setSelectedCollectionId(col.id);
    await loadData();
  };

  const handleDeleteCollection = async (id: string) => {
    const name = collections.find((c) => c.id === id)?.name ?? '';
    if (!window.confirm('删除专题「' + name + '」及其归集记录？此操作无法撤销，磁盘原文件会保留。')) return;
    await window.atlasApi.deleteCollection(id);
    if (selectedCollectionId === id) setSelectedCollectionId('');
    await loadData();
  };

  // Top projects list for sidebar quick-focus (supports instant filtering & sorting across all projects)
  const quickProjects = useMemo(() => {
    if (!tree) return [];
    let list: TreeNodeDTO[] = [];
    if (treeMode === 'project') {
      list = [...tree.children];
    } else if (treeMode === 'agent') {
      for (const ag of tree.children) {
        for (const proj of ag.children) list.push(proj);
      }
    }
    const q = projectSearch.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (p) => p.label.toLowerCase().includes(q) || (p.subtitle ?? '').toLowerCase().includes(q)
      );
    }
    const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
    list.sort((a, b) => {
      if (projectSortBy === 'name') return collator.compare(a.label, b.label);
      if (projectSortBy === 'recent') return (b.project?.updatedAtMs ?? 0) - (a.project?.updatedAtMs ?? 0);
      return (b.stats?.deliverables ?? b.stats?.artifacts ?? 0) - (a.stats?.deliverables ?? a.stats?.artifacts ?? 0);
    });
    return list.slice(0, 35);
  }, [tree, treeMode, projectSearch, projectSortBy]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* macOS Native Inset Titlebar + Unified Toolbar */}
      <header className={`drag-region flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 pr-3 backdrop-blur-md ${window.atlasApi.platform === 'darwin' ? 'pl-[82px]' : 'pl-4'}`}>
        {/* Left: Brand & Tree Mode Switch */}
        <div className="no-drag flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-emerald-500 text-white shadow-sm">
              <GitFork className="h-3.5 w-3.5" />
            </div>
            <span className="text-[13px] font-bold tracking-tight">AgentAtlas</span>
          </div>

          <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
            <button
              onClick={() => setTreeMode('agent')}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                treeMode === 'agent'
                  ? 'bg-indigo-500 text-white shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              按 Agent 树
            </button>
            <button
              onClick={() => setTreeMode('project')}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                treeMode === 'project'
                  ? 'bg-indigo-500 text-white shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              聚合项目树
            </button>
            <button
              onClick={() => setTreeMode('collection')}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                treeMode === 'collection'
                  ? 'bg-indigo-500 text-white shadow-sm'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              文章专题 ({collections.length})
            </button>
          </div>
        </div>

        {/* Center: Cmd+K Global Search */}
        <button
          onClick={() => setSearchOpen(true)}
          className="no-drag flex w-80 items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-muted)] transition hover:border-indigo-400/50"
        >
          <span className="flex items-center gap-2 truncate">
            <Search className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
            搜索图表、Prompt、项目或备注…
          </span>
          <kbd className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px]">{window.atlasApi.platform === 'darwin' ? '⌘K' : 'Ctrl+K'}</kbd>
        </button>

        {/* Right: Layout Switch, Sync & Theme */}
        <div className="no-drag flex items-center gap-2">
          <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
            <button
              type="button"
              aria-pressed={layoutView === 'deliveries'}
              onClick={() => {
                if (treeMode === 'collection') setTreeMode('project');
                setLayoutView('deliveries');
              }}
              className={`flex items-center gap-1 rounded-md px-2 py-1 ${layoutView === 'deliveries' ? 'bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)]'}`}
            >
              <Package className="h-3.5 w-3.5" /> 交付批次
            </button>
            <button
              onClick={() => setLayoutView('canvas')}
              title="可视化树画布"
              className={`flex items-center gap-1 rounded-md px-2 py-1 ${
                layoutView === 'canvas'
                  ? 'bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <Network className="h-3.5 w-3.5" /> 树画布
            </button>
            <button
              onClick={() => setLayoutView('gallery')}
              title="大纲树 + 缩略图画廊"
              className={`flex items-center gap-1 rounded-md px-2 py-1 ${
                layoutView === 'gallery'
                  ? 'bg-[var(--bg-elevated)] font-semibold text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" /> 画廊
            </button>
          </div>

          <button
            onClick={() => void triggerSync(false)}
            disabled={syncing}
            title={syncProgress?.message ?? '增量同步 Antigravity / Codex / WorkBuddy'}
            className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px] font-medium hover:border-indigo-400/50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? '同步中…' : '同步'}
          </button>

          <button
            onClick={() => void handleUpdateSettings({ theme: darkMode ? 'light' : 'dark' })}
            className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
            title="切换深/浅色外观"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <button
            onClick={() => openSettings('agents')}
            className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            title={window.atlasApi.platform === 'darwin' ? '偏好设置 (⌘,)' : '偏好设置 (Ctrl+,)'}
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main 3-Pane Desktop Workspace */}
      <div className="flex min-h-0 flex-1">
        {/* Left Sidebar (fixed filters on top + independently scrollable Project Focus list below) */}
        <aside
          style={{ width: sidebarWidth }}
          className="flex shrink-0 flex-col overflow-hidden bg-[var(--bg-panel)]/70"
        >
          {/* Overview Metrics */}
          <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-[var(--border-subtle)] p-2.5">
            <div className="rounded-xl bg-[var(--bg-elevated)]/80 p-2 dark:bg-[var(--bg-elevated)]/60">
              <div className="text-[10px] text-[var(--text-muted)]">成果物（图/文/表/引）</div>
              <div className="mt-0.5 text-lg font-bold text-indigo-600 dark:text-indigo-400">{stats?.deliverableArtifacts ?? 0}</div>
            </div>
            <div className="rounded-xl bg-[var(--bg-elevated)]/80 p-2 dark:bg-[var(--bg-elevated)]/60">
              <div className="text-[10px] text-[var(--text-muted)]">总对话 / 终稿 ★</div>
              <div className="mt-0.5 flex items-baseline gap-1.5">
                <span className="text-lg font-bold">{stats?.totalSessions ?? 0}</span>
                <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">★{stats?.finalArtifacts ?? 0}</span>
              </div>
            </div>
          </div>

          {/* Fixed Filter Controls Section (never scrolled away when browsing projects) */}
          <div className="max-h-[60%] shrink-0 space-y-3 overflow-y-auto px-3 py-2.5">
            {/* Agent Filter */}
            {treeMode !== 'collection' && (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Agent 来源
                  </span>
                  <button
                    onClick={() => openSettings('agents')}
                    title="在设置中勾选或管理 Agent 来源"
                    className="rounded px-1.5 py-0.5 text-[10px] text-indigo-600 hover:bg-indigo-100/70 dark:text-indigo-400 dark:hover:bg-indigo-500/15"
                  >
                    管理
                  </button>
                </div>
                <div className="space-y-1">
                  <button
                    onClick={() => setAgentFilter('all')}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                      agentFilter === 'all'
                        ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]'
                    }`}
                  >
                    <span>全部已启用 ({settings.enabledAgents.length})</span>
                    <span className="text-[10px] opacity-80">{stats?.totalSessions ?? 0}</span>
                  </button>
                  {settings.enabledAgents.map((ag) => (
                    <button
                      key={ag}
                      onClick={() => setAgentFilter(ag)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                        agentFilter === ag
                          ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: AGENT_META[ag].color }} />
                        {AGENT_META[ag].label}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)]">
                        {stats?.byAgent[ag]?.deliverables ?? 0} 成果
                      </span>
                    </button>
                  ))}
                  {settings.enabledAgents.length === 0 && (
                    <button
                      onClick={() => openSettings('agents')}
                      className="w-full rounded-lg border border-dashed border-amber-400/60 bg-amber-50/70 px-2.5 py-2 text-center text-[11px] font-medium text-amber-800 hover:bg-amber-100/70 dark:bg-amber-500/10 dark:text-amber-300"
                    >
                      未勾选任何来源 · 点击前往设置
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Multi-select Category Chips with quick presets */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  产出类型 (可多选)
                </span>
                <div className="flex items-center gap-1 text-[10px]">
                  <button
                    onClick={() => setSelectedCategories(DELIVERABLE_CATS)}
                    className={`rounded px-1.5 py-0.5 transition ${
                      isDeliverablePreset
                        ? 'bg-indigo-100 font-semibold text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-300'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    核心
                  </button>
                  <button
                    onClick={() => setSelectedCategories(ALL_CATS)}
                    className={`rounded px-1.5 py-0.5 transition ${
                      isAllPreset
                        ? 'bg-indigo-100 font-semibold text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-300'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    全选
                  </button>
                  <button
                    onClick={() => setSelectedCategories([])}
                    className={`rounded px-1.5 py-0.5 transition ${
                      selectedCategories.length === 0
                        ? 'bg-indigo-100 font-semibold text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-300'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    清空
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['image', '图表'],
                    ['document', '文档/PDF'],
                    ['data', '数据表'],
                    ['citation', '文献引用'],
                    ['code', '脚本代码'],
                    ['other', '其他'],
                  ] as const
                ).map(([key, label]) => {
                  const active = selectedCategories.includes(key);
                  return (
                    <button
                      key={key}
                      onClick={() => toggleCategory(key)}
                      onDoubleClick={() => setSelectedCategories([key])}
                      title="单击多选/取消，双击仅看此类"
                      className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                        active
                          ? 'border-indigo-500/60 bg-indigo-100 font-semibold text-indigo-800 dark:border-indigo-400/70 dark:bg-indigo-500/25 dark:text-indigo-200'
                          : 'border-transparent bg-[var(--bg-elevated)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)] dark:bg-[var(--bg-elevated)]/60 dark:text-[var(--text-muted)]'
                      }`}
                    >
                      <span
                        className={`inline-block h-1.5 w-1.5 rounded-full ${
                          active ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-slate-400/50 dark:bg-slate-500/40'
                        }`}
                      />
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Multi-select Role Filter (replaces binary producedOnly toggle) */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  文件用途 (可多选)
                </span>
                <div className="flex items-center gap-1 text-[10px]">
                  <button
                    onClick={() => setSelectedRoles(['deliverable'])}
                    className={`rounded px-1.5 py-0.5 transition ${
                      isDeliverableRoleOnly
                        ? 'bg-emerald-100 font-semibold text-emerald-800 dark:bg-emerald-500/25 dark:text-emerald-300'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    仅正式
                  </button>
                  <button
                    onClick={() => setSelectedRoles(ALL_ROLES)}
                    className={`rounded px-1.5 py-0.5 transition ${
                      isAllRoles
                        ? 'bg-indigo-100 font-semibold text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-300'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    全部
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_ROLES.map((roleKey) => {
                  const active = selectedRoles.includes(roleKey);
                  const meta = ROLE_META[roleKey];
                  const count = stats?.byRole?.[roleKey] ?? 0;
                  return (
                    <button
                      key={roleKey}
                      onClick={() => toggleRole(roleKey)}
                      onDoubleClick={() => setSelectedRoles([roleKey])}
                      title={`${meta.desc}（单击多选，双击仅看此类）`}
                      className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                        active
                          ? 'border-indigo-500/60 bg-indigo-100 font-semibold text-indigo-800 dark:border-indigo-400/70 dark:bg-indigo-500/25 dark:text-indigo-200'
                          : 'border-transparent bg-[var(--bg-elevated)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)] dark:bg-[var(--bg-elevated)]/60 dark:text-[var(--text-muted)]'
                      }`}
                    >
                      <span
                        className="inline-block h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: active ? meta.dot : '#94a3b8' }}
                      />
                      <span>{meta.label}</span>
                      <span className="text-[10px] opacity-75">{count}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Status Filter */}
            <div>
              <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                状态与健康度
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  onClick={() => setStatusFilter('all')}
                  className={`rounded-lg px-2 py-1 text-[11px] font-medium ${
                    statusFilter === 'all'
                      ? 'bg-indigo-600 text-white dark:bg-indigo-500'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  }`}
                >
                  全部
                </button>
                <button
                  onClick={() => setStatusFilter('final')}
                  className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium ${
                    statusFilter === 'final'
                      ? 'bg-amber-400 font-semibold text-slate-950'
                      : 'bg-[var(--bg-elevated)] text-amber-700 dark:text-amber-400'
                  }`}
                >
                  <Star className="h-3 w-3" /> 仅终稿
                </button>
                <button
                  onClick={() => setStatusFilter('missing')}
                  className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium ${
                    statusFilter === 'missing'
                      ? 'bg-rose-600 text-white dark:bg-rose-500'
                      : 'bg-[var(--bg-elevated)] text-rose-700 dark:text-rose-400'
                  }`}
                >
                  <AlertTriangle className="h-3 w-3" /> 失联 ({stats?.missingArtifacts ?? 0})
                </button>
              </div>
            </div>
          </div>

          {/* Independently Scrollable Collection Manager OR Quick Project Focus List */}
          <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--border-subtle)] px-3 pb-2 pt-2.5">
            {treeMode === 'collection' ? (
              <>
                <div className="mb-2 flex shrink-0 items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  <span>我的文章 / 专题</span>
                </div>
                <div className="mb-2 flex shrink-0 gap-1.5">
                  <input
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleCreateCollection();
                    }}
                    placeholder="新建文章专题…"
                    className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-xs outline-none focus:border-indigo-400"
                  />
                  <button
                    onClick={() => void handleCreateCollection()}
                    className="rounded-lg bg-indigo-500 p-1.5 text-white hover:bg-indigo-400"
                    title="新建专题"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                  {collections.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-3 text-center text-[11px] text-[var(--text-muted)]">
                      创建一个文章专题，把散落在 Codex / WorkBuddy / Antigravity 中的图与附件逻辑归集在一起
                    </div>
                  ) : (
                    collections.map((col) => (
                      <div
                        key={col.id}
                        onClick={() => setSelectedCollectionId((prev) => (prev === col.id ? '' : col.id))}
                        className={`group flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-xs ${
                          selectedCollectionId === col.id
                            ? 'bg-indigo-100 font-semibold text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-300'
                            : 'hover:bg-[var(--bg-elevated)]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Layers className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                          <span className="truncate">{col.name}</span>
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            title="一键打包导出此专题"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExportingCollection(col);
                            }}
                            className="rounded p-1 text-emerald-700 hover:bg-emerald-100 dark:text-emerald-400 dark:hover:bg-emerald-500/20"
                          >
                            <Package className="h-3.5 w-3.5" />
                          </button>
                          <button
                            title="删除专题（不影响磁盘原文件）"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteCollection(col.id);
                            }}
                            className="rounded p-1 text-[var(--text-muted)] opacity-0 hover:bg-rose-100 hover:text-rose-700 group-hover:opacity-100 dark:hover:bg-rose-500/20 dark:hover:text-rose-400"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="mb-1.5 flex shrink-0 items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  <span>项目聚焦 ({quickProjects.length})</span>
                  <div className="flex items-center gap-1">
                    {(
                      [
                        ['count', '量'],
                        ['recent', '新'],
                        ['name', '名'],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        onClick={() => setProjectSortBy(k)}
                        className={`rounded px-1 py-0.5 text-[10px] ${
                          projectSortBy === k
                            ? 'bg-indigo-100 font-semibold text-indigo-800 dark:bg-indigo-500/25 dark:text-indigo-300'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                    {focusedRootId && (
                      <button onClick={() => handleFocusProject(null)} className="ml-1 text-indigo-600 hover:underline dark:text-indigo-400">
                        重置
                      </button>
                    )}
                  </div>
                </div>
                <input
                  value={projectSearch}
                  onChange={(e) => setProjectSearch(e.target.value)}
                  placeholder="过滤项目名或目录…"
                  className="mb-1.5 w-full shrink-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] outline-none focus:border-indigo-400"
                />
                <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
                  {quickProjects.length === 0 ? (
                    <div className="py-4 text-center text-[11px] text-[var(--text-muted)]">暂无匹配项目</div>
                  ) : (
                    quickProjects.map((p) => (
                      <button
                        key={p.id}
                        onClick={() => handleFocusProject(p)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium ${
                          focusedRootId === p.id
                            ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-200'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <FolderKanban className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                          <span className="truncate">{p.label}</span>
                        </span>
                        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                          {p.stats?.deliverables ?? 0}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </div>

          {/* Bottom Sync Status Footer */}
          <div className="shrink-0 border-t border-[var(--border-subtle)] px-3 py-2 text-[10px] text-[var(--text-muted)]">
            {!syncing && (syncProgress?.phase === 'error' || (syncProgress?.failedAgents && syncProgress.failedAgents.length > 0)) ? (
              <div className="flex items-center justify-between gap-2 text-rose-600 dark:text-rose-400">
                <span className="flex min-w-0 items-center gap-1.5" title={syncProgress?.message}>
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span className="truncate">{syncProgress?.message || '同步失败'}</span>
                </span>
                <button
                  onClick={() => void triggerSync(false)}
                  className="shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold hover:bg-rose-500/25"
                >
                  重试
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 truncate">
                <Sparkles className="h-3 w-3 shrink-0 text-indigo-400" />
                <span className="truncate">
                  {syncing
                    ? syncProgress?.message || '正在同步本地 Agent…'
                    : stats?.lastSyncMs
                      ? `上次同步：${formatRelativeTime(stats.lastSyncMs)}`
                      : '只读本地索引就绪'}
                </span>
              </div>
            )}
          </div>
        </aside>

        {/* Left Sidebar <-> Center Resize Divider */}
        <ResizeHandle
          width={sidebarWidth}
          minWidth={210}
          maxWidth={420}
          defaultWidth={256}
          direction="grow-right"
          onChange={setSidebarWidth}
        />

        {/* Center Main Stage: Tree Canvas OR Outline+Gallery */}
        <main className="relative min-w-0 flex-1 overflow-hidden">
          {settings.enabledAgents.length === 0 && treeMode !== 'collection' ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <div className="rounded-2xl bg-[var(--bg-elevated)] p-3.5 text-indigo-500">
                <Settings className="h-6 w-6" />
              </div>
              <div className="text-sm font-semibold">当前未勾选任何 Agent 来源</div>
              <p className="max-w-sm text-xs text-[var(--text-muted)]">
                请在偏好设置中勾选至少一个本地 Agent（Antigravity / Codex / WorkBuddy）以显示项目与产出溯源。
              </p>
              <button
                onClick={() => openSettings('agents')}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                打开设置勾选 Agent 来源
              </button>
            </div>
          ) : layoutView === 'deliveries' && treeMode !== 'collection' ? (
            <DeliveryBatchesView
              project={focusedRootNode}
              agentFilter={agentFilter}
              enabledAgents={stableEnabledAgents}
              selectedCategories={selectedCategories}
              selectedRoles={selectedRoles}
              statusFilter={statusFilter}
              refreshKey={dataVersion}
              selectedArtifactId={selectedArtifactId}
              onSelectArtifact={(artifactId, sessionId) => {
                setSelectedDelivery({ artifactId, sessionId });
                setSelectedArtifactId(artifactId);
              }}
              onClearProject={() => handleFocusProject(null)}
              onResetFilters={handleResetDeliveryFilters}
              onHoverArtifact={handleHoverArtifact}
              onContextMenuArtifact={handleContextMenuArtifact}
              onToggleStar={handleToggleStar}
              onQuickLook={handleQuickLook}
            />
          ) : layoutView === 'canvas' ? (
            <TreeCanvas
              tree={tree}
              focusedRootNode={deferredFocusedRootNode}
              selectedArtifactId={selectedArtifactId}
              selectedArtifactSessionIds={
                selectedArtifactId && selectedArtifactSessions.artifactId === selectedArtifactId
                  ? selectedArtifactSessions.sessionIds
                  : undefined
              }
              onLoadOverflow={handleLoadOverflow}
              onClickArtifact={handleClickArtifact}
              onContextMenuArtifact={handleContextMenuArtifact}
              onHoverArtifact={handleHoverArtifact}
              onSelectContainer={() => {}}
              onResetFocus={() => handleFocusProject(null)}
            />
          ) : (
            <OutlineGalleryView
              tree={deferredStageTree}
              treeFilterOptions={currentTreeFilterOptions}
              dataVersion={dataVersion}
              selectedArtifactId={selectedArtifactId}
              selectedArtifactSessionIds={
                selectedArtifactId && selectedArtifactSessions.artifactId === selectedArtifactId
                  ? selectedArtifactSessions.sessionIds
                  : undefined
              }
              autoRevealOutlineSession={settings.autoRevealOutlineSession}
              mergeMultiFormat={mergeMultiFormat}
              onMergeMultiFormatChange={(next) => {
                setMergeMultiFormat(next);
                void handleUpdateSettings({ defaultMergeMultiFormat: next });
              }}
              outlineWidth={outlineWidth}
              onOutlineWidthChange={setOutlineWidth}
              canExitFocus={Boolean(focusedRootId)}
              onExitFocus={() => handleFocusProject(null)}
              onLoadOverflow={handleLoadOverflow}
              onClickArtifact={handleClickArtifact}
              onContextMenuArtifact={handleContextMenuArtifact}
              onHoverArtifact={handleHoverArtifact}
              onToggleStar={handleToggleStar}
              onAddToCollection={handleOpenAddToCollection}
              onQuickLook={handleQuickLook}
            />
          )}
        </main>

        {/* Center <-> Right Provenance Drawer Resize Divider */}
        {selectedArtifactId && (
          <ResizeHandle
            width={drawerWidth}
            minWidth={320}
            maxWidth={760}
            defaultWidth={450}
            direction="grow-left"
            onChange={setDrawerWidth}
          />
        )}

        {/* Right Slide-in Provenance Inspector */}
        <ProvenanceDrawer
          artifactId={selectedArtifactId}
          preferredSessionId={selectedDelivery?.artifactId === selectedArtifactId ? selectedDelivery?.sessionId : undefined}
          width={drawerWidth}
          onClose={() => {
            setSelectedDelivery(null);
            setSelectedArtifactId(null);
          }}
          onSelectArtifact={(id) => setSelectedArtifactId(id)}
          onArtifactUpdated={() => {
            setDataVersion((v) => v + 1);
            void loadData();
          }}
          onOpenAddToCollection={(id) => setAddToColArtifactId(id)}
          onProvenanceLoaded={handleProvenanceLoaded}
        />
      </div>

      {/* Modals */}
      <CommandSearchModal
        open={searchOpen}
        enabledAgents={settings.enabledAgents}
        onClose={() => setSearchOpen(false)}
        onPickArtifact={(id) => setSelectedArtifactId(id)}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsInitialTab}
        settings={settings}
        stats={stats}
        syncing={syncing}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={handleUpdateSettings}
        onTriggerSync={(forceFull) => triggerSync(forceFull)}
        onResetPanelWidths={handleResetPanelWidths}
      />

      <AddToCollectionModal
        artifactId={addToColArtifactId}
        collections={collections}
        onClose={() => setAddToColArtifactId(null)}
        onChanged={() => void loadData()}
      />

      {exportingCollection && (
        <ExportBundleModal
          key={exportingCollection.id}
          collection={exportingCollection}
          onClose={() => setExportingCollection(null)}
        />
      )}

      <ArtifactActionMenu
        menu={actionMenu}
        onClose={() => setActionMenu(null)}
        onInspectProvenance={(id) => setSelectedArtifactId(id)}
        onToggleStar={(art) => void handleToggleStar(art)}
        onAddToCollection={(id) => setAddToColArtifactId(id)}
      />
    </div>
  );
}
