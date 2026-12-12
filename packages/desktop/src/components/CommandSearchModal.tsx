import React, { useEffect, useRef, useState } from 'react';
import { Filter, Search, Star, X } from 'lucide-react';
import type { AgentType, ArtifactCategory, SearchResultDTO } from '@agent-atlas/core';
import {
  AGENT_META,
  CATEGORY_LABELS,
  ROLE_META,
  canShowThumb,
  formatDateTime,
  formatRelativeTime,
  getArtifactDisplayTimeMs,
  thumbUrl,
} from '../utils/format';

interface CommandSearchModalProps {
  open: boolean;
  enabledAgents?: AgentType[];
  onClose: () => void;
  onPickArtifact: (artifactId: string) => void;
}

const SEARCH_CATEGORIES: Array<{ key: ArtifactCategory; label: string }> = [
  { key: 'image', label: '图表/图片' },
  { key: 'document', label: '文档/PDF' },
  { key: 'data', label: '数据/表格' },
  { key: 'citation', label: '文献引用' },
  { key: 'code', label: '脚本代码' },
  { key: 'other', label: '其他' },
];

export function CommandSearchModal({ open, enabledAgents, onClose, onPickArtifact }: CommandSearchModalProps) {
  const [query, setQuery] = useState('');
  const [selectedCategories, setSelectedCategories] = useState<ArtifactCategory[]>([]);
  const [producedOnly, setProducedOnly] = useState(true);
  const [results, setResults] = useState<SearchResultDTO[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTimeout(() => inputRef.current?.focus(), 30);
  }, [open]);

  const toggleCategory = (cat: ArtifactCategory) => {
    setSelectedCategories((prev) => (prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]));
  };

  useEffect(() => {
    if (!open) return;
    const hasFilter = selectedCategories.length > 0;
    if (!query.trim() && !hasFilter) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void window.atlasApi
        .searchArtifacts(query, {
          limit: 50,
          categories: hasFilter ? selectedCategories : undefined,
          roles: producedOnly ? ['deliverable'] : undefined,
          enabledAgents,
          producedOnly,
        })
        .then((list) => {
          if (cancelled) return;
          setResults(list);
          setActiveIndex(0);
        });
    }, 100);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, selectedCategories, producedOnly, enabledAgents, open]);

  if (!open) return null;

  const isAllCategories = selectedCategories.length === 0;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(results.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && results[activeIndex]) {
      e.preventDefault();
      onPickArtifact(results[activeIndex].artifact.id);
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/65 pt-[11vh] backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3.5">
          <Search className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索任意记忆碎片：文件名、路径、曾问过 Agent 的话、对话标题、手写备注…"
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              className="rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              title="清空关键词"
            >
              清空
            </button>
          )}
          <button onClick={onClose} className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Format & Scope Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-4 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Filter className="mr-0.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <button
              onClick={() => setSelectedCategories([])}
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                isAllCategories
                  ? 'border-indigo-400 bg-indigo-100 text-indigo-800 dark:border-indigo-400/50 dark:bg-indigo-500/20 dark:text-indigo-200'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              全部格式
            </button>
            {SEARCH_CATEGORIES.map((c) => {
              const active = selectedCategories.includes(c.key);
              return (
                <button
                  key={c.key}
                  onClick={() => toggleCategory(c.key)}
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                    active
                      ? 'border-indigo-400 bg-indigo-100 text-indigo-800 dark:border-indigo-400/50 dark:bg-indigo-500/20 dark:text-indigo-200'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {c.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <label className="flex cursor-pointer select-none items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={producedOnly}
                onChange={(e) => setProducedOnly(e.target.checked)}
                className="h-3.5 w-3.5 accent-indigo-600"
              />
              <span>仅正式交付</span>
            </label>
            {(query.trim() || !isAllCategories) && (
              <span className="text-[10px] font-medium text-[var(--text-muted)]">
                {results.length} 条
              </span>
            )}
          </div>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {!query.trim() && isAllCategories ? (
            <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
              {enabledAgents && enabledAgents.length === 0
                ? '当前未启用任何 Agent 来源，请先在设置中勾选至少一个来源'
                : `支持跨 ${(enabledAgents && enabledAgents.length > 0 ? enabledAgents : (['antigravity', 'codex', 'workbuddy'] as AgentType[])).map((a) => AGENT_META[a].label).join(' / ')} 毫秒级中英文全文召回，或直接点上方格式胶囊按图片 / 表格 / 文档筛选`}
            </div>
          ) : results.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
              未找到匹配文件{producedOnly ? '（可尝试取消勾选“仅正式交付”扩搜配套/参考/过程文件）' : ''}
            </div>
          ) : (
            results.map((r, idx) => {
              const art = r.artifact;
              const isSel = idx === activeIndex;
              return (
                <div
                  key={art.id}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    onPickArtifact(art.id);
                    onClose();
                  }}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 transition ${
                    isSel ? 'bg-indigo-100 dark:bg-indigo-500/20' : 'hover:bg-[var(--bg-elevated)]/60'
                  }`}
                >
                  {art.existsOnDisk && canShowThumb(art.category, art.ext) ? (
                    <img
                      src={thumbUrl(art.id, art.mtimeMs)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="h-11 w-14 shrink-0 rounded-lg bg-slate-100 object-cover dark:bg-slate-900"
                    />
                  ) : (
                    <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-elevated)] text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                      {art.ext || CATEGORY_LABELS[art.category]}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-[var(--text-primary)]">{art.fileName}</span>
                      {art.statusFlag === 'final' && <Star className="h-3 w-3 shrink-0 fill-amber-400 text-amber-400" />}
                      <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--text-secondary)]">
                        {CATEGORY_LABELS[art.category]}
                      </span>
                      {!producedOnly && (
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${ROLE_META[art.role].badgeBg} ${ROLE_META[art.role].badgeText}`}
                        >
                          {ROLE_META[art.role].short}
                        </span>
                      )}
                      {art.agents.map((ag) => (
                        <span
                          key={ag}
                          className={`rounded px-1 py-0.5 text-[9px] font-semibold ${AGENT_META[ag].bg} ${AGENT_META[ag].text}`}
                        >
                          {AGENT_META[ag].short}
                        </span>
                      ))}
                    </div>
                    <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-secondary)]">{r.snippet}</div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]">
                      {art.canonicalPath}
                    </div>
                  </div>

                  <span
                    className="shrink-0 text-[10px] text-[var(--text-muted)]"
                    title={art.mtimeMs > 0 ? `文件修改时间：${formatDateTime(art.mtimeMs)}` : undefined}
                  >
                    {formatRelativeTime(getArtifactDisplayTimeMs(art))}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
