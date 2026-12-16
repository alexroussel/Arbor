import type {
  AiText,
  commands,
  OpenRequested,
  OpEvent,
  RepoChanged,
  TerminalExit,
  TerminalOutput,
} from "./bindings";

export type Commands = typeof commands;
export type OpEventListener = (event: OpEvent) => void;
export type RepoChangedListener = (event: RepoChanged) => void;

export interface Backend {
  commands: Commands;
  /** Subscribes to `op-event`. Returns an unsubscribe function. */
  onOpEvent(listener: OpEventListener): Promise<() => void>;
  /** Subscribes to `repo-changed` (file watcher). Returns an unsubscribe function. */
  onRepoChanged(listener: RepoChangedListener): Promise<() => void>;
  /** Subscribes to `terminal-output` (text printed by integrated terminals). */
  onTerminalOutput(listener: (event: TerminalOutput) => void): Promise<() => void>;
  /** Subscribes to `terminal-exit` (a terminal's shell ended). */
  onTerminalExit(listener: (event: TerminalExit) => void): Promise<() => void>;
  /** Pieces of an AI answer while it is written. */
  onAiText(listener: (event: AiText) => void): Promise<() => void>;
  /** New folders or `arbor://` links wait in `takeOpenRequests`. */
  onOpenRequested(listener: (event: OpenRequested) => void): Promise<() => void>;
  /** `true` when served by the in-browser mock. */
  isMock: boolean;
}

export type * from "./bindings";
