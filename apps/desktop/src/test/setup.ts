import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";
import i18n from "../i18n";

afterEach(cleanup);

// jsdom has no layout: give components a no-op ResizeObserver and a 2D context stub.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
HTMLCanvasElement.prototype.getContext = (() => null) as never;

await i18n.changeLanguage("en");
