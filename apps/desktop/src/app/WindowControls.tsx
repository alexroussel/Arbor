import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Minus, Square, X } from "lucide-react";
import { getBackend } from "../ipc";
import { isMac } from "../lib/keys";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/** On macOS the window keeps its native traffic lights over the tab bar (`tauri.macos.conf.json`). */
export const trafficLights = inTauri && isMac();
const drawn = inTauri && !isMac();
/** Emitted by the native snap layouts overlay (see `snap.rs`). */
const HOVER_EVENT = "window:maximize-hover";

/**
 * Minimize, maximize/restore and close, drawn by the app because the window has no native
 * title bar (Windows, Linux). Hidden in the browser (mock backend), where there is no window
 * to control, and on macOS, which keeps its own buttons.
 *
 * On Windows a native overlay sits over the maximize button so Windows 11 offers its snap
 * layouts on hover; it handles that button's clicks and reports the hover state back here.
 */
export function WindowControls() {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);
  const [maxHover, setMaxHover] = useState(false);
  const maxRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!drawn) return;
    const offs: (() => void)[] = [];
    let alive = true;
    const keep = (off: () => void) => (alive ? offs.push(off) : off());

    // Keep the native overlay over the maximize button.
    const place = () => {
      const r = maxRef.current?.getBoundingClientRect();
      void getBackend().then((b) =>
        b.commands.snapOverlay(
          r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null,
        ),
      );
    };
    const observer = new ResizeObserver(place);
    observer.observe(document.documentElement);
    if (maxRef.current) observer.observe(maxRef.current);
    window.addEventListener("resize", place);
    keep(() => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      void getBackend().then((b) => b.commands.snapOverlay(null));
    });

    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      const sync = async () => {
        if (alive) setMaximized(await win.isMaximized());
        place();
      };
      await sync();
      keep(await win.onResized(() => void sync()));
      keep(await win.listen<boolean>(HOVER_EVENT, (e) => setMaxHover(e.payload)));
    });
    return () => {
      alive = false;
      offs.forEach((off) => off());
    };
  }, []);

  if (!drawn) return null;
  const run = (action: "minimize" | "toggleMaximize" | "close") =>
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow()[action](),
    );
  const base =
    "flex h-full w-[46px] items-center justify-center text-fg-2 transition-colors duration-150";
  const hover = "hover:bg-bg-3 hover:text-fg-0";
  return (
    <div className="-mr-2 ml-1 flex h-full self-stretch">
      <button
        onClick={() => run("minimize")}
        aria-label={t("window.minimize")}
        className={`${base} ${hover}`}
      >
        <Minus size={15} strokeWidth={1.5} />
      </button>
      <button
        ref={maxRef}
        onClick={() => run("toggleMaximize")}
        aria-label={t(maximized ? "window.restore" : "window.maximize")}
        className={`${base} ${hover} ${maxHover ? "bg-bg-3 text-fg-0" : ""}`}
      >
        {maximized ? (
          <Copy size={12} strokeWidth={1.5} className="-scale-x-100" />
        ) : (
          <Square size={12} strokeWidth={1.5} />
        )}
      </button>
      <button
        onClick={() => run("close")}
        aria-label={t("window.close")}
        className={`${base} hover:bg-[#c42b1c] hover:text-white`}
      >
        <X size={16} strokeWidth={1.5} />
      </button>
    </div>
  );
}
