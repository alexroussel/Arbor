import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindCommandKeys,
  findKeyConflict,
  getCommands,
  registerCommand,
  runCommand,
  setKeyOverrides,
} from "./commands";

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

describe("key overrides", () => {
  afterEach(() => setKeyOverrides({}));

  it("rebinds a command and reports conflicts", () => {
    const run = vi.fn();
    offs.push(registerCommand({ id: "t.r", titleKey: "x", keys: ["Control+KeyK"], run }));
    offs.push(registerCommand({ id: "t.s", titleKey: "y", keys: ["Control+KeyJ"], run: vi.fn() }));
    offs.push(bindCommandKeys(window));

    setKeyOverrides({ "t.r": ["Control+Alt+KeyM"] });
    const cmd = getCommands().find((c) => c.id === "t.r");
    expect(cmd?.keys).toEqual(["Control+Alt+KeyM"]);
    expect(cmd?.defaultKeys).toEqual(["Control+KeyK"]);
    expect(cmd?.customized).toBe(true);

    press(document.body, { code: "KeyK", key: "k", ctrlKey: true });
    expect(run).not.toHaveBeenCalled();
    press(document.body, { code: "KeyM", key: "m", ctrlKey: true, altKey: true });
    expect(run).toHaveBeenCalledOnce();

    expect(findKeyConflict("Control+KeyJ")?.id).toBe("t.s");
    expect(findKeyConflict("Alt+Control+KeyM")?.id).toBe("t.r");
    expect(findKeyConflict("Control+Alt+KeyM", "t.r")).toBeNull();
  });

  it("an empty override removes the shortcut", () => {
    const run = vi.fn();
    offs.push(registerCommand({ id: "t.u", titleKey: "x", keys: ["Control+KeyU"], run }));
    offs.push(bindCommandKeys(window));
    setKeyOverrides({ "t.u": [] });
    press(document.body, { code: "KeyU", key: "u", ctrlKey: true });
    expect(run).not.toHaveBeenCalled();
  });
});
