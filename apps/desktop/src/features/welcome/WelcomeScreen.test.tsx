import { beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "../../app/App";
import { setBackendForTests } from "../../ipc";
import { createMockBackend } from "../../ipc/mock";
import { useUi } from "../../app/store";

function renderApp() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <App />
    </QueryClientProvider>,
  );
}

describe("welcome screen", () => {
  beforeEach(() => {
    setBackendForTests(createMockBackend({ latencyMs: 0 }));
    useUi.setState({ tabs: [{ id: "w", kind: "welcome" }], activeTabId: "w", onboarded: true });
  });

  it("starts with the first-run setup on a fresh install, until it is skipped", async () => {
    const user = userEvent.setup();
    useUi.setState({ onboarded: false });
    renderApp();
    expect(screen.getByTestId("onboarding")).toBeInTheDocument();
    await user.click(screen.getByTestId("onboarding-skip"));
    await waitFor(() => expect(screen.queryByTestId("onboarding")).not.toBeInTheDocument());
    expect(useUi.getState().onboarded).toBe(true);
  });

  it("shows actions and recent repositories", async () => {
    renderApp();
    expect(screen.getByRole("heading", { name: "Welcome to Arbor" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /open a repository/i })).toBeInTheDocument();
    expect(await screen.findByText("lumen-api")).toBeInTheDocument();
    expect(screen.getByText("Folder not found")).toBeInTheDocument();
  });

  it("filters recent repositories with Ctrl+Alt+F", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByText("lumen-api");
    await user.keyboard("{Control>}{Alt>}f{/Alt}{/Control}");
    const search = screen.getByRole("textbox", { name: "Search repositories" });
    expect(search).toHaveFocus();
    await user.keyboard("tide");
    const list = screen.getByRole("list");
    // Filtered-out rows animate out before leaving the DOM.
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
  });

  it("opens a recent repository in the current tab", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByText("lumen-api"));
    expect(await screen.findByTestId("repo-view")).toBeInTheDocument();
    expect(useUi.getState().tabs[0]).toMatchObject({ kind: "repo" });
  });

  it("shows the git help screen when git is missing", async () => {
    setBackendForTests(createMockBackend({ latencyMs: 0, gitMissing: true }));
    renderApp();
    expect(await screen.findByRole("heading", { name: "Git is required" })).toBeInTheDocument();
  });
});
