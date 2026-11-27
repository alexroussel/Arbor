import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderInput } from "lucide-react";
import { useOpenRepository } from "../features/welcome/useRepoActions";

/**
 * Opens repositories dropped on the window (Tauri's native drop event carries their paths;
 * browsers do not expose paths, so the mock backend has no drop support).
 */
export function FolderDrop() {
  const { t } = useTranslation();
  const open = useOpenRepository();
  const [over, setOver] = useState(false);
  const latest = useRef(open);
  useLayoutEffect(() => {
    latest.current = open;
  });

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import("@tauri-apps/api/webview").then(async ({ getCurrentWebview }) => {
      const off = await getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") setOver(true);
        else if (payload.type === "leave") setOver(false);
        else if (payload.type === "drop") {
          setOver(false);
          payload.paths.forEach((p) => latest.current.mutate(p));
        }
      });
      if (disposed) off();
      else unlisten = off;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  if (!over) return null;
  return (
    <div className="pointer-events-none fixed inset-2 z-50 flex items-center justify-center rounded-[12px] border-2 border-dashed border-accent bg-[var(--overlay)]">
      <div className="flex items-center gap-3 rounded-ui bg-bg-2 px-5 py-3.5 text-[1.077rem] shadow-ui">
        <FolderInput size={20} className="text-accent" />
        {t("welcome.dropToOpen")}
      </div>
    </div>
  );
}
