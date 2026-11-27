import type { commands, OpEvent, RepoChanged } from "./bindings";

export type Commands = typeof commands;
export type OpEventListener = (event: OpEvent) => void;
export type RepoChangedListener = (event: RepoChanged) => void;

export interface Backend {
  commands: Commands;
  /** Subscribes to `op-event`. Returns an unsubscribe function. */
  onOpEvent(listener: OpEventListener): Promise<() => void>;
  /** Subscribes to `repo-changed` (file watcher). Returns an unsubscribe function. */
  onRepoChanged(listener: RepoChangedListener): Promise<() => void>;
  /** `true` when served by the in-browser mock. */
  isMock: boolean;
}

export type * from "./bindings";
