import React, { useEffect, useState } from 'react';
import {
  Check,
  Database,
  FolderOpen,
  HardDrive,
  Keyboard,
  LayoutGrid,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentType, OverviewStatsDTO, TreeMode } from '@agent-atlas/core';
import type { AtlasSettings, CacheStatsDTO, ThemePreference } from '../../electron/ipc-types';
import { AGENT_META, formatBytes } from '../utils/format';

export type SettingsTab = 'agents' | 'sync' | 'view' | 'data';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  settings: AtlasSettings;
  stats: OverviewStatsDTO | null;
  syncing: boolean;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AtlasSettings>) => Promise<void> | void;
  onTriggerSync: (forceFull: boolean) => Promise<void> | void;
  onResetPanelWidths: () => void;
}

const ALL_AGENTS: AgentType[] = ['antigravity', 'codex', 'workbuddy'];

const AGENT_DESCRIPTIONS: Record<AgentType, string> = {
  antigravity: '采集本地对话摘要、brain/ 产出 Artifacts 与工具轨迹',
  codex: '采集 Codex 本地项目、会话数据库、生成图与脚本血缘',
  workbuddy: '采集 WorkBuddy 工作区任务目录、产出索引与改动记录',
};

const TABS: Array<{ id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'agents', label: 'Agent 来源', icon: SlidersHorizontal },
  { id: 'sync', label: '同步与监听', icon: RefreshCw },
  { id: 'view', label: '视图与交互', icon: LayoutGrid },
  { id: 'data', label: '数据与快捷键', icon: Database },
];

function getPlatformShortcuts(): Array<{ keys: string; desc: string }> {
  const isMac = window.atlasApi.platform === 'darwin';
  const mod = isMac ? '⌘' : 'Ctrl';
  return [
    { keys: `${mod} ,`, desc: '打开设置窗口' },
    { keys: `${mod} K`, desc: '跨 Agent 全局搜索产出' },
    { keys: 'Space', desc: isMac ? '悬停或选中文件时唤起 Quick Look 原生预览' : '悬停或选中文件时用系统默认应用预览' },
    { keys: `${mod} 1 / 2 / 3`, desc: '切换按 Agent 树 / 聚合项目树 / 文章专题' },
    { keys: `${mod} \\`, desc: '切换画布、交付批次与画廊（专题仅画布和画廊）' },
    { keys: `${mod} R`, desc: '立即增量同步已启用来源' },
    { keys: isMac ? '⌘ ⇧ R' : 'Ctrl + Shift + R', desc: '全量重建本地索引' },
  ];
}

function ToggleSwitch({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? 'bg-indigo-600 dark:bg-indigo-500' : 'bg-slate-300 dark:bg-slate-600'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

export function SettingsModal({
  open,
  initialTab = 'agents',
  settings,
  stats,
  syncing,
  onClose,
  onUpdateSettings,
  onTriggerSync,
  onResetPanelWidths,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [detected, setDetected] = useState<
    Record<AgentType, { available: boolean; dataDir: string; reason?: string }> | null
  >(null);
  const [cacheStats, setCacheStats] = useState<CacheStatsDTO | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string>('');
  const [resetWidthsNotice, setResetWidthsNotice] = useState(false);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setCacheNotice('');
    setResetWidthsNotice(false);
    void window.atlasApi.detectAgents().then(setDetected).catch(() => {});
    void window.atlasApi.getCacheStats().then(setCacheStats).catch(() => {});
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const toggleAgent = (ag: AgentType) => {
    const exists = settings.enabledAgents.includes(ag);
    const next = exists
      ? settings.enabledAgents.filter((a) => a !== ag)
      : ALL_AGENTS.filter((a) => a === ag || settings.enabledAgents.includes(a));
    void onUpdateSettings({ enabledAgents: next });
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    setCacheNotice('');
    try {
      const res = await window.atlasApi.clearThumbCache();
      setCacheNotice(`已清理 ${res.clearedCount} 个缓存文件，释放 ${formatBytes(res.freedBytes)}`);
      const next = await window.atlasApi.getCacheStats();
      setCacheStats(next);
    } finally {
      setClearingCache(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4"
      onClick={onClose}
    >
      <div
        className="flex h-[560px] max-h-[86vh] w-full max-w-3xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Navigation Sidebar */}
        <div className="flex w-48 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-elevated)]/45 p-3">
          <div className="mb-3 flex items-center gap-2 px-2 pt-0.5">
            <Settings className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <span className="text-sm font-semibold">偏好设置</span>
          </div>
          <nav className="space-y-1">
            {TABS.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setActiveTab(t.id)}
                  className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium transition ${
                    active
                      ? 'bg-indigo-100 text-indigo-800 shadow-sm dark:bg-indigo-500/20 dark:text-indigo-200'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="mt-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 p-2.5 text-[10px] text-[var(--text-muted)]">
            <div className="font-semibold text-[var(--text-secondary)]">AgentAtlas v{__APP_VERSION__}</div>
            <div className="mt-0.5 leading-relaxed">Local-First · 严格只读采集 · 零数据上传</div>
          </div>
        </div>

        {/* Right Content Area */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold">
                {TABS.find((t) => t.id === activeTab)?.label}
              </h2>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                {activeTab === 'agents' && '勾选需要纳入同步、展示、统计与搜索的本地 Agent 数据源'}
                {activeTab === 'sync' && '控制启动增量同步与后台静默文件监听行为'}
                {activeTab === 'view' && '个性化外观主题、默认启动视角与画廊大纲联动体验'}
                {activeTab === 'data' && '管理本地缩略图缓存、索引库维护与快捷键速查'}
              </p>
            </div>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              title="关闭 (Esc)"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {activeTab === 'agents' && (
              <>
                <div className="space-y-2.5">
                  {ALL_AGENTS.map((ag) => {
                    const enabled = settings.enabledAgents.includes(ag);
                    const meta = AGENT_META[ag];
                    const det = detected?.[ag];
                    const agStats = stats?.byAgent[ag];
                    return (
                      <div
                        key={ag}
                        onClick={() => toggleAgent(ag)}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition ${
                          enabled
                            ? 'border-indigo-400/70 bg-indigo-50/50 dark:border-indigo-400/45 dark:bg-indigo-500/10'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 opacity-75 hover:opacity-100'
                        }`}
                      >
                        <div
                          className={`mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-md border transition ${
                            enabled
                              ? 'border-indigo-600 bg-indigo-600 text-white dark:border-indigo-500 dark:bg-indigo-500'
                              : 'border-slate-400 bg-transparent dark:border-slate-500'
                          }`}
                        >
                          {enabled && <Check className="h-3 w-3 stroke-[3]" />}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: meta.color }}
                              />
                              <span className="text-xs font-semibold text-[var(--text-primary)]">
                                {meta.label}
                              </span>
                              <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${meta.bg} ${meta.text}`}>
                                {meta.short}
                              </span>
                              {det && (
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                    det.available
                                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300'
                                      : 'bg-slate-200 text-slate-600 dark:bg-slate-700/70 dark:text-slate-400'
                                  }`}
                                >
                                  {det.available ? '本机已检测到' : '未检测到目录'}
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              {agStats ? `${agStats.sessions} 对话 · ${agStats.deliverables} 成果` : ''}
                            </span>
                          </div>

                          <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                            {AGENT_DESCRIPTIONS[ag]}
                          </p>
                          {det?.dataDir && (
                            <div className="mt-1 truncate font-mono text-[10px] text-[var(--text-muted)]" title={det.dataDir}>
                              数据源：{det.dataDir}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {settings.enabledAgents.length === 0 && (
                  <div className="rounded-xl border border-amber-400/50 bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                    当前未勾选任何 Agent 来源，主界面与全局搜索将不展示数据。请至少勾选 1 个来源。
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 px-3.5 py-2.5 text-[11px] text-[var(--text-muted)]">
                  <span>取消勾选仅隐藏显示并跳过后台同步，不会删除已保存的终稿星标、备注和专题归集。</span>
                  <div className="flex items-center gap-2">
                    {settings.enabledAgents.length < ALL_AGENTS.length && (
                      <button
                        onClick={() => void onUpdateSettings({ enabledAgents: [...ALL_AGENTS] })}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1 font-medium text-[var(--text-primary)] hover:border-indigo-400"
                      >
                        全部勾选
                      </button>
                    )}
                    <button
                      disabled={syncing || settings.enabledAgents.length === 0}
                      onClick={() => void onTriggerSync(false)}
                      className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${syncing ? 'animate-spin' : ''}`} />
                      {syncing ? '同步中…' : '同步已选来源'}
                    </button>
                  </div>
                </div>
              </>
            )}

            {activeTab === 'sync' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">启动时自动增量同步</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      打开 AgentAtlas 时自动扫描已勾选 Agent 的最新会话与产出变更
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.autoSyncOnStartup}
                    onChange={(v) => void onUpdateSettings({ autoSyncOnStartup: v })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">后台实时监听本地日志</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      监听已启用 Agent 的本地数据库变动并在空闲时静默增量刷新（关闭可减少后台活动）
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.backgroundWatchEnabled}
                    onChange={(v) => void onUpdateSettings({ backgroundWatchEnabled: v })}
                  />
                </div>

                <div
                  className={`flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5 transition ${
                    settings.backgroundWatchEnabled ? '' : 'opacity-50'
                  }`}
                >
                  <div>
                    <div className="text-xs font-semibold">后台同步防抖延迟</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      检测到 Agent 写入日志后等待指定秒数再触发增量索引，避免高频重刷
                    </div>
                  </div>
                  <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                    {[5, 12, 30, 60].map((sec) => (
                      <button
                        key={sec}
                        disabled={!settings.backgroundWatchEnabled}
                        onClick={() => void onUpdateSettings({ watchDebounceSec: sec })}
                        className={`rounded-md px-2.5 py-1 font-medium transition ${
                          settings.watchDebounceSec === sec
                            ? 'bg-indigo-600 text-white'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'view' && (
              <div className="space-y-3">
                {/* Theme */}
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">外观主题</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      切换深色、浅色或自动跟随系统外观
                    </div>
                  </div>
                  <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                    {(
                      [
                        ['dark', '深色', Moon],
                        ['light', '浅色', Sun],
                        ['system', '跟随系统', Monitor],
                      ] as Array<[ThemePreference, string, React.ComponentType<{ className?: string }>]>
                    ).map(([val, label, Icon]) => (
                      <button
                        key={val}
                        onClick={() => void onUpdateSettings({ theme: val })}
                        className={`flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                          settings.theme === val
                            ? 'bg-indigo-600 text-white'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Icon className="h-3 w-3" />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Default Layout & Tree Mode */}
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">启动默认工作区视图</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      下次启动应用时默认进入的展示形态
                    </div>
                  </div>
                  <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                    {(
                      [
                        ['gallery', '大纲画廊'],
                        ['canvas', '树画布'],
                        ['deliveries', '交付批次'],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        onClick={() => void onUpdateSettings({ defaultLayoutView: val })}
                        className={`rounded-md px-2.5 py-1 font-medium transition ${
                          settings.defaultLayoutView === val
                            ? 'bg-indigo-600 text-white'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">启动默认树视角</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      选择打开应用时左侧与主画布默认使用的分组树结构
                    </div>
                  </div>
                  <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                    {(
                      [
                        ['agent', '按 Agent 树'],
                        ['project', '聚合项目树'],
                        ['collection', '文章专题'],
                      ] as Array<[TreeMode, string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        onClick={() => void onUpdateSettings({ defaultTreeMode: val })}
                        className={`rounded-md px-2.5 py-1 font-medium transition ${
                          settings.defaultTreeMode === val
                            ? 'bg-indigo-600 text-white'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Gallery Preferences */}
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">画廊查看图片时自动定位左侧小对话</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      选中图片时左侧所属小对话始终同步亮起；开启此项会同时自动展开折叠父级并平滑滚入视野
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.autoRevealOutlineSession}
                    onChange={(v) => void onUpdateSettings({ autoRevealOutlineSession: v })}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">默认合并多格式成果卡片</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      将同图生成的 PNG / SVG / PDF / TIFF 合并为单张主卡片并在卡内快速切换
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.defaultMergeMultiFormat}
                    onChange={(v) => void onUpdateSettings({ defaultMergeMultiFormat: v })}
                  />
                </div>

                {/* Max Sessions Per Project */}
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">单个项目展示的最大对话数</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      调高可在大纲与树画布中看到更早的历史小对话，调低可保持超大型项目轻量流畅
                    </div>
                  </div>
                  <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                    {[20, 28, 50, 100, 200].map((num) => (
                      <button
                        key={num}
                        onClick={() => void onUpdateSettings({ limitSessionsPerProject: num })}
                        className={`rounded-md px-2 py-1 font-medium transition ${
                          settings.limitSessionsPerProject === num
                            ? 'bg-indigo-600 text-white'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {num}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Reset Panel Widths */}
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-3.5">
                  <div>
                    <div className="text-xs font-semibold">重置三栏布局宽度</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      恢复左侧栏、目录分支大纲与右侧溯源抽屉到默认宽度（也可双击任意分割线单独复位）
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      onResetPanelWidths();
                      setResetWidthsNotice(true);
                    }}
                    className="flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs font-medium hover:border-indigo-400"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {resetWidthsNotice ? '已恢复默认' : '恢复默认'}
                  </button>
                </div>
              </div>
            )}

            {activeTab === 'data' && (
              <div className="space-y-4">
                {/* Local storage summary */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <HardDrive className="h-4 w-4 text-indigo-500" />
                      本地索引与预览缓存
                    </div>
                    <button
                      onClick={() => void window.atlasApi.openAtlasDataDir()}
                      className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium hover:border-indigo-400"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-sky-500" />
                      {window.atlasApi.platform === 'win32' ? '在文件资源管理器中打开' : '在 Finder 中打开'}
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-lg bg-[var(--bg-panel)] p-2.5">
                      <div className="text-[10px] text-[var(--text-muted)]">索引数据库 (atlas.db)</div>
                      <div className="mt-0.5 text-sm font-bold">
                        {cacheStats ? formatBytes(cacheStats.dbSizeBytes) : '—'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-[var(--bg-panel)] p-2.5">
                      <div className="text-[10px] text-[var(--text-muted)]">
                        缩略图与 PDF 预览缓存 ({cacheStats?.thumbCount ?? 0} 个文件)
                      </div>
                      <div className="mt-0.5 text-sm font-bold">
                        {cacheStats ? formatBytes(cacheStats.thumbSizeBytes) : '—'}
                      </div>
                    </div>
                  </div>

                  {cacheStats?.atlasDir && (
                    <div className="mt-2 truncate font-mono text-[10px] text-[var(--text-muted)]">
                      目录：{cacheStats.atlasDir}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      disabled={clearingCache}
                      onClick={() => void handleClearCache()}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs font-medium hover:border-rose-400 hover:text-rose-600 disabled:opacity-50 dark:hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {clearingCache ? '清理中…' : '清理缩略图与 PDF 缓存'}
                    </button>
                    <button
                      disabled={syncing || settings.enabledAgents.length === 0}
                      onClick={() => void onTriggerSync(true)}
                      className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5 text-xs font-medium hover:border-indigo-400 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                      {syncing ? '正在同步…' : '全量重建索引'}
                    </button>
                  </div>

                  {cacheNotice && (
                    <div className="mt-2 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                      {cacheNotice}
                    </div>
                  )}
                </div>

                {/* Keyboard shortcuts */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/35 p-4">
                  <div className="mb-2.5 flex items-center gap-2 text-xs font-semibold">
                    <Keyboard className="h-4 w-4 text-indigo-500" />
                    常用快捷键
                  </div>
                  <div className="divide-y divide-[var(--border-subtle)] text-xs">
                    {getPlatformShortcuts().map((s) => (
                      <div key={s.keys} className="flex items-center justify-between py-1.5">
                        <span className="text-[var(--text-secondary)]">{s.desc}</span>
                        <kbd className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                          {s.keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
