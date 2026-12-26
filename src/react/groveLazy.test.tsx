import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { groveLazy } from "./groveLazy";
import { CHUNK_RELOAD_GUARD_MS, CHUNK_UNATTENDED_RELOAD_MS, ChunkLoadError, loadChunk, page } from "./loadChunk";
import { useUnsavedWarning } from "./unloadPrompt";
import { memoryStorage } from "./memoryStorage.testutil";

// The file, the server and the clock do as each test says; what is under
// test is when the page asks again, reloads, and gives up.

const GONE = "Failed to fetch dynamically imported module: http://localhost:3000/assets/metrics-abc.js";
const html = (build: string) => `<script type="module" src="/assets/index-${build}.js"></script>`;

const server = { up: true, build: "one" };
const reload = vi.spyOn(page, "reload");

function part(opens: () => boolean, message = GONE) {
  return vi.fn(async () => {
    if (!opens()) throw new TypeError(message);
    return () => <p>the page</p>;
  });
}
/** An editor changed by dragging, say: nothing is typed. */
function Editor() {
  useUnsavedWarning(true);
  return null;
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(server, { up: true, build: "one" });
  reload.mockReset().mockImplementation(() => undefined);
  document.head.innerHTML = html("one");
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (!server.up) throw new TypeError("Failed to fetch");
      return new Response(html(server.build));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

function type(text: string) {
  const field = document.body.appendChild(document.createElement("textarea"));
  fireEvent.input(field, { target: { value: text } });
  return field;
}

describe("groveLazy", () => {
  test("a dropped connection is retried without a word", async () => {
    let tries = 0;
    const load = part(() => ++tries === 3);
    const Metrics = groveLazy(load);
    render(<Metrics />);
    await pass(2_500);
    expect(screen.getByText("the page")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  test("a file a deploy replaced reloads the page at once", async () => {
    server.build = "two";
    const load = part(() => false);
    const Metrics = groveLazy(load);
    render(<Metrics />);
    await pass(0);
    expect(load).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
  });

  test("a file that never comes reloads once, then says so, however many other parts load", async () => {
    const Broken = groveLazy(part(() => false));
    const Fine = groveLazy(async () => () => <p>fine</p>);
    const visit = async () => {
      render(
        <>
          <Fine />
          <Broken />
        </>,
      );
      await pass(10_000);
    };
    await visit();
    expect(reload).toHaveBeenCalledOnce();
    cleanup();
    await visit();
    expect(reload).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert").textContent).toContain("This didn't load");
    expect(screen.getByText("fine")).toBeTruthy();
  });

  test("Retry asks for the file again", async () => {
    let there = false;
    const Metrics = groveLazy(part(() => there));
    type("half a note");
    render(<Metrics />);
    await pass(10_000);
    there = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await pass(0);
    expect(screen.getByText("the page")).toBeTruthy();
  });

  test("text someone typed is not reloaded away, and they are told", async () => {
    server.build = "two";
    const Metrics = groveLazy(part(() => false));
    type("half a note");
    render(<Metrics />);
    await pass(10_000);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("This app was updated");
    expect(screen.getByRole("alert").textContent).toContain("loses changes you have not saved");
  });

  test.each([
    ["told to the SDK", () => render(<Editor />).unmount],
    [
      "told by a listener of the app's own",
      () => {
        const warn = (event: Event) => event.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
      },
    ],
  ])("unsaved changes %s are not reloaded away", async (_, open) => {
    server.build = "two";
    const close = open();
    const Metrics = groveLazy(part(() => false));
    render(<Metrics />);
    await pass(10_000);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("This app was updated");
    close();
  });

  test("text typed while a token refresh is still going is not reloaded away", async () => {
    server.build = "two";
    let refreshing = true;
    const library = (event: Event) => event.preventDefault();
    window.addEventListener("beforeunload", library);
    vi.stubGlobal("navigator", { locks: { query: async () => ({ held: refreshing ? [{ name: "__convexAuthRefreshToken" }] : [] }) } });
    const Metrics = groveLazy(part(() => false));
    render(<Metrics />);
    await pass(1_000);
    type("half a note");
    await pass(1_000);
    refreshing = false;
    window.removeEventListener("beforeunload", library);
    await pass(1_000);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("This app was updated");
  });

  test("unsaved changes do not hold back a screen nobody stands at", async () => {
    server.build = "two";
    render(<Editor />);
    const Metrics = groveLazy(part(() => false), { unattended: true });
    render(<Metrics />);
    await pass(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  test.each([
    ["a field cleared again", () => type("sent").value === "sent" && ((document.querySelector("textarea")!.value = ""), undefined)],
    ["a form that left the screen", () => type("sent").remove()],
    [
      "a form that opened filled in",
      () => {
        document.body.appendChild(document.createElement("textarea")).value = "already saved";
      },
    ],
  ])("%s does not hold a reload back", async (_, prepare) => {
    server.build = "two";
    prepare();
    const Metrics = groveLazy(part(() => false));
    render(<Metrics />);
    await pass(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  test("offline never reloads, and the page opens by itself once back", async () => {
    server.up = false;
    const Metrics = groveLazy(part(() => server.up));
    render(<Metrics />);
    await pass(60_000);
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("No connection");
    server.up = true;
    window.dispatchEvent(new Event("online"));
    await pass(0);
    expect(screen.getByText("the page")).toBeTruthy();
  });

  // The module standard lets a browser refuse an import that failed once
  // for as long as the page is open.
  test("a browser that remembers the failure gets its reload once the network is back", async () => {
    server.up = false;
    const Metrics = groveLazy(part(() => false, "Importing a module script failed."));
    render(<Metrics />);
    await pass(30_000);
    expect(reload).not.toHaveBeenCalled();
    server.up = true;
    window.dispatchEvent(new Event("online"));
    await pass(10_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  test("a screen nobody stands at keeps trying, and reloads a minute apart only into a server that answers", async () => {
    const Tv = groveLazy(part(() => false), { unattended: true });
    type("left by someone");
    render(<Tv />);
    await pass(10_000);
    expect(reload).toHaveBeenCalledOnce();
    cleanup();
    render(<Tv />);
    await pass(10_000);
    expect(reload).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button")).toBeNull();
    server.up = false;
    await pass(CHUNK_UNATTENDED_RELOAD_MS);
    expect(reload).toHaveBeenCalledOnce();
    server.up = true;
    await pass(CHUNK_UNATTENDED_RELOAD_MS * 2);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  test("leaving for another page stops the asking and the reloading", async () => {
    const load = part(() => false);
    const Metrics = groveLazy(load);
    const { unmount } = render(<Metrics />);
    await pass(600);
    const asked = load.mock.calls.length;
    unmount();
    await pass(60_000);
    expect(load).toHaveBeenCalledTimes(asked);
    expect(reload).not.toHaveBeenCalled();
  });

  test("a mistake in the part's own code goes to the error boundary at once", async () => {
    class Boundary extends Component<{ children: ReactNode }, { message?: string }> {
      override state: { message?: string } = {};
      static getDerivedStateFromError(error: Error) {
        return { message: error.message };
      }
      override render() {
        return this.state.message ?? this.props.children;
      }
    }
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const load = part(() => false, "x is not a function");
    const Metrics = groveLazy(load);
    render(
      <Boundary>
        <Metrics />
      </Boundary>,
    );
    await pass(0);
    expect(screen.getByText("x is not a function")).toBeTruthy();
    expect(load).toHaveBeenCalledOnce();
  });

  test("a part fetched ahead of time is there from the first draw", async () => {
    const Metrics = groveLazy(part(() => true));
    Metrics.preload();
    await pass(0);
    render(<Metrics />);
    expect(screen.getByText("the page")).toBeTruthy();
  });
});

describe("loadChunk", () => {
  test("rejects with what is wrong once the reload is spent, and may reload again later", async () => {
    const load = part(() => false);
    void loadChunk(load);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).toHaveBeenCalledOnce();
    const second = loadChunk(load).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await second).toBeInstanceOf(ChunkLoadError);
    expect(((await second) as ChunkLoadError).trouble).toBe("stuck");
    await vi.advanceTimersByTimeAsync(CHUNK_RELOAD_GUARD_MS);
    void loadChunk(load);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  test("without a place to remember a reload it does not make one", async () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    const failed = loadChunk(part(() => false)).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await failed).toBeInstanceOf(ChunkLoadError);
    expect(reload).not.toHaveBeenCalled();
  });
});
