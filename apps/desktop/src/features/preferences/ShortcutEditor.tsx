import { useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, RotateCcw, X } from "lucide-react";
import { Kbd } from "@arbor/ui";
import { useUi } from "../../app/store";
import { findKeyConflict, getCommands, onRegistryChange } from "../../lib/commands";
import { bindingFromEvent, formatKeys, normalizeBinding } from "../../lib/keys";

/** True while a row listens for a new shortcut (Escape then cancels instead of closing). */
export let capturingKeys = false;

interface Conflict {
  binding: string;
  otherId: string;
  otherTitle: string;
}

const iconButton =
  "flex h-6 w-6 items-center justify-center rounded-[4px] text-fg-2 hover:bg-bg-3 hover:text-fg-0";

/** Every visible command with its shortcut; click the pencil and press keys to rebind. */
export function ShortcutEditor({ query }: { query: string }) {
  const { t } = useTranslation();
  const [, refresh] = useReducer((x: number) => x + 1, 0);
  useEffect(() => onRegistryChange(refresh), []);
  const overrides = useUi((s) => s.keyOverrides);
  const { setKeyOverride, resetKeyOverrides } = useUi.getState();
  const [editing, setEditing] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);

  useEffect(() => {
    capturingKeys = editing !== null;
    return () => {
      capturingKeys = false;
    };
  }, [editing]);

  const items = getCommands()
    .filter((c) => !c.hidden)
    .map((c) => ({ ...c, title: t(c.titleKey) }))
    .filter((c) => !query || c.title.toLowerCase().includes(query))
    .sort((a, b) => a.title.localeCompare(b.title));
  if (items.length === 0) return null;

  const assign = (id: string, binding: string, replace: boolean) => {
    const other = findKeyConflict(binding, id);
    if (other && !replace) {
      setConflict({ binding, otherId: other.id, otherTitle: t(other.titleKey) });
      return;
    }
    if (other) {
      const wanted = normalizeBinding(binding);
      setKeyOverride(
        other.id,
        (other.keys ?? []).filter((k) => normalizeBinding(k) !== wanted),
      );
    }
    setKeyOverride(id, [binding]);
    setConflict(null);
    setEditing(null);
  };

  return (
    <div>
      {items.map((c) => {
        const keys = (c.keys ?? []).filter((k) => !k.includes("Numpad")).slice(0, 2);
        const isEditing = editing === c.id;
        return (
          <div key={c.id} className="border-b border-[var(--border)]">
            <div className="group flex h-9 items-center gap-3">
              <span className="flex-1 truncate">
                {c.title}
                {c.customized && (
                  <span className="ml-2 text-[0.846rem] text-fg-3">{t("prefs.custom")}</span>
                )}
              </span>
              {isEditing ? (
                <div
                  // Focused on mount so the next key press is captured here.
                  ref={(el) => el?.focus()}
                  tabIndex={0}
                  role="textbox"
                  aria-label={t("prefs.pressKeys")}
                  onKeyDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey) {
                      setEditing(null);
                      setConflict(null);
                      return;
                    }
                    const binding = bindingFromEvent(e.nativeEvent);
                    if (binding) assign(c.id, binding, false);
                  }}
                  onBlur={() => {
                    if (!conflict) setEditing(null);
                  }}
                  className="flex h-7 min-w-44 items-center rounded-ui bg-bg-1 px-2 text-fg-2 ring-1 ring-accent outline-none"
                >
                  {conflict ? formatKeys(conflict.binding) : t("prefs.pressKeys")}
                </div>
              ) : (
                <span className="flex gap-1">
                  {keys.length ? (
                    keys.map((k) => <Kbd key={k}>{formatKeys(k)}</Kbd>)
                  ) : (
                    <span className="text-fg-3">{t("prefs.noShortcut")}</span>
                  )}
                </span>
              )}
              <span className="flex w-[78px] justify-end gap-0.5">
                {!isEditing && (
                  <button
                    className={iconButton}
                    aria-label={t("prefs.editShortcut", { name: c.title })}
                    title={t("prefs.editShortcut", { name: c.title })}
                    onClick={() => {
                      setConflict(null);
                      setEditing(c.id);
                    }}
                  >
                    <Pencil size={13} />
                  </button>
                )}
                {!isEditing && keys.length > 0 && (
                  <button
                    className={iconButton}
                    aria-label={t("prefs.removeShortcut", { name: c.title })}
                    title={t("prefs.removeShortcut", { name: c.title })}
                    onClick={() => setKeyOverride(c.id, [])}
                  >
                    <X size={13} />
                  </button>
                )}
                {!isEditing && c.customized && (
                  <button
                    className={iconButton}
                    aria-label={t("prefs.resetShortcut", { name: c.title })}
                    title={t("prefs.resetShortcut", { name: c.title })}
                    onClick={() => setKeyOverride(c.id, null)}
                  >
                    <RotateCcw size={13} />
                  </button>
                )}
              </span>
            </div>
            {isEditing && conflict && (
              <div className="mb-2 flex items-center gap-2 rounded-ui bg-[color-mix(in_srgb,var(--warning)_16%,transparent)] px-2.5 py-1.5 text-[0.923rem]">
                <span className="flex-1">
                  {t("prefs.conflict", {
                    keys: formatKeys(conflict.binding),
                    name: conflict.otherTitle,
                  })}
                </span>
                <button
                  className="rounded-[4px] px-2 py-0.5 font-medium text-accent hover:bg-bg-3"
                  // Keep focus (and the capture) from moving before the click lands.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => assign(c.id, conflict.binding, true)}
                >
                  {t("prefs.replace")}
                </button>
                <button
                  className="rounded-[4px] px-2 py-0.5 text-fg-1 hover:bg-bg-3"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setConflict(null);
                    setEditing(null);
                  }}
                >
                  {t("common.cancel")}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {!query && Object.keys(overrides).length > 0 && (
        <button
          className="mt-3 flex items-center gap-1.5 rounded-ui px-2 py-1 text-fg-1 hover:bg-bg-3 hover:text-fg-0"
          onClick={() => {
            setEditing(null);
            resetKeyOverrides();
          }}
        >
          <RotateCcw size={13} /> {t("prefs.resetAll")}
        </button>
      )}
    </div>
  );
}
