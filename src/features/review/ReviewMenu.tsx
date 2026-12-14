import { Check } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

type MenuItem = {
  label: string;
  icon?: ReactNode;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
};

// 原生 popover 负责点外关闭和 Esc，让吸顶文件栏的菜单也能跨过滚动区边缘。
export function ReviewMenu({ label, children, items, align = "left", className, disabled }: {
  label: string;
  children: ReactNode;
  items: MenuItem[];
  align?: "left" | "right";
  className?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="review-menu-anchor" data-menu-root>
      <button ref={button} type="button" className={className} title={label} aria-label={label}
        aria-haspopup="menu" aria-expanded={open} disabled={disabled} popoverTarget={id}>
        {children}
      </button>
      <div popover="auto" id={id} className="review-menu" role="menu" aria-label={label}
        onToggle={event => {
          const menu = event.currentTarget;
          const visible = menu.matches(":popover-open");
          setOpen(visible);
          if (!visible || !button.current) return;
          const bounds = button.current.getBoundingClientRect();
          const left = align === "left" ? bounds.left : bounds.right - menu.offsetWidth;
          const below = bounds.bottom + 5;
          const top = below + menu.offsetHeight > window.innerHeight - 8 ? bounds.top - menu.offsetHeight - 5 : below;
          menu.style.left = Math.max(8, Math.min(left, window.innerWidth - menu.offsetWidth - 8)) + "px";
          menu.style.top = Math.max(8, top) + "px";
          if (button.current.matches(":focus-visible")) menu.querySelector<HTMLButtonElement>("button:enabled")?.focus();
        }}
        onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
          const index = choices.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
          choices[next]?.focus();
        }}
        onClick={event => { if ((event.target as Element).closest("button")) event.currentTarget.hidePopover(); }}>
        {items.map(({ label, icon, checked, disabled, danger, onClick }) =>
          <button key={label} type="button" role={checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={checked} disabled={disabled} className={danger ? "danger" : ""} onClick={onClick}>
            {icon}<span>{label}</span>{checked && <Check size={14} />}
          </button>)}
      </div>
    </div>
  );
}
