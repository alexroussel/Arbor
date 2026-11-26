import { afterEach, describe, expect, it, vi } from "vitest";
import { bindCommandKeys, getCommands, registerCommand, runCommand } from "./commands";

const offs: (() => void)[] = [];
afterEach(() => offs.splice(0).forEach((f) => f()));

const press = (target: EventTarget, init: KeyboardEventInit) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));

describe("command registry", () => {
  it("registers, runs and unregisters", () => {
    const run = vi.fn();
    const off = registerCommand({ id: "t.a", titleKey: "x", run });
    expect(getCommands().some((c) => c.id === "t.a")).toBe(true);
    expect(runCommand("t.a")).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    off();
    expect(runCommand("t.a")).toBe(false);
  });

  it("honours enabled()", () => {
    const run = vi.fn();
    offs.push(registerCommand({ id: "t.b", titleKey: "x", run, enabled: () => false }));
    expect(runCommand("t.b")).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("binds keys and skips text inputs unless allowed", () => {
    const run = vi.fn();
    const runAnywhere = vi.fn();
    offs.push(registerCommand({ id: "t.c", titleKey: "x", keys: ["Control+KeyK"], run }));
    offs.push(
      registerCommand({
        id: "t.d",
        titleKey: "x",
        keys: ["Control+KeyL"],
        allowInInput: true,
        run: runAnywhere,
      }),
    );
    offs.push(bindCommandKeys(window));

    press(window, { key: "k", code: "KeyK", ctrlKey: true });
    expect(run).toHaveBeenCalledOnce();

    const input = document.createElement("input");
    document.body.append(input);
    press(input, { key: "k", code: "KeyK", ctrlKey: true });
    expect(run).toHaveBeenCalledOnce();
    press(input, { key: "l", code: "KeyL", ctrlKey: true });
    expect(runAnywhere).toHaveBeenCalledOnce();
    input.remove();
  });
});
