import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import type { GraphRef } from "../../ipc";
import type { RefGroup } from "./RefPills";

/** What is being dragged out of the graph. */
export type DragSource =
  | { kind: "branch"; row: number; group: RefGroup }
  | { kind: "commits"; rows: number[] }
  | { kind: "stash"; row: number; ref: GraphRef };

/** What the pointer is over when released. */
export type DropTarget =
  | { kind: "branch"; row: number; group: RefGroup }
  | { kind: "commit"; row: number }
  | { kind: "wip" };

export interface DropAction {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  run: () => void;
}

/** Pixels the pointer must travel before a press becomes a drag. */
const THRESHOLD = 5;

interface Active {
  source: DragSource;
  x: number;
  y: number;
  target: DropTarget | null;
  actions: DropAction[];
}

/**
 * Pointer-driven drag from graph rows and labels (HTML drag and drop is taken by the
 * webview's file drop). Resolves the target under the pointer, asks `getActions` what the
 * drop would offer, and opens those as a menu on release.
 */
export function useGraphDrag({
  resolveSource,
  resolveTarget,
  getActions,
}: {
  resolveSource: (el: Element) => DragSource | null;
  resolveTarget: (el: Element) => DropTarget | null;
  getActions?: (source: DragSource, target: DropTarget) => DropAction[];
}) {
  const pending = useRef<{ x: number; y: number; source: DragSource } | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  const activeRef = useRef<Active | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; actions: DropAction[] } | null>(null);
  // The click that ends a drag must not change the selection.
  const suppressClick = useRef(false);

  const update = (a: Active | null) => {
    activeRef.current = a;
    setActive(a);
  };

  const onPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      if (!getActions || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return;
      if (!(e.target instanceof Element) || e.target.closest("input, button, textarea")) return;
      const source = resolveSource(e.target);
      if (source) pending.current = { x: e.clientX, y: e.clientY, source };
    },
    [getActions, resolveSource],
  );

  useEffect(() => {
    if (!getActions) return;
    const hit = (x: number, y: number, source: DragSource) => {
      const el = document.elementFromPoint(x, y);
      const target = el ? resolveTarget(el) : null;
      return { target, actions: target ? getActions(source, target) : [] };
    };
    const move = (e: PointerEvent) => {
      const p = pending.current;
      if (!p) return;
      const a = activeRef.current;
      if (!a && Math.hypot(e.clientX - p.x, e.clientY - p.y) < THRESHOLD) return;
      document.body.style.userSelect = "none";
      update({
        source: p.source,
        x: e.clientX,
        y: e.clientY,
        ...hit(e.clientX, e.clientY, p.source),
      });
    };
    const end = (e: PointerEvent) => {
      const a = activeRef.current;
      pending.current = null;
      document.body.style.userSelect = "";
      if (!a) return;
      update(null);
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      if (e.type === "pointerup" && a.actions.length > 0)
        setMenu({ x: e.clientX, y: e.clientY, actions: a.actions });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !activeRef.current) return;
      pending.current = null;
      document.body.style.userSelect = "";
      update(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", key);
    };
  }, [getActions, resolveTarget]);

  return {
    active,
    onPointerDown,
    /** True for the click that ends a drag. */
    shouldIgnoreClick: () => suppressClick.current,
    menu,
    closeMenu: () => setMenu(null),
  };
}

const itemClass =
  "flex h-7 cursor-default items-center gap-2 rounded-[4px] px-2 outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-fg";

/** The label that follows the pointer during a drag. */
export function DragGhost({
  x,
  y,
  label,
  valid,
  zoom,
}: {
  x: number;
  y: number;
  label: ReactNode;
  valid: boolean;
  zoom: number;
}) {
  return (
    <div
      className={`pointer-events-none fixed z-50 flex max-w-72 items-center gap-1.5 rounded-ui px-2 py-1 text-[0.923rem] font-medium shadow-ui ring-1 ${
        valid
          ? "bg-accent text-accent-fg ring-transparent"
          : "bg-bg-2 text-fg-1 ring-[var(--border-strong)]"
      }`}
      style={{ left: x / zoom + 14, top: y / zoom + 10 }}
    >
      {label}
    </div>
  );
}

/** The choices of a drop, opened where the pointer was released. */
export function DropMenu({
  x,
  y,
  actions,
  zoom,
  onClose,
}: {
  x: number;
  y: number;
  actions: DropAction[];
  zoom: number;
  onClose: () => void;
}) {
  return (
    <Dropdown.Root open onOpenChange={(open) => !open && onClose()} modal={false}>
      <Dropdown.Trigger asChild>
        <span className="fixed h-0 w-0" style={{ left: x / zoom, top: y / zoom }} />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align="start"
          sideOffset={2}
          className="z-50 min-w-56 rounded-ui bg-bg-2 p-1 text-[0.923rem] shadow-ui ring-1 ring-[var(--border-strong)]"
        >
          {actions.map((a) => (
            <Dropdown.Item
              key={a.label}
              className={`${itemClass} ${a.danger ? "text-danger" : "text-fg-0"}`}
              onSelect={() => {
                onClose();
                a.run();
              }}
            >
              <span className="flex w-4 justify-center">{a.icon}</span>
              <span className="flex-1 truncate">{a.label}</span>
            </Dropdown.Item>
          ))}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
