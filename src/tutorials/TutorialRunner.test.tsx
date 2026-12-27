import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Sandbox } from "../sandbox";
import { LONGEST_MS, resetSendingFilesForTests, startSendingFile, whileSendingFile } from "./sendingFile";
import { TutorialRunner } from "./TutorialRunner";
import { defineTutorials, tutorialsFor, untilMet, type Tutorial } from "./types";

const catalog = [
  { id: "add", title: "Add a task", summary: "Make one.", points: 10, minutes: 2 },
  { id: "manage", title: "Close the season", summary: "Leads only.", points: 20, minRole: "lead" },
] as const;
// A const catalog naming groups must still type-check through defineTutorials.
defineTutorials(
  [{ id: "grouped", title: "Grouped", summary: "s", points: 5, minRole: "lead", groups: ["Outreach Leads"] }] as const,
  { grouped: { steps: [{ title: "t", body: "b" }] } },
);

const tutorials: Tutorial[] = defineTutorials(catalog, {
  add: {
    effects: [{ name: "tasks:create", run: () => "practice-task-1" }],
    steps: [
      { title: "Open the form", body: "Press New.", route: "/tasks", target: "[data-tour=new]", until: { click: "[data-tour=new]" } },
      { title: "Save it", body: "Press Save.", until: { did: "tasks:create" } },
      { title: "That's it", body: "It is in the list." },
    ],
  },
  manage: { steps: [{ title: "Only for leads", body: "…" }] },
});

let opener: (() => void) | null = null;
let badge: string | undefined;
const navigate = vi.fn();
const onComplete = vi.fn();
const reload = vi.fn();
// What the server answers when the page asks whether it can be loaded again.
let online = true;

function mount(sandbox: Sandbox, completed = new Set<string>(), role: "student" | "lead" = "student") {
  // StrictMode, as every app runs in development: it runs each effect's
  // cleanup once on mount, which is how a sandbox once closed itself under
  // a frame that said nothing was being saved.
  return render(
    <StrictMode>
      <button data-tour="new">New</button>
      <TutorialRunner
        sandbox={sandbox}
        appName="Tasks"
        tutorials={tutorials}
        role={role}
        completed={completed}
        onComplete={onComplete}
        pathname="/"
        navigate={navigate}
        reload={reload}
        register={(open, count) => {
          opener = open;
          badge = count;
        }}
      />
    </StrictMode>,
  );
}

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom implements neither.
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  Element.prototype.scrollIntoView = () => {};
  online = true;
  vi.stubGlobal("fetch", async () => {
    if (!online) throw new TypeError("Failed to fetch");
    return { ok: true };
  });
});

afterEach(() => {
  cleanup();
  resetSendingFilesForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.inert = false;
  reload.mockReset();
  navigate.mockReset();
  onComplete.mockReset();
  window.history.replaceState(null, "", "/");
});

// The layer is a popover, which jsdom leaves out of the accessibility tree.
const button = (name: string) => screen.getByRole("button", { name, hidden: true });
const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("TutorialRunner", () => {
  test("offers only what the role may see", () => {
    expect(tutorialsFor(tutorials, "student").map((t) => t.id)).toEqual(["add"]);
    expect(tutorialsFor(tutorials, "coach").map((t) => t.id)).toEqual(["add", "manage"]);
    // A tutorial a group may take is left to the app's own filter.
    expect(tutorialsFor([{ id: "g", minRole: "lead" as const, groups: ["Outreach Leads"] }], "student")).toHaveLength(1);
    mount(new Sandbox());
    expect(badge).toBe("0/1");
    act(() => opener?.());
    expect(screen.queryByText("Close the season")).toBeNull();
    expect(screen.getByText("Add a task")).toBeTruthy();
  });

  test("runs a tutorial through the sandbox and records it once finished", async () => {
    const sandbox = new Sandbox();
    mount(sandbox);
    act(() => opener?.());
    fireEvent.click(button("Start"));
    expect(sandbox.active).toBe(true);
    expect(document.documentElement.classList.contains("grove-tutorial-mode")).toBe(true);
    expect(screen.getByText("You're in tutorial mode")).toBeTruthy();

    fireEvent.click(button("Start"));
    expect(screen.getByText("Open the form")).toBeTruthy();
    expect(navigate).toHaveBeenCalledWith("/tasks");

    // Step one waits for the click; step two for the practised write.
    fireEvent.click(screen.getByText("New"));
    tick(700);
    expect(screen.getByText("Save it")).toBeTruthy();
    act(() => void sandbox.write("mutation", "tasks:create", { title: "x" }));
    tick(700);
    expect(screen.getByText("That's it")).toBeTruthy();
    expect(onComplete).not.toHaveBeenCalled();

    fireEvent.click(button("Finish"));
    tick(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][0].id).toBe("add");
    expect(screen.getByText("+10 points")).toBeTruthy();
    // Still practising until they leave.
    expect(sandbox.active).toBe(true);
    fireEvent.click(button("Done"));
    await pass(10);
    expect(reload).toHaveBeenCalledTimes(1);
    // Open, and saying so, until the new page is there.
    expect(sandbox.active).toBe(true);
    expect(document.documentElement.classList.contains("grove-tutorial-mode")).toBe(true);
  });

  // On a phone the card covers the bottom, or the top when what it points at
  // is at the bottom. The cell grid's message goes to the other end.
  test("knows when a phone's card is at the top", () => {
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(375);
    const target = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    const at = (top: number) => target.mockReturnValue(new DOMRect(10, top, 100, 40));
    const cardOnTop = () => document.documentElement.classList.contains("grove-tutorial-card-top");
    at(60);
    const view = mount(new Sandbox());
    act(() => opener?.());
    fireEvent.click(button("Start"));
    fireEvent.click(button("Start"));
    tick(700);
    expect(cardOnTop()).toBe(false);
    at(window.innerHeight - 60);
    fireEvent(window, new Event("resize"));
    expect(cardOnTop()).toBe(true);
    fireEvent.click(button("Hide"));
    expect(cardOnTop()).toBe(false);
    fireEvent.click(button("Show the step"));
    expect(cardOnTop()).toBe(true);
    view.unmount();
    expect(cardOnTop()).toBe(false);
    vi.restoreAllMocks();
  });

  test("says so when a write was skipped, and exits from the strip", async () => {
    const sandbox = new Sandbox();
    mount(sandbox);
    act(() => opener?.());
    fireEvent.click(button("Start"));
    fireEvent.pointerDown(document.body);
    act(() => void sandbox.write("mutation", "settings:wipe", {}));
    // Outside the part of the card that scrolls: a long step hid it.
    expect(screen.getByText(/so it was skipped/).closest(".overflow-y-auto")).toBeNull();
    fireEvent.click(button("Exit tutorial"));
    await pass(10);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sandbox.active).toBe(true);
    expect(onComplete).not.toHaveBeenCalled();
  });

  test("the frame is never up over a closed sandbox", async () => {
    const sandbox = new Sandbox();
    const view = mount(sandbox);
    act(() => opener?.());
    fireEvent.click(button("Start"));
    const framed = () => document.documentElement.classList.contains("grove-tutorial-mode");
    expect(framed() && sandbox.active).toBe(true);
    view.unmount();
    expect(framed()).toBe(false);
    // No frame, so nothing can be done here until the page is loaded again.
    vi.advanceTimersByTime(0);
    expect(document.body.inert).toBe(true);
    await pass(10);
    expect(sandbox.active).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("`at` can wait on the query string as well as the path", () => {
    expect(untilMet({ at: "/runs?group=battery" }, "/runs", document, "?group=battery&sort=date")).toBe(true);
    expect(untilMet({ at: "/runs?group=battery" }, "/runs", document, "?group=date")).toBe(false);
    expect(untilMet({ at: (_path, search) => (search ?? "").includes("sort=") }, "/runs", document, "?sort=x")).toBe(true);
    expect(untilMet({ at: "/runs" }, "/runs", document, "?anything")).toBe(true);
  });

  test("a step is not passed on the page the person started from", () => {
    // Started on /request; the step sends them to / and waits for /request.
    const linked = defineTutorials(
      [{ id: "req", title: "Request", summary: "s", points: 5 }] as const,
      { req: { steps: [{ title: "Open the form", body: "b", route: "/", until: { at: "/request" } }, { title: "Two", body: "b" }] } },
    );
    let path = "/request";
    const go = vi.fn((to: string) => {
      path = to;
    });
    const sandbox = new Sandbox();
    const view = (p: string) => (
      <TutorialRunner
        sandbox={sandbox}
        appName="Tasks"
        tutorials={linked}
        role="student"
        completed={new Set()}
        onComplete={onComplete}
        pathname={p}
        navigate={go}
        register={(open) => {
          opener = open;
        }}
      />
    );
    const { rerender } = render(view(path));
    act(() => opener?.());
    fireEvent.click(button("Start"));
    fireEvent.click(button("Start"));
    expect(go).toHaveBeenCalledWith("/");
    // The router has not caught up yet: still /request. It must not pass.
    tick(2000);
    expect(screen.getByText("Open the form")).toBeTruthy();
    rerender(view("/"));
    tick(2000);
    expect(screen.getByText("Open the form")).toBeTruthy();
    rerender(view("/request"));
    tick(2500);
    expect(screen.getByText("Two")).toBeTruthy();
  });

  test("a typed value counts once it has changed and the person has stopped typing", () => {
    const named = defineTutorials([{ id: "name", title: "Name", summary: "s", points: 5 }] as const, {
      name: { steps: [{ title: "Name it", body: "b", until: { value: "#robot-name" } }, { title: "Named", body: "b" }] },
    });
    const sandbox = new Sandbox();
    render(
      <>
        <input id="robot-name" defaultValue="Robot 3" />
        <TutorialRunner
          sandbox={sandbox}
          appName="Sim"
          tutorials={named}
          role="student"
          completed={new Set()}
          onComplete={onComplete}
          pathname="/"
          navigate={navigate}
          register={(open) => {
            opener = open;
          }}
        />
      </>,
    );
    act(() => opener?.());
    fireEvent.click(button("Start"));
    fireEvent.click(button("Start"));
    // The prefilled name is not theirs.
    tick(2000);
    expect(screen.getByText("Name it")).toBeTruthy();
    const field = document.getElementById("robot-name") as HTMLInputElement;
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "R" } });
    tick(600);
    expect(screen.getByText("Name it")).toBeTruthy();
    fireEvent.change(field, { target: { value: "Rover" } });
    act(() => field.blur());
    tick(1000);
    expect(screen.getByText("Named")).toBeTruthy();
  });

  test("Back returns to the page an earlier step was on", () => {
    const paged = defineTutorials([{ id: "paged", title: "Paged", summary: "s", points: 5 }] as const, {
      paged: {
        steps: [
          { title: "On the meeting", body: "b" },
          { title: "Now Settings", body: "b", route: "/settings" },
        ],
      },
    });
    const go = vi.fn();
    const sandbox = new Sandbox();
    const view = (p: string) => (
      <TutorialRunner
        sandbox={sandbox}
        appName="Tasks"
        tutorials={paged}
        role="student"
        completed={new Set()}
        onComplete={onComplete}
        pathname={p}
        navigate={go}
        register={(open) => {
          opener = open;
        }}
      />
    );
    const { rerender } = render(view("/events/42"));
    act(() => opener?.());
    fireEvent.click(button("Start"));
    fireEvent.click(button("Start"));
    fireEvent.click(button("Next"));
    expect(go).toHaveBeenLastCalledWith("/settings");
    rerender(view("/settings"));
    fireEvent.click(button("Back"));
    expect(screen.getByText("On the meeting")).toBeTruthy();
    expect(go).toHaveBeenLastCalledWith("/events/42");
  });

  test("points are promised only once the Grove has recorded them", async () => {
    onComplete.mockReturnValue(Promise.resolve(false));
    const sandbox = new Sandbox();
    mount(sandbox);
    act(() => opener?.());
    fireEvent.click(button("Start"));
    fireEvent.click(button("Start"));
    fireEvent.click(button("Skip this step"));
    fireEvent.click(button("Skip this step"));
    fireEvent.click(button("Finish"));
    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(screen.queryByText("+10 points")).toBeNull();
    expect(screen.getByText(/could not be recorded/)).toBeTruthy();
  });

  test("a finished tutorial earns nothing twice, and ?tutorial= starts one", () => {
    window.history.replaceState(null, "", "/?tutorial=add&keep=1");
    const sandbox = new Sandbox();
    mount(sandbox, new Set(["add"]));
    expect(sandbox.active).toBe(true);
    expect(document.documentElement.classList.contains("grove-tutorial-mode")).toBe(true);
    expect(window.location.search).toBe("?keep=1");
    fireEvent.click(button("Start"));
    fireEvent.click(button("Skip this step"));
    fireEvent.click(button("Skip this step"));
    fireEvent.click(button("Finish"));
    tick(1);
    expect(screen.getByText(/You already have the 10 points/)).toBeTruthy();
  });

  describe("while a file is being sent", () => {
    const begin = () => {
      let done!: () => void;
      act(() => void (done = startSendingFile()));
      return () => act(done);
    };
    const waits = () => screen.queryByText("Wait for your upload to finish.") !== null;
    const startIsOff = () => (button("Start") as HTMLButtonElement).disabled;

    test("no tutorial starts from the list, and Start comes back by itself", () => {
      const sandbox = new Sandbox();
      mount(sandbox);
      const done = begin();
      act(() => opener?.());
      expect([waits(), startIsOff()]).toEqual([true, true]);
      fireEvent.click(button("Start"));
      expect(sandbox.active).toBe(false);
      done();
      expect([waits(), startIsOff()]).toEqual([false, false]);
      fireEvent.click(button("Start"));
      expect(sandbox.active).toBe(true);
    });

    test("a list that is already open changes both ways", () => {
      mount(new Sandbox());
      act(() => opener?.());
      expect([waits(), startIsOff()]).toEqual([false, false]);
      const done = begin();
      expect([waits(), startIsOff()]).toEqual([true, true]);
      done();
      expect([waits(), startIsOff()]).toEqual([false, false]);
    });

    test("two at once: waits for the last, and done twice counts once", () => {
      mount(new Sandbox());
      act(() => opener?.());
      const first = begin();
      const second = begin();
      first();
      first();
      expect(startIsOff()).toBe(true);
      second();
      expect(startIsOff()).toBe(false);
    });

    test("around a promise: over when it succeeds, fails or throws at once", async () => {
      mount(new Sandbox());
      act(() => opener?.());
      const ends = [
        [() => "id", "id"],
        [
          () => {
            throw new Error("refused");
          },
          "refused",
        ],
      ] as const;
      for (const [end, expected] of ends) {
        let go!: () => void;
        const until = new Promise<void>((resolve) => void (go = resolve));
        let result!: Promise<string>;
        act(() => {
          result = whileSendingFile(() => until.then(end)).catch((error: Error) => error.message);
        });
        expect(startIsOff()).toBe(true);
        await act(async () => {
          go();
          expect(await result).toBe(expected);
        });
        expect(startIsOff()).toBe(false);
      }
      await act(async () => {
        const thrown = whileSendingFile(() => {
          throw new Error("no file");
        });
        await expect(thrown).rejects.toThrow("no file");
      });
      expect(startIsOff()).toBe(false);
    });

    test("lets go by itself in the end", () => {
      mount(new Sandbox());
      act(() => opener?.());
      begin();
      tick(LONGEST_MS - 1);
      expect(startIsOff()).toBe(true);
      tick(1);
      expect(startIsOff()).toBe(false);
    });

    test("each has its own 30 minutes, also one inside another", async () => {
      mount(new Sandbox());
      act(() => opener?.());
      const never = new Promise<void>(() => {});
      act(() => void whileSendingFile(() => never));
      tick(LONGEST_MS - 60_000);
      const inner = begin();
      // The outer one lets go; the inner one, a minute old, does not.
      tick(60_000);
      expect(startIsOff()).toBe(true);
      tick(LONGEST_MS - 60_000 - 1);
      expect(startIsOff()).toBe(true);
      inner();
      expect(startIsOff()).toBe(false);
    });

    test("a link opens the list instead", () => {
      window.history.replaceState(null, "", "/?tutorial=add&keep=1");
      const done = begin();
      const sandbox = new Sandbox();
      mount(sandbox);
      expect([sandbox.active, waits(), startIsOff()]).toEqual([false, true, true]);
      expect(window.location.search).toBe("?keep=1");
      done();
      // Start is theirs to press: they may be busy with something real by now.
      expect([sandbox.active, startIsOff()]).toEqual([false, false]);
      fireEvent.click(button("Start"));
      expect(sandbox.active).toBe(true);
    });

    test("the next tutorial waits too", () => {
      const sandbox = new Sandbox();
      mount(sandbox, new Set(), "lead");
      act(() => opener?.());
      fireEvent.click(screen.getAllByRole("button", { name: "Start", hidden: true })[0]!);
      fireEvent.click(button("Start"));
      fireEvent.click(button("Skip this step"));
      fireEvent.click(button("Skip this step"));
      fireEvent.click(button("Finish"));
      tick(1);
      // One begun now would be practice, so make it count as one from before.
      resetSendingFilesForTests();
      const done = begin();
      fireEvent.click(button("Next: Close the season"));
      expect(screen.getByText("Tutorial complete")).toBeTruthy();
      expect(waits()).toBe(true);
      done();
      fireEvent.click(button("Next: Close the season"));
      expect(screen.queryByText("Tutorial complete")).toBeNull();
      expect(sandbox.active).toBe(true);
    });

    test("one begun during a tutorial is practice", () => {
      mount(new Sandbox());
      act(() => opener?.());
      fireEvent.click(button("Start"));
      begin();
      act(() => opener?.());
      expect(waits()).toBe(false);
    });
  });

  describe("leaving", () => {
    const running = (sandbox = new Sandbox()) => {
      const view = mount(sandbox);
      act(() => opener?.());
      fireEvent.click(button("Start"));
      return { sandbox, view };
    };

    test("with no connection it stays in practice, says so, and leaves once there is one", async () => {
      online = false;
      const { sandbox } = running();
      fireEvent.click(button("Exit tutorial"));
      await pass(10);
      expect(reload).not.toHaveBeenCalled();
      expect(sandbox.active).toBe(true);
      expect(screen.getByRole("status", { hidden: true }).textContent).toContain("No connection");
      // Nothing on the device to come back to: no way to an error page.
      expect(screen.queryByRole("button", { name: "Leave now", hidden: true })).toBeNull();
      online = true;
      await pass(3100);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    test("offers to leave with no connection only when the device has the page", async () => {
      online = false;
      vi.stubGlobal("navigator", {
        serviceWorker: { controller: {}, getRegistration: async () => ({ scope: "https://example.test/tasks/" }) },
      });
      vi.stubGlobal("caches", { match: async (url: string) => (String(url) === "https://example.test/tasks/" ? {} : undefined) });
      running();
      fireEvent.click(button("Exit tutorial"));
      await pass(10);
      expect(reload).not.toHaveBeenCalled();
      fireEvent.click(button("Leave now"));
      expect(reload).toHaveBeenCalledTimes(1);
    });

    test("waits for real saves sent before the tutorial", async () => {
      const { sandbox } = running();
      let waiting = true;
      sandbox.saving = () => waiting;
      fireEvent.click(button("Exit tutorial"));
      await pass(3000);
      expect(reload).not.toHaveBeenCalled();
      waiting = false;
      await pass(100);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    test.each(["before", "after"])("a real save refused just %s Exit is said on the card, and the person says when to go", async (when) => {
      const { sandbox } = running();
      let waiting = true;
      sandbox.saving = () => waiting;
      const refuse = () => {
        waiting = false;
        sandbox.refused = true;
      };
      if (when === "before") refuse();
      fireEvent.click(button("Exit tutorial"));
      await pass(1000);
      if (when === "after") refuse();
      await pass(20_000);
      expect(reload).not.toHaveBeenCalled();
      // Still practice, so nothing practised can be saved meanwhile.
      expect(sandbox.active).toBe(true);
      expect(screen.getByRole("status", { hidden: true }).textContent).toContain("was not saved");
      expect((button("Exit tutorial") as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(button("Leave now"));
      await pass(100);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    test("taken off the page with a real save refused: the app's message stays up a while first", async () => {
      const { sandbox, view } = running();
      sandbox.refused = true;
      view.unmount();
      await pass(3000);
      expect(reload).not.toHaveBeenCalled();
      expect(sandbox.active).toBe(true);
      await pass(1500);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    test("waits for the points to be recorded", async () => {
      let record = (_: boolean) => {};
      onComplete.mockReturnValue(new Promise<boolean>((done) => (record = done)));
      running();
      fireEvent.click(button("Start"));
      fireEvent.click(button("Skip this step"));
      fireEvent.click(button("Skip this step"));
      fireEvent.click(button("Finish"));
      fireEvent.click(button("Done"));
      await pass(1000);
      expect(reload).not.toHaveBeenCalled();
      record(true);
      await pass(100);
      expect(reload).toHaveBeenCalledTimes(1);
      onComplete.mockReset();
    });

    test("starting another tutorial calls off leaving", async () => {
      online = false;
      const sandbox = new Sandbox();
      mount(sandbox, new Set(), "lead");
      act(() => opener?.());
      fireEvent.click(screen.getAllByRole("button", { name: "Start", hidden: true })[0]);
      const seen: boolean[] = [];
      sandbox.subscribe(() => seen.push(sandbox.active));
      fireEvent.click(button("Exit tutorial"));
      await pass(10);
      act(() => opener?.());
      fireEvent.click(screen.getByText("Leads only.").closest("li")!.querySelector("button")!);
      online = true;
      await pass(10_000);
      expect(reload).not.toHaveBeenCalled();
      expect(sandbox.active).toBe(true);
      expect(screen.queryByRole("status", { hidden: true })).toBeNull();
      // Closed and opened again: an app watching for the end of a run sees it.
      expect(seen.slice(0, 2)).toEqual([false, true]);
    });

    test("taken off the page with no way back, the page works again", async () => {
      online = false;
      const { sandbox, view } = running();
      view.unmount();
      await pass(10);
      expect(reload).not.toHaveBeenCalled();
      expect(sandbox.active).toBe(false);
      expect(document.body.inert).toBe(false);
    });

    test("the way out works again if the page did not go", async () => {
      running();
      const out = () => button("Exit tutorial") as HTMLButtonElement;
      fireEvent.click(out());
      await pass(10);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(out().disabled).toBe(true);
      await pass(3000);
      expect(out().disabled).toBe(false);
      fireEvent.click(out());
      await pass(10);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    test("taken off the page, and the new page never came: this one works again", async () => {
      const { sandbox, view } = running();
      view.unmount();
      await pass(10);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(document.body.inert).toBe(true);
      await pass(15_000);
      expect(document.body.inert).toBe(false);
      expect(sandbox.active).toBe(false);
    });

    // Chrome runs window's listeners in the order they were added. This DOM
    // does not, so what is checked is that ours is there from the start.
    test("the app's own Leave site? question is stopped as soon as the runner is loaded", async () => {
      vi.resetModules();
      const add = vi.spyOn(window, "addEventListener");
      await import("./leave");
      const ours = add.mock.calls.find(([type]) => type === "beforeunload")?.[1];
      add.mockRestore();
      expect(ours).toBeDefined();
      const asked = vi.fn((event: Event) => event.preventDefault());
      window.addEventListener("beforeunload", asked);
      expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
      expect(asked).not.toHaveBeenCalled();
      window.removeEventListener("beforeunload", asked);
      window.removeEventListener("beforeunload", ours as EventListener, true);
    });

    test("an editor that warns before leaving counts as unsaved", async () => {
      const warn = (event: Event) => event.preventDefault();
      mount(new Sandbox());
      window.addEventListener("beforeunload", warn);
      act(() => opener?.());
      await pass(600);
      expect(screen.getByText(/Save your changes/)).toBeTruthy();
      fireEvent.click(button("Close"));
      window.removeEventListener("beforeunload", warn);
      act(() => opener?.());
      await pass(600);
      expect(screen.queryByText(/Save your changes/)).toBeNull();
    });

    test("rich text counts as typed", () => {
      const editor = document.createElement("div");
      editor.setAttribute("contenteditable", "true");
      document.body.append(editor);
      mount(new Sandbox());
      editor.innerHTML = "<p>Half <b>a note</b></p>";
      fireEvent.input(editor);
      act(() => opener?.());
      expect(screen.getByText(/Save your changes/)).toBeTruthy();
      editor.remove();
    });

    test.each([true, false])("a tutorial started by a link does not start again on the new page (finished: %s)", async (finished) => {
      window.history.replaceState(null, "", "/?tutorial=add&keep=1");
      const sandbox = new Sandbox();
      const view = mount(sandbox);
      fireEvent.click(button("Start"));
      if (finished) {
        fireEvent.click(button("Skip this step"));
        fireEvent.click(button("Skip this step"));
        fireEvent.click(button("Finish"));
        fireEvent.click(button("Done"));
      } else fireEvent.click(button("Exit tutorial"));
      await pass(10);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(window.location.search).toBe("?keep=1");
      view.unmount();
      const next = new Sandbox();
      mount(next, new Set(finished ? ["add"] : []));
      await pass(5000);
      expect(next.active).toBe(false);
    });

    test("a list opened over typed text asks to save it first, and only then", () => {
      const field = document.createElement("textarea");
      document.body.append(field);
      mount(new Sandbox());
      act(() => opener?.());
      expect(screen.queryByText(/Save your changes/)).toBeNull();
      fireEvent.click(button("Close"));
      fireEvent.input(field, { target: { value: "Half a note" } });
      act(() => opener?.());
      expect(screen.getByText(/Save your changes/)).toBeTruthy();
      // Sent, and so emptied by the app; or its page left.
      fireEvent.click(button("Close"));
      field.value = "";
      act(() => opener?.());
      expect(screen.queryByText(/Save your changes/)).toBeNull();
      field.remove();
    });
  });
});
