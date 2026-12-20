import { useEffect, useRef, useState, type ReactNode } from "react";

type Props = {
  title: string;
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

export function FloatingPanel({
  title,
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
  const [pos, setPos] = useState({ x: defaultX, y: defaultY });
  const [size, setSize] = useState<{ w: number; h: number | null }>({
    w: defaultWidth,
    h: defaultHeight ?? null,
  });

  const panelRef = useRef<HTMLElement | null>(null);
  const interactionRef = useRef<Interaction>(null);
  const posRef = useRef(pos);
  posRef.current = pos;

  useEffect(() => {
    function onMove(e: PointerEvent) {
      const action = interactionRef.current;
      if (!action) return;

      if (action.kind === "drag") {
        const maxX = Math.max(12, window.innerWidth - 140);
        const maxY = Math.max(58, window.innerHeight - 48);
        setPos({
          x: Math.min(maxX, Math.max(12, e.clientX - action.dx)),
          y: Math.min(maxY, Math.max(58, e.clientY - action.dy)),
        });
        return;
      }

      // Не даём растянуть окно далеко за правый/нижний край экрана
      const maxW = Math.max(minWidth, window.innerWidth - posRef.current.x - 8);
      const maxH = Math.max(minHeight, window.innerHeight - posRef.current.y - 8);

      setSize((prev) => ({
        w:
          action.dir === "e" || action.dir === "se"
            ? Math.min(maxW, Math.max(minWidth, action.startW + (e.clientX - action.startX)))
            : prev.w,
        h:
          action.dir === "s" || action.dir === "se"
            ? Math.min(maxH, Math.max(minHeight, action.startH + (e.clientY - action.startY)))
            : prev.h,
      }));
    }

    function onUp() {
      interactionRef.current = null;
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [minWidth, minHeight]);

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
        left: `${pos.x}px`,
        top: `${pos.y}px`,
        width: `min(${size.w}px, calc(100vw - 24px))`,
        ...(size.h !== null ? { height: `${size.h}px` } : { maxHeight }),
        zIndex,
      }}
      onPointerDown={onFocus}
    >
      <header
        className="floating-panel-header"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          onFocus();
          interactionRef.current = {
            kind: "drag",
            dx: e.clientX - pos.x,
            dy: e.clientY - pos.y,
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

      {/* Ручки растягивания по краям и углу */}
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