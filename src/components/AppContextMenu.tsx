import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clipboard, Copy, Scissors, TextSelect } from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';

type EditableEl = HTMLInputElement | HTMLTextAreaElement;

interface MenuState {
  x: number;
  y: number;
  editable: EditableEl | null;
  selectedText: string;
  canCut: boolean;
  canPaste: boolean;
}

function setReactControlledValue(el: EditableEl, nextValue: string, caretPos: number) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.setSelectionRange(caretPos, caretPos);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Suppresses Edge WebView2's default browser context menu (Refresh / Save As / Print / DevTools)
 * and renders a clean desktop text menu ONLY on editable fields or active text selections.
 */
export function AppContextMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const close = () => setMenu(null);

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();

      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-custom-context-menu]')) {
        setMenu(null);
        return;
      }
      const editable = target?.closest?.('textarea, input') as EditableEl | null;

      if (editable && !editable.disabled) {
        const start = editable.selectionStart ?? 0;
        const end = editable.selectionEnd ?? 0;
        const selectedText = editable.value.slice(start, end);
        setMenu({
          x: e.clientX,
          y: e.clientY,
          editable,
          selectedText,
          canCut: !editable.readOnly && selectedText.length > 0,
          canPaste: !editable.readOnly,
        });
        return;
      }

      const selText = window.getSelection()?.toString() ?? '';
      if (selText.length > 0) {
        setMenu({
          x: e.clientX,
          y: e.clientY,
          editable: null,
          selectedText: selText,
          canCut: false,
          canPaste: false,
        });
        return;
      }

      setMenu(null);
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) {
        return;
      }
      close();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close();
        return;
      }
      // Block browser-only shortcuts (Reload / Print) in desktop shell
      const key = e.key.toLowerCase();
      if (
        e.key === 'F5' ||
        ((e.ctrlKey || e.metaKey) && (key === 'r' || key === 'p'))
      ) {
        e.preventDefault();
      }
      // Block default browser "Save Webpage As" when Ctrl+S is pressed outside editor
      if ((e.ctrlKey || e.metaKey) && key === 's' && !e.defaultPrevented) {
        e.preventDefault();
      }
    };

    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('scroll', close, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', close);

    return () => {
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('scroll', close, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', close);
    };
  }, []);

  // Clamp menu within viewport bounds
  useEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const rect = el.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    el.style.left = `${Math.min(menu.x, maxX)}px`;
    el.style.top = `${Math.min(menu.y, maxY)}px`;
  }, [menu]);

  if (!menu) return null;

  const handleCopy = async () => {
    const text = menu.selectedText;
    setMenu(null);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      document.execCommand('copy');
    }
  };

  const handleCut = async () => {
    const el = menu.editable;
    const text = menu.selectedText;
    setMenu(null);
    if (!el || !text || el.readOnly) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // continue cut even if clipboard API blocked
    }
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const next = el.value.slice(0, start) + el.value.slice(end);
    el.focus();
    setReactControlledValue(el, next, start);
  };

  const handlePaste = async () => {
    const el = menu.editable;
    setMenu(null);
    if (!el || el.readOnly) return;
    try {
      const clip = await navigator.clipboard.readText();
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      const next = el.value.slice(0, start) + clip + el.value.slice(end);
      el.focus();
      setReactControlledValue(el, next, start + clip.length);
    } catch {
      toast.info('请使用 Ctrl+V 粘贴');
    }
  };

  const handleSelectAll = () => {
    const el = menu.editable;
    setMenu(null);
    if (!el) return;
    el.focus();
    el.select();
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      data-glass-skip=""
      style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
      className="fixed z-[9999] min-w-[148px] rounded-2xl border border-black/[0.08] bg-white/94 p-1.5 text-[12.5px] text-[#1D1D1F] shadow-[0_12px_32px_rgba(15,23,42,0.16)] backdrop-blur-xl dark:border-white/[0.12] dark:bg-[#1B2230]/95 dark:text-[#F3F5F9] dark:shadow-[0_14px_36px_rgba(0,0,0,0.52)]"
    >
      {menu.editable ? (
        <>
          <MenuRow
            icon={<Scissors className="h-3.5 w-3.5 opacity-70" />}
            label="剪切"
            shortcut="Ctrl+X"
            disabled={!menu.canCut}
            onClick={() => void handleCut()}
          />
          <MenuRow
            icon={<Copy className="h-3.5 w-3.5 opacity-70" />}
            label="复制"
            shortcut="Ctrl+C"
            disabled={!menu.selectedText}
            onClick={() => void handleCopy()}
          />
          <MenuRow
            icon={<Clipboard className="h-3.5 w-3.5 opacity-70" />}
            label="粘贴"
            shortcut="Ctrl+V"
            disabled={!menu.canPaste}
            onClick={() => void handlePaste()}
          />
          <div className="my-1 h-px bg-black/[0.07] dark:bg-white/[0.09]" />
          <MenuRow
            icon={<TextSelect className="h-3.5 w-3.5 opacity-70" />}
            label="全选"
            shortcut="Ctrl+A"
            onClick={handleSelectAll}
          />
        </>
      ) : (
        <MenuRow
          icon={<Copy className="h-3.5 w-3.5 opacity-70" />}
          label="复制"
          shortcut="Ctrl+C"
          onClick={() => void handleCopy()}
        />
      )}
    </div>,
    document.body,
  );
}

function MenuRow({
  icon,
  label,
  shortcut,
  disabled = false,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  shortcut: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center justify-between gap-4 rounded-xl px-2.5 py-1.5 text-left transition-colors hover:bg-[#007AFF]/12 hover:text-[#0066D6] disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-[#0A84FF]/18 dark:hover:text-[#7AC0FF]"
    >
      <span className="flex items-center gap-2 font-medium">
        {icon}
        <span>{label}</span>
      </span>
      <span className="font-mono-code text-[10.5px] opacity-45">{shortcut}</span>
    </button>
  );
}
