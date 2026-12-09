import type { AgentType, ArtifactCategory, ArtifactRole, ArtifactStatus } from '@agent-atlas/core';

export const AGENT_META: Record<
  AgentType,
  { label: string; short: string; color: string; bg: string; border: string; text: string }
> = {
  antigravity: {
    label: 'Antigravity',
    short: 'AGY',
    color: '#6366f1',
    bg: 'bg-indigo-100 dark:bg-indigo-500/15',
    border: 'border-indigo-300 dark:border-indigo-400/35',
    text: 'text-indigo-700 dark:text-indigo-300',
  },
  codex: {
    label: 'Codex',
    short: 'CDX',
    color: '#10b981',
    bg: 'bg-emerald-100 dark:bg-emerald-500/15',
    border: 'border-emerald-300 dark:border-emerald-400/35',
    text: 'text-emerald-800 dark:text-emerald-300',
  },
  workbuddy: {
    label: 'WorkBuddy',
    short: 'WB',
    color: '#f59e0b',
    bg: 'bg-amber-100 dark:bg-amber-500/15',
    border: 'border-amber-300 dark:border-amber-400/35',
    text: 'text-amber-800 dark:text-amber-300',
  },
};

export const CATEGORY_LABELS: Record<ArtifactCategory, string> = {
  image: '图表/图像',
  document: '文档/PDF',
  data: '数据/表格',
  citation: '文献引用',
  code: '代码/脚本',
  other: '其他文件',
};

export const STATUS_LABELS: Record<ArtifactStatus, { label: string; color: string }> = {
  none: { label: '未标记', color: 'text-slate-400' },
  final: { label: '终稿 ★', color: 'text-amber-400' },
  candidate: { label: '候选', color: 'text-sky-400' },
  deprecated: { label: '已废弃', color: 'text-rose-400' },
};

export const EVENT_TYPE_LABELS: Record<string, string> = {
  created: '创建文件',
  modified: '修改文件',
  generated_image: 'AI 图像生成',
  viewed: 'Agent 查看核验',
  referenced: '对话回复引用',
  command_output: '脚本/命令产出',
  deleted: '删除操作',
};

export const TIER_LABELS: Record<string, string> = {
  tier0_manifest: '交付清单 / 构建记录',
  tier1_explicit: '显式写入记录',
  tier2_tool_ref: '工具 / 回复引用',
  tier3_command: '命令 / 脚本解析',
  tier4_timewindow: '工作区时段关联',
  tier_doc_backfill: '说明文档 / 脚本回填',
};

export const ROLE_META: Record<
  ArtifactRole,
  { label: string; short: string; desc: string; badgeBg: string; badgeText: string; dot: string }
> = {
  deliverable: {
    label: '正式交付',
    short: '交付',
    desc: 'AI 生成的正式图、文稿、结果表与引文库',
    badgeBg: 'bg-emerald-100 dark:bg-emerald-500/20',
    badgeText: 'text-emerald-800 dark:text-emerald-300',
    dot: '#10b981',
  },
  support: {
    label: '配套材料',
    short: '配套',
    desc: '复算源表、绘图/分析脚本、构建与说明文档',
    badgeBg: 'bg-sky-100 dark:bg-sky-500/20',
    badgeText: 'text-sky-800 dark:text-sky-300',
    dot: '#0ea5e9',
  },
  reference: {
    label: '参考资料',
    short: '参考',
    desc: '原始数据、用户带入附件、代下载文献全文',
    badgeBg: 'bg-amber-100 dark:bg-amber-500/20',
    badgeText: 'text-amber-800 dark:text-amber-300',
    dot: '#f59e0b',
  },
  process: {
    label: '工作过程',
    short: '过程',
    desc: 'PDF 读表裁图、排版预览截图、检索抓取缓存',
    badgeBg: 'bg-slate-200 dark:bg-slate-700/60',
    badgeText: 'text-slate-700 dark:text-slate-300',
    dot: '#64748b',
  },
  unknown: {
    label: '待确认',
    short: '待确认',
    desc: '证据不足或存在冲突的文件',
    badgeBg: 'bg-violet-100 dark:bg-violet-500/20',
    badgeText: 'text-violet-800 dark:text-violet-300',
    dot: '#8b5cf6',
  },
};

export const REASON_CODE_LABELS: Record<string, string> = {
  user_override: '用户手动指定用途',
  user_starred_final: '用户已标记终稿 ★',
  manifest_delivery: '交付清单 (artifact-manifest.json) 登记',
  manifest_support: '交付清单标为配套材料',
  manifest_reference: '交付清单标为参考资料',
  manifest_process: '交付清单标为过程文件',
  manifest_hash_mismatch: '清单登记后文件内容已更新',
  build_record_json: '结构化构建记录 JSON 登记',
  build_record_source: '构建记录标为上游输入源',
  readme_backfill: '交付说明文档（README/导入说明）回填',
  readme_backfill_support: '说明文档标为配套/备用',
  script_static_backfill: '分析脚本写出目标回填',
  tier1_explicit_write: 'Agent 工具显式写入',
  command_or_script_output: '脚本/命令执行产出',
  delivery_reference: '对话回复正式引用',
  final_reply_link: 'Codex 最终回复交付链接',
  tier1_script_support: 'Agent 编写的分析/绘图脚本',
  analysis_script_support: '配套代码/脚本',
  meta_or_build_doc: '规范/配置/构建说明文档',
  working_support_table: 'working/work 中间复算表',
  qa_render_or_screenshot: 'PDF 渲染/自检/预览过程图',
  process_cache_or_intermediate: '抓取网页缓存/过程快照',
  acquired_reference_path: '原始输入目录/外部参考全文',
  viewed_process_media: '仅被 Agent 查看的过程图',
  user_supplied: '用户提问中传入的参考文件',
  mtime_older_than_session: '文件修改早于本对话开始',
  only_viewed: '仅在对话中被读取/查看',
  other_generated_file: '其他生成文件',
  insufficient_evidence: '证据不足待确认',
};

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

export function formatRelativeTime(ms: number): string {
  if (!ms) return '未知时间';
  const diff = Date.now() - ms;
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatDateTime(ms: number): string {
  if (!ms) return '-';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function getArtifactDisplayTimeMs(artifact: {
  mtimeMs: number;
  latestOccurredAtMs?: number;
  lastSeenMs?: number;
}): number {
  return artifact.mtimeMs > 0 ? artifact.mtimeMs : artifact.latestOccurredAtMs || artifact.lastSeenMs || 0;
}

export function thumbUrl(artifactId: string, mtimeMs?: number): string {
  const base = `atlas-file://thumb/${encodeURIComponent(artifactId)}`;
  return mtimeMs ? `${base}?v=${mtimeMs}` : base;
}

export function pdfPreviewUrl(artifactId: string, mtimeMs?: number): string {
  const base = `atlas-file://preview/${encodeURIComponent(artifactId)}`;
  return mtimeMs ? `${base}?v=${mtimeMs}` : base;
}

export function contentUrl(artifactId: string): string {
  return `atlas-file://content/${encodeURIComponent(artifactId)}`;
}

export function canShowThumb(category: ArtifactCategory, ext: string): boolean {
  if (category === 'image') return true;
  return ['.pdf', '.docx', '.pptx', '.xlsx', '.key'].includes(ext.toLowerCase());
}
