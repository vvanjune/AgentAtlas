import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  FolderPlus,
  History,
  Star,
} from 'lucide-react';
import type { ArtifactWithContext } from '@agent-atlas/core';

export interface ArtifactActionMenuState {
  artifact: ArtifactWithContext;
  x: number;
  y: number;
}

interface ArtifactActionMenuProps {
  menu: ArtifactActionMenuState | null;
  onClose: () => void;
  onInspectProvenance: (artifactId: string) => void;
  onToggleStar: (artifact: ArtifactWithContext) => void;
  onAddToCollection: (artifactId: string) => void;
}

export function ArtifactActionMenu({
  menu,
  onClose,
  onInspectProvenance,
  onToggleStar,
  onAddToCollection,
}: ArtifactActionMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!menu) return;
    const width = menuRef.current?.offsetWidth ?? 230;
    const height = menuRef.current?.offsetHeight ?? 270;
    const pad = 12;
    const left = Math.min(Math.max(pad, menu.x), window.innerWidth - width - pad);
    const top = Math.min(Math.max(pad, menu.y), window.innerHeight - height - pad);
    setPos({ left, top });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown, true);
    };
  }, [menu, onClose]);

  if (!menu) return null;
  const { artifact } = menu;
  const exists = artifact.existsOnDisk;

  const runAndClose = (fn: () => void | Promise<unknown>) => {
    void fn();
    onClose();
  };

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-50 w-60 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)]/95 p-1.5 text-xs shadow-2xl backdrop-blur-xl"
      onClick={(e) => e.stopPropagation()}
    >
      {/* File title header */}
      <div className="mb-1 border-b border-[var(--border-subtle)] px-2.5 pb-1.5 pt-1">
        <div className="truncate font-semibold text-[var(--text-primary)]" title={artifact.fileName}>
          {artifact.fileName}
        </div>
        {!exists && (
          <div className="mt-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400">
            原路径文件已移动或缺失
          </div>
        )}
      </div>

      {/* Primary macOS file actions */}
      <button
        disabled={!exists}
        onClick={() => runAndClose(() => window.atlasApi.revealInFinder(artifact.id))}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-medium text-[var(--text-primary)] transition hover:bg-indigo-100 hover:text-indigo-900 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-200"
      >
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
        <span>在{window.atlasApi.platform === 'win32' ? '文件资源管理器' : ' Finder '}中显示</span>
      </button>

      <button
        disabled={!exists}
        onClick={() => runAndClose(() => window.atlasApi.openFileExternally(artifact.id))}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-medium text-[var(--text-primary)] transition hover:bg-indigo-100 hover:text-indigo-900 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-200"
      >
        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span>用默认应用打开</span>
      </button>

      <button
        disabled={!exists}
        onClick={() => runAndClose(() => window.atlasApi.quickLookFile(artifact.id))}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-medium text-[var(--text-primary)] transition hover:bg-indigo-100 hover:text-indigo-900 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-200"
      >
        <Eye className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
        <span>{window.atlasApi.platform === 'win32' ? '用系统应用预览' : 'Quick Look 快速预览'}</span>
      </button>

      <div className="my-1 border-t border-[var(--border-subtle)]" />

      {/* Provenance & curation actions */}
      <button
        onClick={() => runAndClose(() => onInspectProvenance(artifact.id))}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-medium text-[var(--text-primary)] transition hover:bg-indigo-100 hover:text-indigo-900 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-200"
      >
        <History className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
        <span>{exists ? '查看全链路溯源详情' : '查看溯源并本机寻回'}</span>
      </button>

      <button
        onClick={() => runAndClose(() => onToggleStar(artifact))}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-medium text-[var(--text-primary)] transition hover:bg-indigo-100 hover:text-indigo-900 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-200"
      >
        <Star
          className={`h-3.5 w-3.5 shrink-0 text-amber-500 dark:text-amber-400 ${
            artifact.statusFlag === 'final' ? 'fill-current' : ''
          }`}
        />
        <span>{artifact.statusFlag === 'final' ? '取消终稿标记' : '标记为终稿 ★'}</span>
      </button>

      <button
        onClick={() => runAndClose(() => onAddToCollection(artifact.id))}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left font-medium text-[var(--text-primary)] transition hover:bg-indigo-100 hover:text-indigo-900 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-200"
      >
        <FolderPlus className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
        <span>收入文章专题…</span>
      </button>

      <button
        onClick={() => runAndClose(() => navigator.clipboard.writeText(artifact.canonicalPath))}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--text-secondary)] transition hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
      >
        <Copy className="h-3.5 w-3.5 shrink-0" />
        <span>复制文件路径</span>
      </button>
    </div>
  );
}
