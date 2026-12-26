import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const practice = vi.hoisted(() => ({ sandbox: undefined as undefined | import("../sandbox/sandbox").Sandbox }));
const state = vi.hoisted(() => ({
  seen: null as number | null | undefined,
  recorded: [] as number[],
}));

vi.mock("convex/react", () => ({
  useQuery: () => state.seen,
  useMutation: () => async (args: { version: number }) => {
    state.recorded.push(args.version);
    return null;
  },
}));
vi.mock("./provider", () => ({ useGrove: () => ({ appName: "Chime", app: { sandbox: practice.sandbox } }) }));
vi.mock("./guards", () => ({ useMe: () => ({ status: "active" }) }));

const { GroveTutorial } = await import("./GroveTutorial");
const { Sandbox } = await import("../sandbox/sandbox");
const { TutorialProvider } = await import("./tutorialChrome");
const { useOpenChangelog, useTutorialLabel } = await import("./tutorialSlot");

const seenVersion = "tutorial:seenVersion" as unknown as FunctionReference<
  "query",
  "public",
  Record<string, never>,
  number | null
>;
const markSeen = "tutorial:markSeen" as unknown as FunctionReference<
  "mutation",
  "public",
  { version: number },
  null
>;

const slides = [
  { title: "Welcome to Chime", body: "first slide" },
  { title: "RSVP in one tap", body: "second slide" },
];
const changelog = [
  { version: 2, changes: ["RSVPs from the calendar view"] },
  { version: 3, title: "Make-ups", changes: ["Make up a missed meeting"] },
];

// jsdom has <dialog> but not its modal API.
beforeEach(() => {
  state.seen = null;
  state.recorded = [];
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(cleanup);

function mount(seen: number | null) {
  state.seen = seen;
  render(
    <GroveTutorial
      version={3}
      slides={slides}
      changelog={changelog}
      seenVersion={seenVersion}
      markSeen={markSeen}
    />,
  );
  return screen.getByRole("dialog", { hidden: true }) as HTMLDialogElement;
}

describe("a changelog the app imports when it is wanted", () => {
  const settle = () => act(async () => undefined);
  let openHistory: (() => void) | null = null;
  function Menu() {
    openHistory = useOpenChangelog();
    return null;
  }
  async function mountLater(seen: number | null, load: () => Promise<typeof changelog>) {
    state.seen = seen;
    render(
      <TutorialProvider>
        <Menu />
        <GroveTutorial version={3} changelog={() => load()} seenVersion={seenVersion} markSeen={markSeen} />
      </TutorialProvider>,
    );
    await settle();
    return screen.getByRole("dialog", { hidden: true }) as HTMLDialogElement;
  }

  test("someone up to date never downloads it, until they open What's new", async () => {
    const load = vi.fn(async () => changelog);
    const dialog = await mountLater(3, load);
    expect(load).not.toHaveBeenCalled();
    expect(dialog.open).toBe(false);
    act(() => openHistory!());
    expect(dialog.open).toBe(true);
    expect(screen.getByRole("status", { hidden: true }).textContent).toBe("Loading…");
    await settle();
    expect(screen.getByText("RSVPs from the calendar view")).toBeDefined();
  });

  test("someone behind is shown what they missed once it is here", async () => {
    const load = vi.fn(async () => changelog);
    const dialog = await mountLater(2, load);
    expect(load).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(true);
    expect(screen.getByText("Make up a missed meeting")).toBeDefined();
    expect(screen.queryByText("RSVPs from the calendar view")).toBeNull();
  });

  test("one that does not come opens nothing by itself, and says so when asked for", async () => {
    const load = vi.fn(async () => Promise.reject(new Error("gone")));
    const dialog = await mountLater(2, load);
    expect(load).toHaveBeenCalledOnce();
    expect(dialog.open).toBe(false);
    act(() => openHistory!());
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status", { hidden: true }).textContent).toContain("didn't load");
  });
});

describe("GroveTutorial", () => {
  test("a first visit opens the tutorial", () => {
    const dialog = mount(null);
    expect(dialog.open).toBe(true);
    expect(screen.getByRole("heading", { hidden: true, level: 2 }).textContent).toBe(
      "Welcome to Chime",
    );
  });

  test("a returning visitor after a bump sees what changed since their version, not the tutorial", () => {
    const dialog = mount(1);
    expect(dialog.open).toBe(true);
    expect(screen.getByRole("heading", { hidden: true, level: 2 }).textContent).toBe("What's new");
    expect(screen.getByText("Chime · V03")).toBeDefined();
    expect(screen.getByText("Make up a missed meeting")).toBeDefined();
    expect(screen.getByText("RSVPs from the calendar view")).toBeDefined();
    expect(screen.queryByText("first slide")).toBeNull();
  });

  test("only the versions they missed", () => {
    mount(2);
    expect(screen.getByText("Make up a missed meeting")).toBeDefined();
    expect(screen.queryByText("RSVPs from the calendar view")).toBeNull();
  });

  test("Got it records the current version, so it is shown once", async () => {
    const dialog = mount(1);
    await act(async () => fireEvent.click(screen.getByText("Got it")));
    expect(state.recorded).toEqual([3]);
    expect(dialog.open).toBe(false);
  });

  test("the tutorial is still one tap away from the changelog", () => {
    mount(1);
    fireEvent.click(screen.getByText("See the tutorial"));
    expect(screen.getByRole("heading", { hidden: true, level: 2 }).textContent).toBe(
      "Welcome to Chime",
    );
  });

  test("someone already on this version sees nothing", () => {
    expect(mount(3).open).toBe(false);
  });

  test("the changelog the menu opens holds every version, marking the ones missed", () => {
    state.seen = 2;
    function WhatsNew() {
      const open = useOpenChangelog();
      return open === null ? null : (
        <button type="button" onClick={open}>
          menu: What's new
        </button>
      );
    }
    const { rerender } = render(
      <TutorialProvider>
        <WhatsNew />
        <GroveTutorial
          version={3}
          slides={slides}
          changelog={[...changelog, { version: 4, changes: ["Not shipped yet"] }]}
          seenVersion={seenVersion}
          markSeen={markSeen}
        />
      </TutorialProvider>,
    );
    // The bump opened the note with only what was missed; closing it
    // records version 3, and the query answers 3 from then on.
    fireEvent.click(screen.getByText("Got it"));
    state.seen = 3;
    rerender(
      <TutorialProvider>
        <WhatsNew />
        <GroveTutorial
          version={3}
          slides={slides}
          changelog={[...changelog, { version: 4, changes: ["Not shipped yet"] }]}
          seenVersion={seenVersion}
          markSeen={markSeen}
        />
      </TutorialProvider>,
    );
    fireEvent.click(screen.getByText("menu: What's new"));
    expect(screen.getByText("Make up a missed meeting")).toBeDefined();
    expect(screen.getByText("RSVPs from the calendar view")).toBeDefined();
    expect(screen.queryByText("Not shipped yet")).toBeNull();
    expect(screen.getAllByText("New")).toHaveLength(1);
  });

  test("the note after a bump links to the rest of the history", () => {
    mount(2);
    expect(screen.getByText("See every version")).toBeDefined();
  });

  test("with a tour, a first visit starts the tour instead of the slides", () => {
    state.seen = null;
    render(
      <GroveTutorial
        version={3}
        slides={slides}
        tour={[{ title: "Welcome to the tour", body: "step one" }]}
        changelog={changelog}
        seenVersion={seenVersion}
        markSeen={markSeen}
      />,
    );
    expect(screen.getByText("Welcome to the tour")).toBeDefined();
    const slidesDialog = screen
      .getAllByRole("dialog", { hidden: true })
      .find((dialog) => dialog.getAttribute("aria-label") !== "Chime tour") as HTMLDialogElement;
    expect(slidesDialog.open).toBe(false);
  });

  test("the tour keeps out of the way while a hands-on tutorial runs, and opens after", () => {
    state.seen = null;
    const sandbox = new Sandbox();
    practice.sandbox = sandbox;
    sandbox.enter();
    try {
      render(
        <GroveTutorial
          version={3}
          tour={[{ title: "Welcome to the tour", body: "step one" }]}
          seenVersion={seenVersion}
          markSeen={markSeen}
        />,
      );
      expect(screen.queryByText("Welcome to the tour")).toBeNull();
      act(() => sandbox.exit());
      expect(screen.getByText("Welcome to the tour")).toBeDefined();
    } finally {
      practice.sandbox = undefined;
    }
  });

  test("with a tour, the menu's way back in is called Take the tour", () => {
    state.seen = 3;
    function Label() {
      return <span data-testid="label">{useTutorialLabel() ?? "none"}</span>;
    }
    render(
      <TutorialProvider>
        <Label />
        <GroveTutorial
          version={3}
          tour={[{ title: "Welcome to the tour", body: "step one" }]}
          seenVersion={seenVersion}
          markSeen={markSeen}
        />
      </TutorialProvider>,
    );
    expect(screen.getByTestId("label").textContent).toBe("Take the tour");
  });
});
