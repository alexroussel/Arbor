import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setBackendForTests, type OpenRequest } from "../../ipc";
import { createMockBackend } from "../../ipc/mock";
import { useUi } from "../../app/store";
import { OpenRequests } from "./OpenRequests";

function mount(openRequests: OpenRequest[]) {
  setBackendForTests(createMockBackend({ latencyMs: 0, openRequests }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OpenRequests />
    </QueryClientProvider>,
  );
}

describe("OpenRequests", () => {
  beforeEach(() => {
    const first = useUi.getState().tabs[0];
    useUi.setState({ tabs: first ? [first] : [], activeTabId: first?.id ?? "" });
  });

  it("opens a folder given at startup in a tab", async () => {
    mount([{ kind: "open", path: "/code/linked-repo" }]);
    await waitFor(() =>
      expect(
        useUi.getState().tabs.some((t) => t.kind === "repo" && t.repo.path === "/code/linked-repo"),
      ).toBe(true),
    );
  });

  it("fills the clone dialog from a link without cloning", async () => {
    mount([{ kind: "clone", url: "https://example.com/team/app.git" }]);
    expect(await screen.findByDisplayValue("https://example.com/team/app.git")).toBeTruthy();
  });
});
