import { useEffect, useRef, useState, type ReactNode } from "react";

type Props = {
  title: string;
  storageKey?: string;
  isOpen: boolean;
  zIndex: number;
  defaultX: number;
  defaultY: number;
  defaultWidth: number;
  defaultHeight?: number;
  minWidth?: number;
  minHeight?: number;
  maxHeight?: string;
  onClose: () => void;
  onFocus: () => void;
  children: ReactNode;
};

type ResizeDir = "e" | "s" | "se";

type Interaction =
  | { kind: "drag"; dx: number; dy: number }
  | {
      kind: "resize";
      dir: ResizeDir;
      startX: number;
      startY: number;
      startW: number;
      startH: number;
    }
  | null;

type PanelRect = { x: number; y: number; w: number; h: number | null };

function readInitialRect(
  storageKey: string | undefined,
  defaults: PanelRect,
  minWidth: number,
  minHeight: number
): PanelRect {
  if (!storageKey || typeof window === "undefined") return defaults;
  try {
    const raw = window.localStorage.getItem(`astratales:panel:${storageKey}`);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PanelRect>;
    const w =
      typeof parsed.w === "number" && Number.isFinite(parsed.w)
        ? Math.min(Math.max(minWidth, window.innerWidth - 24), Math.max(minWidth, parsed.w))
        : defaults.w;
    const h =
      typeof parsed.h === "number" && Number.isFinite(parsed.h)
        ? Math.min(Math.max(minHeight, window.innerHeight - 68), Math.max(minHeight, parsed.h))
        : defaults.h;
    const x =
      typeof parsed.x === "number" && Number.isFinite(parsed.x)
        ? Math.min(Math.max(12, window.innerWidth - 140), Math.max(12, parsed.x))
        : defaults.x;
    const y =
      typeof parsed.y === "number" && Number.isFinite(parsed.y)
        ? Math.min(Math.max(58, window.innerHeight - 48), Math.max(58, parsed.y))
        : defaults.y;
    return { x, y, w, h };
  } catch {
    return defaults;
  }
}

export function FloatingPanel({
  title,
  storageKey,
  isOpen,
  zIndex,
  defaultX,
  defaultY,
  defaultWidth,
  defaultHeight,
  minWidth = 280,
  minHeight = 180,
  maxHeight = "84vh",
  onClose,
  onFocus,
  children,
}: Props) {
  const initial = readInitialRect(
    storageKey,
    { x: defaultX, y: defaultY, w: defaultWidth, h: defaultHeight ?? null },
    minWidth,
    minHeight
  );

  const [pos, setPos] = useState({ x: initial.x, y: initial.y });
  const [size, setSize] = useState<{ w: number; h: number | null }>({
    w: initial.w,
    h: initial.h,
  });

  const panelRef = useRef<HTMLElement | null>(null);
  const interactionRef = useRef<Interaction>(null);
  const posRef = useRef(pos);
  const sizeRef = useRef(size);
  posRef.current = pos;
  sizeRef.current = size;

  useEffect(() => {
    function onMove(e: PointerEvent) {
      const action = interactionRef.current;
      if (!action || !panelRef.current) return;

      if (action.kind === "drag") {
        const maxX = Math.max(12, window.innerWidth - 140);
        const maxY = Math.max(58, window.innerHeight - 48);
        const nextPos = {
          x: Math.min(maxX, Math.max(12, e.clientX - action.dx)),
          y: Math.min(maxY, Math.max(58, e.clientY - action.dy)),
        };
        posRef.current = nextPos;
        setPos(nextPos);
        return;
      }

      const rect = panelRef.current.getBoundingClientRect();
      const maxW = Math.max(minWidth, window.innerWidth - rect.left - 8);
      const maxH = Math.max(minHeight, window.innerHeight - rect.top - 8);
      const nextSize = {
        w:
          action.dir === "e" || action.dir === "se"
            ? Math.min(maxW, Math.max(minWidth, action.startW + (e.clientX - action.startX)))
            : sizeRef.current.w,
        h:
          action.dir === "s" || action.dir === "se"
            ? Math.min(maxH, Math.max(minHeight, action.startH + (e.clientY - action.startY)))
            : sizeRef.current.h,
      };
      sizeRef.current = nextSize;
      setSize(nextSize);
    }

    function onUp() {
      if (!interactionRef.current) return;
      interactionRef.current = null;
      if (!storageKey) return;
      try {
        window.localStorage.setItem(
          `astratales:panel:${storageKey}`,
          JSON.stringify({
            x: posRef.current.x,
            y: posRef.current.y,
            w: sizeRef.current.w,
            h: sizeRef.current.h,
          })
        );
      } catch {
        // Игнорируем переполнение/запрет localStorage
      }
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", onUp);
    };
  }, [minWidth, minHeight, storageKey]);

  function startResize(dir: ResizeDir) {
    return (e: React.PointerEvent) => {
      if (e.button !== 0 || !panelRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      onFocus();
      const rect = panelRef.current.getBoundingClientRect();
      interactionRef.current = {
        kind: "resize",
        dir,
        startX: e.clientX,
        startY: e.clientY,
        startW: rect.width,
        startH: rect.height,
      };
    };
  }

  return (
    <section
      ref={panelRef}
      className="floating-panel"
      style={{
        display: isOpen ? "flex" : "none",
        left: `clamp(12px, ${pos.x}px, 100vw - ${size.w + 12}px)`,
        top: `clamp(var(--panel-top), ${pos.y}px, 100vh - ${(size.h ?? minHeight) + 8}px)`,
        width: `min(${size.w}px, calc(100vw - 24px))`,
        height: size.h ?? undefined,
        maxHeight: `min(${size.h === null ? maxHeight : "100vh"}, 100vh - var(--panel-top) - 8px)`,
        zIndex,
      }}
      onPointerDown={onFocus}
    >
      <header
        className="floating-panel-header"
        onPointerDown={(e) => {
          if (e.button !== 0 || !panelRef.current || (e.target as HTMLElement).closest("button")) return;
          const rect = panelRef.current.getBoundingClientRect();
          interactionRef.current = {
            kind: "drag",
            dx: e.clientX - rect.left,
            dy: e.clientY - rect.top,
          };
        }}
      >
        <strong>{title}</strong>
        <button
          type="button"
          className="chip"
          onClick={onClose}
          title="Свернуть окно"
        >
          ×
        </button>
      </header>

      <div className="floating-panel-body">{children}</div>

      <div
        className="resize-handle resize-handle--e"
        onPointerDown={startResize("e")}
        title="Потяни, чтобы изменить ширину"
      />
      <div
        className="resize-handle resize-handle--s"
        onPointerDown={startResize("s")}
        title="Потяни, чтобы изменить высоту"
      />
      <div
        className="resize-handle resize-handle--se"
        onPointerDown={startResize("se")}
        title="Потяни, чтобы изменить размер"
      />
    </section>
  );
}
