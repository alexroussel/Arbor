import { beforeEach, describe, expect, it, vi } from "vitest";
import { setBackendForTests } from "../../ipc";
import { createMockBackend } from "../../ipc/mock";
import { useToasts } from "../../components/Toaster";
import { checkForUpdates, useUpdates } from "./useUpdates";

function backend(overrides: Record<string, unknown>) {
  const b = createMockBackend({ latencyMs: 0 });
  Object.assign(b.commands, overrides);
  setBackendForTests(b);
  return b;
}

describe("checkForUpdates", () => {
  beforeEach(() => {
    useUpdates.setState({ supported: null, checking: false, installing: false, offer: null });
    useToasts.setState({ toasts: [] });
  });

  it("offers a newer version", async () => {
    backend({});
    await checkForUpdates();
    expect(useUpdates.getState().offer?.version).toBe("0.2.0");
  });

  it("says the app is up to date only when the user asked", async () => {
    const result = { status: "ok", data: { current: "0.1.0", available: null } };
    backend({ checkForUpdate: async () => result });
    await checkForUpdates(true);
    expect(useToasts.getState().toasts).toHaveLength(0);
    await checkForUpdates();
    expect(useToasts.getState().toasts[0]?.message).toContain("0.1.0");
  });

  it("never asks the server from a build that cannot update", async () => {
    const check = vi.fn();
    backend({ updatesAvailable: async () => false, checkForUpdate: check });
    await checkForUpdates(true);
    await checkForUpdates();
    expect(check).not.toHaveBeenCalled();
    expect(useToasts.getState().toasts).toHaveLength(1);
  });
});
