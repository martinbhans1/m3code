import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
  ScanIcon,
  XIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

interface ExpandedImageDialogProps {
  preview: ExpandedImagePreview;
  onClose: () => void;
}

interface Size {
  width: number;
  height: number;
}

interface View {
  zoom: number;
  x: number;
  y: number;
}

const IDENTITY_VIEW: View = { zoom: 1, x: 0, y: 0 };
/** Pixels a pointer may travel and still count as a click rather than a drag. */
const CLICK_SLOP_PX = 6;
/** Gap kept between the lightbox and the composer, so the edge reads as intentional. */
const COMPOSER_GAP_PX = 8;

const TOOLBAR_BUTTON_CLASS =
  "inline-flex size-9 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-white/70 disabled:pointer-events-none disabled:opacity-40 sm:size-8";

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target.closest("input, textarea, select, [contenteditable='true']") !== null;
}

/**
 * Where the lightbox should stop at the bottom: just above the chat composer when
 * one is on screen, so the user can keep typing while looking at the picture.
 */
function useComposerTopInset(): number {
  const [inset, setInset] = useState(0);
  useLayoutEffect(() => {
    let observed: Element | null = null;
    const measure = () => {
      const forms = Array.from(document.querySelectorAll('[data-chat-composer-form="true"]'));
      let best: DOMRect | null = null;
      for (const form of forms) {
        const rect = form.getBoundingClientRect();
        if (rect.height <= 0 || rect.width <= 0) continue;
        if (!best || rect.bottom > best.bottom) {
          best = rect;
          if (observed !== form) {
            if (observed) resizeObserver.unobserve(observed);
            resizeObserver.observe(form);
            observed = form;
          }
        }
      }
      const viewportHeight = window.innerHeight;
      // Ignore a composer that would leave too little room for the picture.
      if (!best || best.top < viewportHeight * 0.35) {
        setInset(0);
        return;
      }
      setInset(Math.max(0, viewportHeight - best.top + COMPOSER_GAP_PX));
    };
    const resizeObserver = new ResizeObserver(measure);
    measure();
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, []);
  return inset;
}

export const ExpandedImageDialog = memo(function ExpandedImageDialog({
  preview: initialPreview,
  onClose,
}: ExpandedImageDialogProps) {
  const [preview, setPreview] = useState(initialPreview);
  useEffect(() => {
    setPreview(initialPreview);
  }, [initialPreview]);

  const bottomInset = useComposerTopInset();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [stageSize, setStageSize] = useState<Size | null>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [view, setView] = useState<View>(IDENTITY_VIEW);
  const viewRef = useRef(view);
  viewRef.current = view;

  const item = preview.images[preview.index];
  const src = item?.src;

  // A new picture starts unzoomed and waits for its own dimensions.
  useEffect(() => {
    setNatural(null);
    setView(IDENTITY_VIEW);
  }, [src]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => {
      const rect = stage.getBoundingClientRect();
      setStageSize({ width: rect.width, height: rect.height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // Fit the whole picture in the stage; never blow a small one up past its real size.
  const fitScale =
    natural && stageSize && natural.width > 0 && natural.height > 0
      ? Math.min(stageSize.width / natural.width, stageSize.height / natural.height, 1)
      : 1;
  const baseWidth = natural ? natural.width * fitScale : 0;
  const baseHeight = natural ? natural.height * fitScale : 0;
  // Allow at least 4x the real pixels, and at least 4x the fitted size.
  const maxZoom = Math.max(4, 4 / fitScale);
  // One click takes a shrunk picture to its real size, or a small one to 2x.
  const clickZoom = Math.min(maxZoom, Math.max(2, 1 / fitScale));

  const clampView = useCallback(
    (next: View): View => {
      const zoom = Math.min(maxZoom, Math.max(1, next.zoom));
      if (!stageSize || zoom === 1) return { zoom, x: 0, y: 0 };
      const limitX = Math.max(0, (baseWidth * zoom - stageSize.width) / 2);
      const limitY = Math.max(0, (baseHeight * zoom - stageSize.height) / 2);
      return {
        zoom,
        x: Math.min(limitX, Math.max(-limitX, next.x)),
        y: Math.min(limitY, Math.max(-limitY, next.y)),
      };
    },
    [baseHeight, baseWidth, maxZoom, stageSize],
  );

  /** Zoom to `zoom`, keeping the stage point (relative to its centre) under the pointer still. */
  const zoomAt = useCallback(
    (zoom: number, point: { x: number; y: number } = { x: 0, y: 0 }) => {
      setView((current) => {
        const target = Math.min(maxZoom, Math.max(1, zoom));
        const ratio = target / current.zoom;
        return clampView({
          zoom: target,
          x: point.x - (point.x - current.x) * ratio,
          y: point.y - (point.y - current.y) * ratio,
        });
      });
    },
    [clampView, maxZoom],
  );

  const stagePoint = useCallback((clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  }, []);

  // Wheel / trackpad pinch zoom. Needs a non-passive listener to stop the page scrolling.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002));
      zoomAt(viewRef.current.zoom * factor, stagePoint(event.clientX, event.clientY));
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [stagePoint, zoomAt]);

  // Pointer handling: drag to pan, two fingers to pinch, click to zoom or close.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    moved: boolean;
    startX: number;
    startY: number;
    pinchDistance: number | null;
    pinchMid: { x: number; y: number } | null;
    downOnImage: boolean;
  } | null>(null);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if ((event.target as HTMLElement).closest("[data-lightbox-control]")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) {
      gesture.current = {
        moved: false,
        startX: event.clientX,
        startY: event.clientY,
        pinchDistance: null,
        pinchMid: null,
        downOnImage: (event.target as HTMLElement).tagName === "IMG",
      };
    } else if (pointers.current.size === 2 && gesture.current) {
      const [a, b] = Array.from(pointers.current.values()) as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      gesture.current.moved = true;
      gesture.current.pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
      gesture.current.pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId);
    const current = gesture.current;
    if (!previous || !current) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.current.size >= 2 && current.pinchDistance && current.pinchMid) {
      const [a, b] = Array.from(pointers.current.values()) as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const factor = distance / current.pinchDistance;
      const panX = mid.x - current.pinchMid.x;
      const panY = mid.y - current.pinchMid.y;
      const point = stagePoint(mid.x, mid.y);
      setView((v) => {
        const zoom = Math.min(maxZoom, Math.max(1, v.zoom * factor));
        const ratio = zoom / v.zoom;
        return clampView({
          zoom,
          x: point.x - (point.x - v.x) * ratio + panX,
          y: point.y - (point.y - v.y) * ratio + panY,
        });
      });
      current.pinchDistance = distance;
      current.pinchMid = mid;
      return;
    }

    if (
      !current.moved &&
      Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > CLICK_SLOP_PX
    ) {
      current.moved = true;
    }
    if (current.moved && viewRef.current.zoom > 1) {
      const dx = event.clientX - previous.x;
      const dy = event.clientY - previous.y;
      setView((v) => clampView({ ...v, x: v.x + dx, y: v.y + dy }));
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.delete(event.pointerId);
    const current = gesture.current;
    if (pointers.current.size > 0) {
      if (current) {
        current.pinchDistance = null;
        current.pinchMid = null;
      }
      return;
    }
    gesture.current = null;
    if (!current || current.moved || event.type === "pointercancel") return;
    // Pointer capture retargets the release to the stage, so hit-test the picture by position.
    const imageRect = imageRef.current?.getBoundingClientRect();
    const onImage =
      current.downOnImage &&
      !!imageRect &&
      event.clientX >= imageRect.left &&
      event.clientX <= imageRect.right &&
      event.clientY >= imageRect.top &&
      event.clientY <= imageRect.bottom;
    if (!onImage) {
      // A tap on the dark area around the picture closes it.
      onClose();
      return;
    }
    if (viewRef.current.zoom > 1.01) {
      setView(IDENTITY_VIEW);
    } else {
      zoomAt(clickZoom, stagePoint(event.clientX, event.clientY));
    }
  };

  const navigateImage = useCallback((direction: -1 | 1) => {
    setPreview((existing) => {
      if (existing.images.length <= 1) return existing;
      const nextIndex =
        (existing.index + direction + existing.images.length) % existing.images.length;
      if (nextIndex === existing.index) return existing;
      return { ...existing, index: nextIndex };
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      // The composer stays usable while the picture is open; leave its keys alone.
      if (isEditableTarget(event.target)) return;
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        zoomAt(viewRef.current.zoom * 1.5);
        return;
      }
      if (event.key === "-") {
        event.preventDefault();
        zoomAt(viewRef.current.zoom / 1.5);
        return;
      }
      if (event.key === "0") {
        event.preventDefault();
        setView(IDENTITY_VIEW);
        return;
      }
      if (preview.images.length <= 1) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        navigateImage(event.key === "ArrowLeft" ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigateImage, onClose, preview.images.length, zoomAt]);

  if (!item) return null;

  const zoomed = view.zoom > 1.01;
  const percent = Math.round(view.zoom * fitScale * 100);
  const hasMany = preview.images.length > 1;

  return createPortal(
    <div
      className="fixed inset-x-0 top-0 z-50 flex flex-col bg-black/85 [-webkit-app-region:no-drag]"
      style={{ bottom: bottomInset }}
      role="dialog"
      aria-label="Expanded image preview"
    >
      <div className="flex shrink-0 items-center gap-2 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 sm:px-4">
        <p className="min-w-0 flex-1 truncate text-xs text-white/70">
          {item.name}
          {hasMany ? ` (${preview.index + 1}/${preview.images.length})` : ""}
        </p>
        <div className="flex items-center gap-0.5 rounded-full bg-black/70 p-0.5 ring-1 ring-white/15">
          <button
            type="button"
            className={TOOLBAR_BUTTON_CLASS}
            aria-label="Zoom out"
            disabled={!zoomed}
            onClick={() => zoomAt(view.zoom / 1.5)}
          >
            <MinusIcon className="size-4" />
          </button>
          <button
            type="button"
            className="min-w-12 rounded-full px-1 text-center text-xs tabular-nums text-white/80 hover:text-white"
            aria-label="Fit to screen"
            title="Fit to screen"
            onClick={() => setView(IDENTITY_VIEW)}
          >
            {natural ? `${percent}%` : ""}
          </button>
          <button
            type="button"
            className={TOOLBAR_BUTTON_CLASS}
            aria-label="Zoom in"
            disabled={view.zoom >= maxZoom - 0.001}
            onClick={() => zoomAt(view.zoom * 1.5)}
          >
            <PlusIcon className="size-4" />
          </button>
          <button
            type="button"
            className={TOOLBAR_BUTTON_CLASS}
            aria-label="Fit to screen"
            disabled={!zoomed}
            onClick={() => setView(IDENTITY_VIEW)}
          >
            <ScanIcon className="size-4" />
          </button>
        </div>
        <button
          type="button"
          className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-white text-black shadow-lg ring-1 ring-black/20 transition-colors hover:bg-white/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:size-9"
          aria-label="Close image preview"
          onClick={onClose}
        >
          <XIcon className="size-5" />
        </button>
      </div>
      <div
        ref={stageRef}
        className={cn(
          "relative mx-3 mb-3 min-h-0 flex-1 touch-none select-none overflow-hidden sm:mx-6",
          zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-out",
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <img
          key={item.src}
          ref={imageRef}
          src={item.src}
          alt={item.name}
          draggable={false}
          onLoad={(event) =>
            setNatural({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
          className={cn(
            "absolute top-1/2 left-1/2 max-w-none rounded-md shadow-2xl",
            natural ? "opacity-100" : "opacity-0",
            zoomed ? "" : "cursor-zoom-in",
          )}
          style={{
            width: natural ? baseWidth : undefined,
            height: natural ? baseHeight : undefined,
            transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
            transformOrigin: "center center",
          }}
        />
        {hasMany && (
          <>
            <button
              type="button"
              data-lightbox-control
              className="absolute top-1/2 left-1 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/15 hover:bg-black/85"
              aria-label="Previous image"
              onClick={() => navigateImage(-1)}
            >
              <ChevronLeftIcon className="size-5" />
            </button>
            <button
              type="button"
              data-lightbox-control
              className="absolute top-1/2 right-1 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/15 hover:bg-black/85"
              aria-label="Next image"
              onClick={() => navigateImage(1)}
            >
              <ChevronRightIcon className="size-5" />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
});
