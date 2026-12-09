import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Code2,
  Eye,
  File,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  Star,
} from 'lucide-react';
import type {
  AgentType,
  ArtifactCategory,
  ArtifactRecord,
  ArtifactRole,
  ArtifactStatus,
  ArtifactWithContext,
  DeliveryBatchDTO,
  TreeNodeDTO,
} from '@agent-atlas/core';
import { AGENT_META, canShowThumb, formatDateTime, thumbUrl } from '../utils/format';
import { OriginalChatActions } from './OriginalChatActions';

interface Props {
  project: TreeNodeDTO | null;
  agentFilter: AgentType | 'all';
  enabledAgents: AgentType[];
  selectedCategories: ArtifactCategory[];
  selectedRoles: ArtifactRole[];
  statusFilter: 'all' | ArtifactStatus | 'missing';
  refreshKey: unknown;
  selectedArtifactId: string | null;
  onSelectArtifact: (id: string, sessionId: string | null) => void;
  onClearProject: () => void;
  onResetFilters: () => void;
  onHoverArtifact: (id: string | null) => void;
  onContextMenuArtifact: (artifact: ArtifactWithContext, evt: React.MouseEvent) => void;
  onToggleStar: (artifact: ArtifactWithContext) => void;
  onQuickLook: (id: string) => void;
}

function BatchFileThumb({ artifact }: { artifact: ArtifactRecord }) {
  const [imgErr, setImgErr] = useState(false);

  useEffect(() => {
    setImgErr(false);
  }, [artifact.id, artifact.mtimeMs]);

  if (!artifact.existsOnDisk) {
    return (
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-500">
        <FolderOpen className="h-4 w-4" />
      </div>
    );
  }

  if (canShowThumb(artifact.category, artifact.ext) && !imgErr) {
    return (
      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
        <img
          src={thumbUrl(artifact.id, artifact.mtimeMs)}
          alt={artifact.fileName}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setImgErr(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  const iconCls = 'h-4 w-4';
  let icon = <File className={`${iconCls} text-slate-500 dark:text-slate-400`} />;
  if (artifact.category === 'image') icon = <ImageIcon className={`${iconCls} text-pink-500`} />;
  else if (artifact.category === 'document') icon = <FileText className={`${iconCls} text-indigo-500`} />;
  else if (artifact.category === 'data') icon = <FileSpreadsheet className={`${iconCls} text-emerald-500`} />;
  else if (artifact.category === 'citation') icon = <BookOpen className={`${iconCls} text-amber-500`} />;
  else if (artifact.category === 'code') icon = <Code2 className={`${iconCls} text-sky-500`} />;

  return (
    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/80">
      {icon}
    </div>
  );
}

function toArtifactWithContext(
  batch: DeliveryBatchDTO,
  entry: DeliveryBatchDTO['files'][number]
): ArtifactWithContext {
  return {
    ...entry.artifact,
    agents: [batch.agentType],
    sessionCount: batch.sessionId ? 1 : 0,
    latestEventType: batch.source === 'manifest' ? 'created' : 'referenced',
    latestConfidence: batch.source === 'manifest' ? 1 : 0.85,
    latestPrompt: batch.title,
    latestSessionId: batch.sessionId,
    latestSessionTitle: batch.sessionTitle,
    latestOccurredAtMs: batch.generatedAtMs,
  };
}

export function DeliveryBatchesView({
  project,
  enabledAgents,
  agentFilter,
  selectedCategories,
  selectedRoles,
  statusFilter,
  refreshKey,
  selectedArtifactId,
  onSelectArtifact,
  onClearProject,
  onResetFilters,
  onHoverArtifact,
  onContextMenuArtifact,
  onToggleStar,
  onQuickLook,
}: Props) {
  const [batches, setBatches] = useState<DeliveryBatchDTO[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);

  const projectId = project?.id.startsWith('proj_') ? project.refId : undefined;
  const projectKey = project?.project?.key;

  useEffect(() => {
    let cancelled = false;
    setRefreshing(true);
    setError(false);
    void window.atlasApi
      .listDeliveryBatches({ projectId, projectKey, agentFilter, enabledAgents })
      .then((result) => {
        if (!cancelled) setBatches(result);
      })
      .catch(() => {
        if (!cancelled) {
          setError(true);
          setBatches([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setInitialLoading(false);
          setRefreshing(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, projectKey, agentFilter, enabledAgents, refreshKey]);

  const needle = query.trim().toLocaleLowerCase();

  const { filtered, totalRawFiles, visibleFilesCount } = useMemo(() => {
    let rawFiles = 0;
    let shownFiles = 0;
    const categorySet = new Set(selectedCategories);
    const roleSet = new Set(selectedRoles);

    const out: Array<DeliveryBatchDTO & { totalFileCount: number }> = [];
    for (const batch of batches) {
      rawFiles += batch.files.length;
      const matchingFiles = batch.files.filter(({ artifact, role }) => {
        if (!categorySet.has(artifact.category)) return false;
        if (!roleSet.has(role)) return false;
        if (statusFilter === 'missing') {
          if (artifact.existsOnDisk) return false;
        } else if (statusFilter !== 'all') {
          if (artifact.statusFlag !== statusFilter) return false;
        }
        return true;
      });
      if (matchingFiles.length === 0) continue;

      if (needle) {
        const haystacks = [
          batch.title,
          batch.projectName,
          batch.sessionTitle,
          ...matchingFiles.map((file) => file.artifact.fileName),
          ...matchingFiles.map((file) => file.purpose),
        ];
        if (!haystacks.some((text) => text.toLocaleLowerCase().includes(needle))) continue;
      }

      shownFiles += matchingFiles.length;
      out.push({
        ...batch,
        files: matchingFiles,
        totalFileCount: batch.files.length,
      });
    }

    return { filtered: out, totalRawFiles: rawFiles, visibleFilesCount: shownFiles };
  }, [batches, selectedCategories, selectedRoles, statusFilter, needle]);

  const hiddenBySidebarCount = !needle ? Math.max(0, totalRawFiles - visibleFilesCount) : 0;
  const sidebarExcludesAllBatchRoles =
    !selectedRoles.includes('deliverable') && !selectedRoles.includes('support');
  const active = filtered.find((batch) => batch.id === activeId) ?? filtered[0];

  return (
    <section aria-label="交付批次" className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          <Package className="h-4 w-4 text-indigo-500" />
          <span>{project?.label || '所有项目'} · 交付批次</span>
          <span className="rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
            {filtered.length} 批次 · {visibleFilesCount} 附件
          </span>
          {refreshing && !initialLoading && (
            <span className="inline-flex items-center gap-1 text-[11px] font-normal text-[var(--text-muted)]">
              <RefreshCw className="h-3 w-3 animate-spin" />
            </span>
          )}
          {project && (
            <button
              type="button"
              className="ml-1 text-xs font-normal text-indigo-600 hover:underline dark:text-indigo-400"
              onClick={onClearProject}
            >
              显示所有项目
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hiddenBySidebarCount > 0 && (
            <button
              type="button"
              onClick={onResetFilters}
              title="将左侧筛选切换为全类型与正式+配套材料，显示所有交付附件"
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
            >
              <RotateCcw className="h-3 w-3" />
              左侧筛选隐藏了 {hiddenBySidebarCount} 项 · 显示全部
            </button>
          )}
          <label className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs">
            <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              aria-label="筛选交付批次"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索批次、项目或文件"
              className="w-40 bg-transparent outline-none"
            />
          </label>
        </div>
      </header>

      {initialLoading && (
        <p role="status" className="p-5 text-sm text-[var(--text-secondary)]">
          正在读取交付批次…
        </p>
      )}

      {!initialLoading && !active && (
        <div role="status" className="flex flex-col items-start gap-2.5 p-6 text-sm text-[var(--text-secondary)]">
          <p>
            {error
              ? '读取交付批次失败。重新同步后可以重试。'
              : needle
                ? '没有符合搜索条件的批次。'
                : batches.length > 0 && sidebarExcludesAllBatchRoles
                  ? '当前左侧「文件用途」未勾选「正式交付」或「配套材料」（交付批次仅汇总正式与随附交付）。'
                  : batches.length > 0
                    ? '当前左侧筛选条件下没有匹配的交付附件。'
                    : '这里还没有交付批次。同步后会显示交付清单和 Codex 最终回复中的附件。'}
          </p>
          {batches.length > 0 && !needle && (
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
            >
              <RotateCcw className="h-3.5 w-3.5" /> 重置左侧筛选以显示全部交付
            </button>
          )}
        </div>
      )}

      {!initialLoading && active && (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(190px,30%)_minmax(0,1fr)]">
          <nav
            aria-label="选择交付批次"
            className="overflow-auto border-r border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
          >
            {filtered.map((batch) => {
              const agMeta = AGENT_META[batch.agentType];
              const isActive = active.id === batch.id;
              return (
                <button
                  key={batch.id}
                  type="button"
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => setActiveId(batch.id)}
                  className={`mb-1 block w-full rounded-lg px-3 py-2 text-left hover:bg-[var(--bg-elevated)] ${
                    isActive ? 'bg-[var(--bg-elevated)] ring-1 ring-inset ring-indigo-500/45' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-xs font-semibold" title={batch.title}>
                      {batch.title}
                    </span>
                    <span
                      className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-semibold ${agMeta.bg} ${agMeta.text}`}
                    >
                      {agMeta.short}
                    </span>
                  </div>
                  <span className="mt-1 block truncate text-[11px] text-[var(--text-secondary)]">
                    {batch.projectName}
                  </span>
                  <span className="mt-1 block text-[10px] text-[var(--text-muted)]">
                    {formatDateTime(batch.generatedAtMs)} · {batch.files.length}
                    {batch.files.length < batch.totalFileCount ? `/${batch.totalFileCount}` : ''} 个附件
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="overflow-auto px-5 py-5">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="break-words text-base font-semibold">{active.title}</h2>
                <p className="mt-1 text-xs text-[var(--text-secondary)]" title={active.manifestPath}>
                  {active.source === 'manifest' ? '交付清单' : 'Codex 最终回复'} · {formatDateTime(active.generatedAtMs)}
                  {active.files.length < active.totalFileCount &&
                    ` · 当前筛选显示 ${active.files.length}/${active.totalFileCount} 个附件`}
                </p>
              </div>
              <div className="text-xs">
                {active.canOpenChat && active.sessionId ? (
                  <OriginalChatActions key={active.sessionId} sessionId={active.sessionId} />
                ) : active.sessionId ? (
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${AGENT_META[active.agentType].bg} ${AGENT_META[active.agentType].text}`}
                  >
                    已关联 {AGENT_META[active.agentType].label} 会话
                  </span>
                ) : (
                  <span className="text-[var(--text-secondary)]" title={active.claimedThreadId}>
                    原聊天待关联
                  </span>
                )}
              </div>
            </div>

            {active.sessionTitle && (
              <p className="mb-3 truncate text-xs text-[var(--text-secondary)]">{active.sessionTitle}</p>
            )}

            <ul className="space-y-1.5">
              {active.files.map((entry) => {
                const { artifact, role, purpose, changedSinceIndexed } = entry;
                const isSelected = selectedArtifactId === artifact.id;
                const isFinal = artifact.statusFlag === 'final';
                const ctxArtifact = toArtifactWithContext(active, entry);

                return (
                  <li key={artifact.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      aria-pressed={isSelected}
                      onMouseEnter={() => onHoverArtifact(artifact.id)}
                      onMouseLeave={() => onHoverArtifact(null)}
                      onClick={() => onSelectArtifact(artifact.id, active.sessionId)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          onSelectArtifact(artifact.id, active.sessionId);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        onContextMenuArtifact(ctxArtifact, e);
                      }}
                      className={`group flex w-full cursor-pointer items-center gap-3 rounded-xl border p-2.5 text-left text-xs hover:bg-[var(--bg-elevated)] ${
                        isSelected
                          ? 'border-indigo-500/70 bg-indigo-500/5 ring-1 ring-inset ring-indigo-500/30'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-panel)]/40'
                      }`}
                    >
                      <BatchFileThumb artifact={artifact} />

                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span title={artifact.canonicalPath} className="truncate font-medium">
                            {artifact.fileName}
                          </span>
                          {isFinal && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />}
                        </span>
                        {purpose && (
                          <span className="mt-0.5 block break-words text-[11px] text-[var(--text-secondary)]">
                            {purpose}
                          </span>
                        )}
                      </span>

                      <div className="flex shrink-0 items-center gap-2">
                        <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                          {artifact.existsOnDisk && (
                            <button
                              type="button"
                              title={window.atlasApi.platform === 'win32' ? '系统预览（空格）' : 'Quick Look 预览（空格）'}
                              onClick={(e) => {
                                e.stopPropagation();
                                onQuickLook(artifact.id);
                              }}
                              className="rounded-md p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-indigo-500"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            title={isFinal ? '取消终稿星标' : '标记为终稿 ★'}
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleStar(ctxArtifact);
                            }}
                            className={`rounded-md p-1 hover:bg-[var(--bg-canvas)] ${
                              isFinal
                                ? 'text-amber-400'
                                : 'text-[var(--text-secondary)] hover:text-amber-400'
                            }`}
                          >
                            <Star className={`h-3.5 w-3.5 ${isFinal ? 'fill-amber-400' : ''}`} />
                          </button>
                        </div>

                        <span className="text-right text-[10px] text-[var(--text-secondary)]">
                          <span className="block">
                            {role === 'support' ? '随附材料' : '正式成果'}
                            {!artifact.existsOnDisk && (
                              <span className="ml-1 inline-flex items-center gap-0.5 text-rose-500">
                                <AlertTriangle className="h-2.5 w-2.5" /> 失联
                              </span>
                            )}
                          </span>
                          {changedSinceIndexed && (
                            <span className="block text-amber-700 dark:text-amber-400">登记后有变动</span>
                          )}
                        </span>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
