import React, { useEffect, useState } from 'react';

interface ResizeHandleProps {
  /** Current width in px of the controlled panel */
  width: number;
  minWidth: number;
  maxWidth: number;
  defaultWidth: number;
  /** 'grow-right': dragging right increases panel width (left sidebar / outline). 'grow-left': dragging left increases panel width (right drawer). */
  direction: 'grow-right' | 'grow-left';
  onChange: (nextWidth: number) => void;
  title?: string;
}

export function ResizeHandle({
  width,
  minWidth,
  maxWidth,
  defaultWidth,
  direction,
  onChange,
  title = '按住拖动调节宽度（双击恢复默认）',
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    return () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, [dragging]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    setDragging(true);

    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const raw = direction === 'grow-right' ? startW + dx : startW - dx;
      const clamped = Math.max(minWidth, Math.min(maxWidth, Math.round(raw)));
      onChange(clamped);
    };

    const onUp = () => {
      setDragging(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        title={title}
        onMouseDown={handleMouseDown}
        onDoubleClick={() => onChange(defaultWidth)}
        className="group relative z-20 w-[5px] -mx-[2px] shrink-0 cursor-col-resize select-none"
      >
        <div
          className={`mx-auto h-full transition-colors ${
            dragging
              ? 'w-[2px] bg-indigo-500'
              : 'w-[1px] bg-[var(--border-subtle)] group-hover:w-[2px] group-hover:bg-indigo-400'
          }`}
        />
      </div>
      {/* Transparent overlay during drag so mousemove never gets swallowed by PDF iframes or canvas */}
      {dragging && <div className="fixed inset-0 z-[9999] cursor-col-resize" />}
    </>
  );
}
