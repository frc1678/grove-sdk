import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GroveLinkProps } from "./GroveShell";
import {
  GroveSettings,
  resolveSettingsSection,
  RosterMirrorCard,
  SettingsCard,
  SettingsRow,
  type GroveSettingsSection,
} from "./GroveSettings";

function Link({ to, ...props }: GroveLinkProps) {
  return <a href={to} {...props} />;
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(cleanup);

const SECTIONS: GroveSettingsSection[] = [
  { key: "notifications", label: "My notifications", group: "Personal", content: <div>Notifications pane</div> },
  { key: "general", label: "General", group: "General", content: <div>General pane</div> },
  { key: "slack", label: "Slack", group: "Integrations", content: <div>Slack pane</div> },
  { key: "roster", label: "Roster mirror", group: "System", content: <div>Roster pane</div> },
];

describe("resolveSettingsSection", () => {
  test("returns requested visible section and falls back to first visible when missing or hidden", () => {
    const list: GroveSettingsSection[] = [
      { key: "a", label: "A", hidden: true },
      { key: "b", label: "B" },
      { key: "c", label: "C" },
    ];
    expect(resolveSettingsSection(list, "c")?.key).toBe("c");
    expect(resolveSettingsSection(list, "a")?.key).toBe("b");
    expect(resolveSettingsSection(list, "missing")?.key).toBe("b");
    expect(resolveSettingsSection([{ key: "a", label: "A", hidden: true }], "a")).toBeUndefined();
  });
});

describe("GroveSettings", () => {
  test("renders grouped desktop sidebar and switches sections via onSelect", () => {
    const onSelect = vi.fn();
    render(<GroveSettings sections={SECTIONS} active="slack" onSelect={onSelect} />);

    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getByText("Personal")).toBeTruthy();
    expect(within(nav).getByText("Integrations")).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Slack" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("Slack pane")).toBeTruthy();

    fireEvent.click(within(nav).getByRole("button", { name: "General" }));
    expect(onSelect).toHaveBeenCalledWith("general");
  });

  test("renders router links with default and custom paths", () => {
    const sections: GroveSettingsSection[] = [
      { key: "general", label: "General", group: "General" },
      { key: "screens", label: "Screens", group: "System", to: "/settings/tvs" },
    ];
    render(
      <GroveSettings sections={sections} active="general" link={Link}>
        <div>Outlet body</div>
      </GroveSettings>,
    );

    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getByRole("link", { name: "General" }).getAttribute("href")).toBe("/settings/general");
    expect(within(nav).getByRole("link", { name: "General" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Screens" }).getAttribute("href")).toBe("/settings/tvs");
    expect(screen.getByText("Outlet body")).toBeTruthy();
  });

  test("opens mobile picker menu and calls onSelect", () => {
    const onSelect = vi.fn();
    render(<GroveSettings sections={SECTIONS} active="notifications" onSelect={onSelect} />);

    const picker = screen.getByRole("button", { name: "Settings section: My notifications" });
    fireEvent.click(picker);

    const menu = screen.getByRole("menu", { name: "Settings section: My notifications" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Roster mirror" }));
    expect(onSelect).toHaveBeenCalledWith("roster");
  });

  test("omits sidebar and picker when only one visible section exists", () => {
    const sections: GroveSettingsSection[] = [
      { key: "roster", label: "Roster mirror", content: <div>Only pane</div> },
      { key: "hidden", label: "Hidden", hidden: true, content: <div>Hidden pane</div> },
    ];
    render(<GroveSettings sections={sections} />);

    expect(screen.queryByRole("navigation", { name: "Settings sections" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Settings section:/ })).toBeNull();
    expect(screen.getByText("Only pane")).toBeTruthy();
  });
});

describe("SettingsCard and SettingsRow", () => {
  test("renders title, description, actions, and labelled rows", () => {
    render(
      <SettingsCard title="Stale work" description="Flag quiet tasks." actions={<button type="button">Save</button>} divided>
        <SettingsRow label="Quiet days" hint="Days before nudging." htmlFor="quiet-days">
          <input id="quiet-days" defaultValue="7" />
        </SettingsRow>
      </SettingsCard>,
    );

    expect(screen.getByRole("heading", { name: "Stale work" })).toBeTruthy();
    expect(screen.getByText("Flag quiet tasks.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.getByLabelText("Quiet days")).toBeTruthy();
    expect(screen.getByText("Days before nudging.")).toBeTruthy();
  });
});

describe("RosterMirrorCard", () => {
  test("shows sync summary and triggers onSync with success callback", async () => {
    const onSync = vi.fn().mockResolvedValue({ added: 2, updated: 3, removed: 1 });
    const onSuccess = vi.fn();
    render(
      <RosterMirrorCard
        lastSync={{ syncedAt: Date.UTC(2026, 2, 1, 12, 0, 0), year: 2026, added: 1, updated: 4, removed: 0 }}
        onSync={onSync}
        onSuccess={onSuccess}
      />,
    );

    expect(screen.getByText(/1 added, 4 updated, 0 removed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("Synced: 2 added, 3 updated, 1 removed"));
  });

  test("renders error state from lastSync and calls onError when sync fails", async () => {
    const err = new Error("Grove unreachable");
    const onSync = vi.fn().mockRejectedValue(err);
    const onError = vi.fn();
    render(
      <RosterMirrorCard
        lastSync={{ syncedAt: Date.UTC(2026, 2, 1, 12, 0, 0), year: 2026, added: 0, updated: 0, removed: 0, error: "502 Bad Gateway" }}
        onSync={onSync}
        onError={onError}
      />,
    );

    expect(screen.getByText(/failed — 502 Bad Gateway/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(err));
  });
});
