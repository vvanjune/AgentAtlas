import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, FolderPlus, Package, Plus, RotateCcw, X } from 'lucide-react';
import type { CollectionNodeRecord, CollectionRecord, ExportResultDTO } from '@agent-atlas/core';

interface AddToCollectionModalProps {
  artifactId: string | null;
  collections: CollectionRecord[];
  onClose: () => void;
  onChanged: () => void;
}

export function AddToCollectionModal({
  artifactId,
  collections,
  onClose,
  onChanged,
}: AddToCollectionModalProps) {
  const [selectedColId, setSelectedColId] = useState<string>('');
  const [nodes, setNodes] = useState<CollectionNodeRecord[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string>('');
  const [newColName, setNewColName] = useState('');
  const [newNodeName, setNewNodeName] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!artifactId) return;
    if (collections.length > 0 && !selectedColId) {
      setSelectedColId(collections[0].id);
    }
  }, [artifactId, collections, selectedColId]);

  useEffect(() => {
    if (!selectedColId) {
      setNodes([]);
      return;
    }
    void window.atlasApi.listCollectionNodes(selectedColId).then((list) => {
      setNodes(list);
      setSelectedNodeId('');
    });
  }, [selectedColId]);

  if (!artifactId) return null;

  const handleQuickCreateCollection = async () => {
    if (!newColName.trim()) return;
    const col = await window.atlasApi.createCollection({ name: newColName.trim() });
    await window.atlasApi.createCollectionNode({ collectionId: col.id, name: '01_正文图表' });
    await window.atlasApi.createCollectionNode({ collectionId: col.id, name: '02_数据与表格' });
    await window.atlasApi.createCollectionNode({ collectionId: col.id, name: '03_文献与附件' });
    setNewColName('');
    setSelectedColId(col.id);
    onChanged();
  };

  const handleQuickCreateNode = async () => {
    if (!selectedColId || !newNodeName.trim()) return;
    const created = await window.atlasApi.createCollectionNode({
      collectionId: selectedColId,
      name: newNodeName.trim(),
    });
    setNodes((prev) => [...prev, created]);
    setSelectedNodeId(created.id);
    setNewNodeName('');
    onChanged();
  };

  const handleSubmit = async () => {
    if (!selectedColId) return;
    setSaving(true);
    try {
      await window.atlasApi.addCollectionItem({
        collectionId: selectedColId,
        nodeId: selectedNodeId || null,
        itemType: 'artifact',
        refId: artifactId,
        note,
      });
      onChanged();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <FolderPlus className="h-4 w-4 text-indigo-400" /> 收入文章 / 专题虚拟归集
          </h3>
          <button onClick={onClose} className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mb-3 text-[11px] text-[var(--text-muted)]">
          仅建立逻辑软引用，绝不移动原磁盘文件，放心保持原脚本路径完整。
        </p>

        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block text-[var(--text-secondary)]">选择文章专题</label>
            <select
              value={selectedColId}
              onChange={(e) => setSelectedColId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 outline-none"
            >
              <option value="">-- 请选择或下方新建专题 --</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <div className="mt-1.5 flex gap-1.5">
              <input
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="或新建专题名称（如：2026 主论文）"
                className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
              />
              <button
                onClick={() => void handleQuickCreateCollection()}
                className="flex items-center gap-1 rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 hover:bg-indigo-500/20"
              >
                <Plus className="h-3.5 w-3.5" /> 新建
              </button>
            </div>
          </div>

          {selectedColId && (
            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">放到子章节目录（可选）</label>
              <select
                value={selectedNodeId}
                onChange={(e) => setSelectedNodeId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 outline-none"
              >
                <option value="">专题根目录</option>
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
              <div className="mt-1.5 flex gap-1.5">
                <input
                  value={newNodeName}
                  onChange={(e) => setNewNodeName(e.target.value)}
                  placeholder="新建子目录（如：Figure 2 消融实验）"
                  className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
                />
                <button
                  onClick={() => void handleQuickCreateNode()}
                  className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 hover:bg-indigo-500/20"
                >
                  添加
                </button>
              </div>
            </div>
          )}

          <div>
            <label className="mb-1 block text-[var(--text-secondary)]">归集说明（可选）</label>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：正文图 3b 最终高清稿"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
            />
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
          >
            取消
          </button>
          <button
            disabled={!selectedColId || saving}
            onClick={() => void handleSubmit()}
            className="flex items-center gap-1 rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-400 disabled:opacity-40"
          >
            <Check className="h-3.5 w-3.5" /> {saving ? '保存中…' : '确认收入'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface ExportBundleModalProps {
  collection: CollectionRecord | null;
  onClose: () => void;
}

export function ExportBundleModal({ collection, onClose }: ExportBundleModalProps) {
  const [targetDir, setTargetDir] = useState('');
  const [mode, setMode] = useState<'copy' | 'hardlink'>('copy');
  const [onlyFinal, setOnlyFinal] = useState(false);
  const [includePrivateProvenance, setIncludePrivateProvenance] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<ExportResultDTO | null>(null);
  const [ipcError, setIpcError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    requestSeqRef.current += 1;
    setTargetDir('');
    setMode('copy');
    setOnlyFinal(false);
    setIncludePrivateProvenance(false);
    setExporting(false);
    setResult(null);
    setIpcError(null);
    return () => {
      requestSeqRef.current += 1;
    };
  }, [collection?.id]);

  if (!collection) return null;

  const handleChooseDir = async () => {
    const request = requestSeqRef.current;
    const dir = await window.atlasApi.chooseExportDirectory();
    if (dir && request === requestSeqRef.current) setTargetDir(dir);
  };

  const handleExport = async () => {
    if (!targetDir || exporting) return;
    const seq = ++requestSeqRef.current;
    setExporting(true);
    setIpcError(null);
    try {
      const res = await window.atlasApi.exportCollection({
        collectionId: collection.id,
        targetDir,
        mode,
        onlyFinal,
        includeManifest: true,
        includePrivateProvenance,
      });
      if (seq !== requestSeqRef.current) return;
      setResult(res);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setIpcError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === requestSeqRef.current) {
        setExporting(false);
      }
    }
  };

  const handleResetResult = () => {
    setResult(null);
    setIpcError(null);
  };

  const hasErrors = Boolean(result && result.errors.length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Package className="h-4 w-4 text-emerald-400" /> 一键打包导出：{collection.name}
          </h3>
          <button onClick={onClose} className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {result ? (
          <div className="space-y-3 text-xs">
            <div
              className={`rounded-xl border p-3 ${
                hasErrors
                  ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200'
                  : 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/35 dark:bg-emerald-500/10 dark:text-emerald-300'
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold">
                {hasErrors && <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />}
                <span>{hasErrors ? '打包完成，但部分文件或清单导出失败' : '打包归档完成。'}</span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-3 text-[11px]">
                <span>成功导出：{result.exportedFiles} 个</span>
                <span>跳过缺失：{result.skippedMissing} 个</span>
                <span>失败：{result.errors.length} 个</span>
              </div>
              {!hasErrors && result.manifestMarkdownPath && (
                <div className="mt-1 text-[11px]">
                  已生成 <code>PROVENANCE_MANIFEST.md</code> 与 <code>manifest.json</code> 溯源清单。
                </div>
              )}
            </div>

            {hasErrors && (
              <div className="max-h-36 overflow-y-auto rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-700 dark:text-rose-300">
                <div className="mb-1 font-semibold">失败原因：</div>
                <ul className="list-disc space-y-0.5 pl-4">
                  {result.errors.map((errText, idx) => (
                    <li key={idx} className="break-all">
                      {errText}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="break-all rounded-lg bg-[var(--bg-canvas)] p-2.5 font-mono text-[10px] text-[var(--text-secondary)]">
              {result.exportRoot}
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={handleResetResult}
                className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
              >
                <RotateCcw className="h-3.5 w-3.5" /> {hasErrors ? '重试导出' : '再次导出'}
              </button>
              <button
                onClick={onClose}
                className="rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
              >
                完成
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3.5 text-xs">
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              当前将导出{onlyFinal ? '本专题中已标记「★ 终稿」的文件' : '整个专题中的所有有效成员文件'}（按虚拟目录树复制或链接，不移动原文件），同时生成{' '}
              <code>PROVENANCE_MANIFEST.md</code> 与 <code>manifest.json</code> 记录溯源信息。
            </p>

            {ipcError && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-400/50 bg-rose-50 p-2.5 text-[11px] text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/10 dark:text-rose-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-500" />
                <div className="min-w-0 flex-1 break-all">导出失败：{ipcError}</div>
              </div>
            )}

            <div>
              <label className="mb-1 block text-[var(--text-secondary)]">导出目标目录</label>
              <div className="flex gap-2">
                <input
                  readOnly
                  value={targetDir}
                  placeholder="点击右侧按钮选择目录…"
                  className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[11px] outline-none"
                />
                <button
                  onClick={() => void handleChooseDir()}
                  className="shrink-0 rounded-lg bg-[var(--bg-elevated)] px-3 py-1.5 font-medium hover:bg-indigo-500/20"
                >
                  选择目录
                </button>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="radio" checked={mode === 'copy'} onChange={() => setMode('copy')} />
                <span>安全复制</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input type="radio" checked={mode === 'hardlink'} onChange={() => setMode('hardlink')} />
                <span>硬链接（编辑归档文件会同步改动源文件）</span>
              </label>
            </div>

            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={onlyFinal} onChange={(e) => setOnlyFinal(e.target.checked)} />
              <span>仅导出已标记「★ 终稿」的文件</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={includePrivateProvenance} onChange={(e) => setIncludePrivateProvenance(e.target.checked)} />
              <span>在溯源清单中附上本机原路径、Prompt 和命令</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={onClose}
                className="rounded-lg px-3 py-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
              >
                取消
              </button>
              <button
                disabled={!targetDir || exporting}
                onClick={() => void handleExport()}
                className="rounded-lg bg-emerald-500 px-4 py-1.5 font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
              >
                {exporting ? '正在打包…' : ipcError ? '重试导出' : '开始打包导出'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
