import { describe, expect, it } from "vitest";
import { EarlyEvents } from "./early";

describe("EarlyEvents", () => {
  it("replays output and exit that came before the id was known, once", () => {
    const early = new EarlyEvents();
    early.addOutput(3, "\x1b[6n");
    early.addOutput(4, "other");
    early.addOutput(3, "PS> ");
    early.addExit(3, 0);
    expect(early.take(3)).toEqual({ output: "\x1b[6nPS> ", exited: true, code: 0 });
    expect(early.take(3)).toEqual({ output: "", exited: false, code: null });
    expect(early.take(4).output).toBe("other");
  });

  it("keeps a bounded amount of output", () => {
    const early = new EarlyEvents(5);
    early.addOutput(1, "abc");
    early.addOutput(2, "defg");
    early.addOutput(1, "de");
    expect(early.take(1).output).toBe("abcde");
    early.addOutput(2, "12345");
    expect(early.take(2).output).toBe("12345");
  });
});
