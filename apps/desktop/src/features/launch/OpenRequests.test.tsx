import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setBackendForTests, type OpenRequest } from "../../ipc";
import { createMockBackend } from "../../ipc/mock";
import { useUi } from "../../app/store";
import { OpenRequests } from "./OpenRequests";
import { DialogHost } from "../../components/Prompt";
import "../../i18n";

function mount(openRequests: OpenRequest[]) {
  setBackendForTests(createMockBackend({ latencyMs: 0, openRequests }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OpenRequests />
      <DialogHost />
    </QueryClientProvider>,
  );
}

describe("OpenRequests", () => {
  beforeEach(() => {
    const first = useUi.getState().tabs[0];
    useUi.setState({ tabs: first ? [first] : [], activeTabId: first?.id ?? "" });
  });

  it("opens a folder given at startup in a tab", async () => {
    mount([{ kind: "open", path: "/code/linked-repo", fromLink: false }]);
    await waitFor(() =>
      expect(
        useUi.getState().tabs.some((t) => t.kind === "repo" && t.repo.path === "/code/linked-repo"),
      ).toBe(true),
    );
  });

  it("asks before opening a folder chosen by a link", async () => {
    mount([{ kind: "open", path: "/code/from-a-link", fromLink: true }]);
    expect(await screen.findByText("/code/from-a-link")).toBeTruthy();
    const opened = () =>
      useUi.getState().tabs.some((t) => t.kind === "repo" && t.repo.path === "/code/from-a-link");
    expect(opened()).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(opened()).toBe(true));
  });

  it("fills the clone dialog from a link without cloning", async () => {
    mount([{ kind: "clone", url: "https://example.com/team/app.git" }]);
    expect(await screen.findByDisplayValue("https://example.com/team/app.git")).toBeTruthy();
  });
});
