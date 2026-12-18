import type { Problem } from "./bindings";
import type { Backend } from "./types";

export type * from "./types";

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function createTauriBackend(): Promise<Backend> {
  const { commands, events } = await import("./bindings");
  return {
    commands,
    isMock: false,
    async onOpEvent(listener) {
      return events.opEvent.listen((e) => listener(e.payload));
    },
    async onRepoChanged(listener) {
      return events.repoChanged.listen((e) => listener(e.payload));
    },
    async onTerminalOutput(listener) {
      return events.terminalOutput.listen((e) => listener(e.payload));
    },
    async onTerminalExit(listener) {
      return events.terminalExit.listen((e) => listener(e.payload));
    },
    async onAiText(listener) {
      return events.aiText.listen((e) => listener(e.payload));
    },
    async onOpenRequested(listener) {
      return events.openRequested.listen((e) => listener(e.payload));
    },
  };
}

let backendPromise: Promise<Backend> | undefined;

/** Returns the real backend inside Tauri, the mock otherwise (or when `VITE_MOCK_IPC=1`). */
export function getBackend(): Promise<Backend> {
  if (!backendPromise) {
    const params = new URLSearchParams(globalThis.location?.search ?? "");
    const forceMock = import.meta.env.VITE_MOCK_IPC === "1" || !isTauri();
    // The mock (demo data) and the real bindings each load only when used, so neither
    // weighs on the other's startup.
    backendPromise = forceMock
      ? import("./mock").then(({ createMockBackend }) =>
          createMockBackend({
            gitMissing: params.has("mock-git-missing"),
            large: params.has("mock-large"),
            media: params.has("mock-media"),
            // `?mock-clone=<url>` plays an `arbor://clone` link received at startup.
            openRequests: params.has("mock-clone")
              ? [{ kind: "clone", url: params.get("mock-clone") ?? "" }]
              : [],
          }),
        )
      : createTauriBackend();
  }
  return backendPromise;
}

/** Error thrown by `unwrap` when a command returns `{ status: "error" }`. */
export class IpcFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
    /** A common git failure the backend recognized, with a human explanation and maybe a fix. */
    public readonly problem?: Problem,
  ) {
    super(message);
    this.name = "IpcFailure";
  }
}

export function unwrap<T>(
  result:
    | { status: "ok"; data: T }
    | { status: "error"; error: { code: string; message: string; problem?: Problem | null } },
): T {
  if (result.status === "ok") return result.data;
  throw new IpcFailure(result.error.code, result.error.message, result.error.problem ?? undefined);
}

/** Test hook: replace the backend. */
export function setBackendForTests(backend: Backend) {
  backendPromise = Promise.resolve(backend);
}
