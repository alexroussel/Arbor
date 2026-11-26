/**
 * Central command registry. The same registry feeds keyboard shortcuts now, and the
 * command palette and menus in phase 1, so a command is declared exactly once.
 */
import { tinykeys } from "tinykeys";

export interface Command {
  id: string;
  /** i18n key of the title. */
  titleKey: string;
  /** tinykeys binding(s), e.g. `$mod+Alt+KeyF`. */
  keys?: string[];
  /** Allow the shortcut while typing in a text field. Default: false. */
  allowInInput?: boolean;
  enabled?: () => boolean;
  /** Keep out of the command palette (e.g. one of many numbered shortcuts). */
  hidden?: boolean;
  run: () => void;
}

/** An entry of the command palette contributed by a feature (branches, files, tabs…). */
export interface PaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  /** Section key, translated as `palette.groups.<group>`. */
  group: string;
  keys?: string[];
  run: () => void;
}

const sources = new Map<string, () => PaletteItem[]>();

/** Contributes palette items, computed when the palette opens. */
export function registerPaletteSource(id: string, source: () => PaletteItem[]): () => void {
  sources.set(id, source);
  return () => {
    if (sources.get(id) === source) sources.delete(id);
  };
}

export function getPaletteItems(): PaletteItem[] {
  return [...sources.values()].flatMap((source) => source());
}

const registry = new Map<string, Command>();
const listeners = new Set<() => void>();

export function registerCommand(command: Command): () => void {
  registry.set(command.id, command);
  listeners.forEach((l) => l());
  return () => {
    if (registry.get(command.id) === command) registry.delete(command.id);
    listeners.forEach((l) => l());
  };
}

export function getCommands(): Command[] {
  return [...registry.values()];
}

export function runCommand(id: string): boolean {
  const cmd = registry.get(id);
  if (!cmd || (cmd.enabled && !cmd.enabled())) return false;
  cmd.run();
  return true;
}

export function onRegistryChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && !["checkbox", "radio", "button"].includes(target.type))
  );
}

/** Binds every registered command's keys on `target`; re-binds when the registry changes. */
export function bindCommandKeys(target: Window | HTMLElement = window): () => void {
  let unbind = () => {};
  const bind = () => {
    unbind();
    const map: Record<string, (e: KeyboardEvent) => void> = {};
    for (const cmd of registry.values()) {
      for (const key of cmd.keys ?? []) {
        map[key] = (e) => {
          if (!cmd.allowInInput && isTextInput(e.target)) return;
          if (cmd.enabled && !cmd.enabled()) return;
          e.preventDefault();
          cmd.run();
        };
      }
    }
    // tinykeys v4 skips events from text fields by default; we filter per command instead.
    unbind = tinykeys(target, map, { ignore: () => false });
  };
  bind();
  const off = onRegistryChange(bind);
  return () => {
    off();
    unbind();
  };
}
