import type { commands, OpEvent } from "./bindings";

export type Commands = typeof commands;
export type OpEventListener = (event: OpEvent) => void;

export interface Backend {
  commands: Commands;
  /** Subscribes to `op-event`. Returns an unsubscribe function. */
  onOpEvent(listener: OpEventListener): Promise<() => void>;
  /** `true` when served by the in-browser mock. */
  isMock: boolean;
}

export type * from "./bindings";
