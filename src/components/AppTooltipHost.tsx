import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface TooltipState {
  text: string;
  x: number;
  y: number;
  placement: 'top' | 'bottom';
}

const SHOW_DELAY_MS = 360;
const EDGE_MARGIN = 10;
const GAP = 8;

/**
 * Global frosted tooltip portal driven by `data-tooltip` attributes.
 * Replaces ugly native browser `title` boxes without adding wrapper DOM nodes
 * around Liquid Glass components.
 */
export function AppTooltipHost() {
  const [tip, setTip] = useState<TooltipState | null>(null);
  const tipElRef = useRef<HTMLDivElement | null>(null);
  const activeAnchorRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const visibleRef = useRef(false);
  visibleRef.current = tip !== null;

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const hide = () => {
      clearTimer();
      activeAnchorRef.current = null;
      setTip(null);
    };

    const showFor = (anchor: HTMLElement) => {
      const text = anchor.getAttribute('data-tooltip')?.trim();
      if (!text) {
        hide();
        return;
      }
      const rect = anchor.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        hide();
        return;
      }
      const preferred = anchor.getAttribute('data-tooltip-side');
      const spaceBelow = window.innerHeight - rect.bottom;
      const placement: 'top' | 'bottom' =
        preferred === 'top' || (preferred !== 'bottom' && spaceBelow < 46 && rect.top > 46)
          ? 'top'
          : 'bottom';

      const x = rect.left + rect.width / 2;
      const y = placement === 'bottom' ? rect.bottom + GAP : rect.top - GAP;
      setTip({ text, x, y, placement });
    };

    const handlePointerOver = (e: PointerEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-tooltip]') as HTMLElement | null;
      if (!el) {
        if (activeAnchorRef.current) hide();
        return;
      }
      if (el === activeAnchorRef.current) return;
      clearTimer();
      activeAnchorRef.current = el;
      const delay = visibleRef.current ? 60 : SHOW_DELAY_MS;
      timerRef.current = window.setTimeout(() => {
        if (activeAnchorRef.current === el && document.contains(el)) {
          showFor(el);
        }
      }, delay);
    };

    const handlePointerOut = (e: PointerEvent) => {
      const active = activeAnchorRef.current;
      if (!active) return;
      const next = (e.relatedTarget as HTMLElement | null)?.closest?.('[data-tooltip]');
      if (next !== active) {
        hide();
      }
    };

    const handleFocusIn = (e: FocusEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-tooltip]') as HTMLElement | null;
      if (!el || !el.matches(':focus-visible')) return;
      clearTimer();
      activeAnchorRef.current = el;
      showFor(el);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };

    document.addEventListener('pointerover', handlePointerOver, true);
    document.addEventListener('pointerout', handlePointerOut, true);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('contextmenu', hide, true);
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('focusout', hide, true);
    document.addEventListener('scroll', hide, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', hide);

    return () => {
      clearTimer();
      document.removeEventListener('pointerover', handlePointerOver, true);
      document.removeEventListener('pointerout', handlePointerOut, true);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('contextmenu', hide, true);
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('focusout', hide, true);
      document.removeEventListener('scroll', hide, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  // Clamp tooltip horizontally inside viewport after paint
  useEffect(() => {
    const el = tipElRef.current;
    if (!tip || !el) return;
    const width = el.offsetWidth;
    const half = width / 2;
    const clampedX = Math.min(
      Math.max(tip.x, EDGE_MARGIN + half),
      window.innerWidth - EDGE_MARGIN - half,
    );
    el.style.left = `${clampedX}px`;
  }, [tip]);

  if (!tip) return null;

  return createPortal(
    <div
      ref={tipElRef}
      role="tooltip"
      data-glass-skip=""
      style={{
        left: `${tip.x}px`,
        top: `${tip.y}px`,
        transform:
          tip.placement === 'bottom'
            ? 'translate(-50%, 0)'
            : 'translate(-50%, -100%)',
      }}
      className="pointer-events-none fixed z-[9999] max-w-[340px] truncate rounded-xl border border-black/[0.08] bg-white/92 px-2.5 py-1.5 text-[11.5px] font-medium tracking-tight text-[#1D1D1F] shadow-[0_8px_24px_rgba(15,23,42,0.14)] backdrop-blur-md transition-opacity duration-150 dark:border-white/[0.12] dark:bg-[#1C2230]/94 dark:text-[#F3F5F9] dark:shadow-[0_10px_28px_rgba(0,0,0,0.48)]"
    >
      {tip.text}
    </div>,
    document.body,
  );
}
