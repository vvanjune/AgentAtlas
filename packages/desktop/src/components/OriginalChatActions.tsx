import { useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';

export function OriginalChatActions({ sessionId, compact = false }: { sessionId: string; compact?: boolean }) {
  const [feedback, setFeedback] = useState('');
  const open = async () => {
    const ok = await window.atlasApi.openOriginalChat(sessionId).catch(() => false);
    setFeedback(ok ? '' : '无法打开原聊天');
  };
  const copy = async () => {
    const ok = await window.atlasApi.copyOriginalChatLink(sessionId).catch(() => false);
    setFeedback(ok ? '已复制' : '未能复制');
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2" onClick={event => event.stopPropagation()}>
      <button type="button" aria-label="打开原聊天" title={compact ? feedback || '打开原聊天' : undefined} onClick={() => void open()} className="nodrag inline-flex items-center gap-1 text-indigo-600 hover:underline dark:text-indigo-400">
        <ExternalLink className="h-3 w-3" /> {!compact && '打开原聊天'}
      </button>
      {!compact && <button type="button" onClick={() => void copy()} className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:underline">
        <Copy className="h-3 w-3" /> 复制链接
      </button>}
      {feedback && <span role="status" className={compact ? 'sr-only' : 'text-xs text-[var(--text-muted)]'}>{feedback}</span>}
    </span>
  );
}
