import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { getBackend, unwrap, type DiffTarget } from "../../ipc";
import { useUi, type ImageDiffMode } from "../../app/store";
import { formatBytes } from "../../lib/files";
import { useErrorMessage } from "../welcome/useRepoActions";

const MODES: ImageDiffMode[] = ["side", "swipe", "difference"];

/** Transparent pixels show as a checkerboard, in the theme's surface shades. */
const CHECKERBOARD: React.CSSProperties = {
  backgroundColor: "var(--bg-2)",
  backgroundImage:
    "conic-gradient(var(--bg-3) 25%, transparent 0 50%, var(--bg-3) 0 75%, transparent 0)",
  backgroundSize: "16px 16px",
};

interface Size {
  w: number;
  h: number;
}

/** Size of an element, kept current with a ResizeObserver. */
function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

function Meta({ label, dims, bytes }: { label: string; dims: Size | null; bytes: number }) {
  return (
    <div className="flex items-baseline justify-center gap-2 text-[0.885rem]">
      <span className="font-medium text-fg-1">{label}</span>
      <span className="font-mono text-fg-2">
        {dims ? `${dims.w} × ${dims.h}` : "…"} · {formatBytes(bytes)}
      </span>
    </div>
  );
}

/** Before / after viewer for image files: side by side, swipe slider, or pixel difference. */
export function ImageDiff({
  repoPath,
  target,
  path,
  oldPath,
  oldSize,
  newSize,
}: {
  repoPath: string;
  target: DiffTarget;
  path: string;
  oldPath: string | null;
  oldSize: number;
  newSize: number;
}) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const stored = useUi((s) => s.imageDiffMode);
  const setDiffPref = useUi((s) => s.setDiffPref);
  const images = useQuery({
    queryKey: ["diff", repoPath, target, path, oldPath, "images"],
    queryFn: async () =>
      unwrap(await (await getBackend()).commands.fileImages(repoPath, target, path, oldPath)),
  });
  const [oldDims, setOldDims] = useState<Size | null>(null);
  const [newDims, setNewDims] = useState<Size | null>(null);
  const [split, setSplit] = useState(50);
  const [stage, stageSize] = useElementSize<HTMLDivElement>();

  const both = !!images.data?.old && !!images.data?.new;
  // Overlay modes need both versions.
  const mode: ImageDiffMode = both ? stored : "side";
  const dims = (e: React.SyntheticEvent<HTMLImageElement>) => (set: (s: Size) => void) =>
    set({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });

  // Overlays draw both images at one scale, anchored top-left, so pixels line up.
  const box =
    oldDims && newDims
      ? { w: Math.max(oldDims.w, newDims.w), h: Math.max(oldDims.h, newDims.h) }
      : null;
  const scale = box
    ? Math.min(1, (stageSize.w - 32) / box.w || 1, (stageSize.h - 32) / box.h || 1)
    : 1;
  const sized = (d: Size | null) =>
    d ? { width: d.w * scale, height: d.h * scale } : { visibility: "hidden" as const };

  const dragSplit = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const move = (x: number) => {
      const r = el.getBoundingClientRect();
      setSplit(Math.min(100, Math.max(0, ((x - r.left) / r.width) * 100)));
    };
    el.setPointerCapture(e.pointerId);
    move(e.clientX);
    const onMove = (ev: PointerEvent) => move(ev.clientX);
    const onUp = () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
  };

  if (images.isError)
    return (
      <div className="flex h-full items-center justify-center text-danger">
        {errorMessage(images.error)}
      </div>
    );

  const empty = (label: string) => (
    <div
      className="flex h-32 w-48 items-center justify-center rounded-ui border border-dashed border-border text-fg-3"
      style={CHECKERBOARD}
    >
      {label}
    </div>
  );

  return (
    <div className="flex h-full flex-col bg-bg-1" data-testid="image-diff">
      <div className="flex h-9 shrink-0 items-center justify-center border-b border-border">
        <div
          role="radiogroup"
          aria-label={t("diff.image.mode")}
          className="flex rounded-ui bg-bg-2 p-0.5"
        >
          {MODES.map((m) => (
            <button
              key={m}
              role="radio"
              aria-checked={mode === m}
              disabled={!both && m !== "side"}
              className={`h-6 rounded-[4px] px-2 text-[0.885rem] disabled:opacity-40 ${
                mode === m ? "bg-bg-4 text-fg-0" : "text-fg-2 enabled:hover:text-fg-0"
              }`}
              onClick={() => setDiffPref({ imageDiffMode: m })}
            >
              {t(`diff.image.${m}`)}
            </button>
          ))}
        </div>
      </div>
      <div ref={stage} className="relative min-h-0 flex-1 overflow-auto">
        {!images.data ? (
          <div className="flex h-full items-center justify-center text-fg-3">…</div>
        ) : mode === "side" ? (
          <div className="grid h-full grid-cols-2 gap-4 p-4">
            {(
              [
                ["before", images.data.old, oldDims, setOldDims, oldSize, "diff.image.added"],
                ["after", images.data.new, newDims, setNewDims, newSize, "diff.image.deleted"],
              ] as const
            ).map(([side, src, d, set, bytes, missing]) => (
              <figure
                key={side}
                className="flex min-h-0 flex-col items-center justify-center gap-2"
              >
                {src ? (
                  <img
                    src={src}
                    alt={t(`diff.${side}`)}
                    onLoad={(e) => dims(e)(set)}
                    // Leaves room for the caption below.
                    className="max-h-[calc(100%-2rem)] min-h-0 max-w-full object-contain"
                    style={CHECKERBOARD}
                  />
                ) : (
                  empty(t(missing))
                )}
                <figcaption>
                  {src ? (
                    <Meta label={t(`diff.${side}`)} dims={d} bytes={bytes} />
                  ) : (
                    <div className="text-center text-[0.885rem] text-fg-2">{t(`diff.${side}`)}</div>
                  )}
                </figcaption>
              </figure>
            ))}
          </div>
        ) : (
          <div className="flex min-h-full flex-col items-center justify-center gap-3 p-4">
            <div
              className="relative touch-none select-none"
              style={{
                ...(mode === "difference" ? { backgroundColor: "#000" } : CHECKERBOARD),
                width: box ? box.w * scale : undefined,
                height: box ? box.h * scale : undefined,
                cursor: mode === "swipe" ? "ew-resize" : undefined,
              }}
              onPointerDown={mode === "swipe" ? dragSplit : undefined}
            >
              <img
                src={images.data.old ?? ""}
                alt={t("diff.before")}
                draggable={false}
                onLoad={(e) => dims(e)(setOldDims)}
                className="absolute left-0 top-0 max-w-none"
                style={sized(oldDims)}
              />
              <img
                src={images.data.new ?? ""}
                alt={t("diff.after")}
                draggable={false}
                onLoad={(e) => dims(e)(setNewDims)}
                className="absolute left-0 top-0 max-w-none"
                style={{
                  ...sized(newDims),
                  ...(mode === "difference"
                    ? { mixBlendMode: "difference" }
                    : { clipPath: `inset(0 0 0 ${split}%)` }),
                }}
              />
              {mode === "swipe" && (
                <div
                  role="slider"
                  tabIndex={0}
                  aria-label={t("diff.image.slider")}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(split)}
                  onKeyDown={(e) => {
                    const step = e.shiftKey ? 10 : 2;
                    if (e.key === "ArrowLeft") setSplit((s) => Math.max(0, s - step));
                    if (e.key === "ArrowRight") setSplit((s) => Math.min(100, s + step));
                  }}
                  className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-accent outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  style={{ left: `${split}%` }}
                >
                  <span className="absolute left-1/2 top-1/2 h-6 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent bg-bg-1" />
                </div>
              )}
            </div>
            <div className="flex gap-6">
              <Meta label={t("diff.before")} dims={oldDims} bytes={oldSize} />
              <Meta label={t("diff.after")} dims={newDims} bytes={newSize} />
            </div>
            {mode === "difference" && (
              <p className="text-[0.885rem] text-fg-2">{t("diff.image.differenceHint")}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
