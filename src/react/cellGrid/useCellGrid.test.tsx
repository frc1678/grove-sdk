import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { TutorialModeError } from "../../sandbox/client";
import { parseTSV, readClipboard, toHTML, toTSV } from "./clipboard";
import type { CellChange } from "./controller";
import { parseNumber, parseOption } from "./parse";
import { useCellGrid } from "./useCellGrid";

afterEach(() => {
  // Drop the selection the last test left, so its grid stops listening.
  fireEvent.pointerDown(document.body);
  cleanup();
  Reflect.deleteProperty(document, "elementFromPoint");
  document.querySelectorAll("[data-grid-ui]").forEach((el) => el.remove());
});

type Part = { id: string; number: string; status: string; qty: number | undefined };
const STATUS = [
  { value: "ready", label: "Ready" },
  { value: "done", label: "Done" },
];
const START: Part[] = [
  { id: "a", number: "101", status: "ready", qty: 2 },
  { id: "b", number: "102", status: "done", qty: 8 },
  { id: "c", number: "103", status: "ready", qty: 1 },
];

// A page holding its rows, as a real one does: writes change state, the
// table re-renders.
function Page({ onWrite, hideQty = false }: { onWrite?: (changes: CellChange<Part>[]) => void; hideQty?: boolean }) {
  const [rows, setRows] = useState(START);
  const grid = useCellGrid<Part>({
    rows,
    rowKey: (row) => row.id,
    columns: {
      number: { label: "Part" },
      status: {
        label: "Status",
        copy: (row) => STATUS.find((s) => s.value === row.status)?.label ?? "",
        get: (row) => row.status,
        parse: parseOption(STATUS, { noun: "a status" }),
      },
      qty: { label: "Qty", get: (row) => row.qty, parse: parseNumber({ min: 0 }) },
    },
    write: (changes) => {
      onWrite?.(changes);
      setRows((current) =>
        current.map((row) => {
          const mine = changes.filter((change) => change.row.id === row.id);
          return mine.reduce((next, change) => ({ ...next, [change.key]: change.value }), row);
        }),
      );
    },
  });
  return (
    <table ref={grid.ref}>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <td {...grid.cell(row, "number")}>{row.number}</td>
            <td {...grid.cell(row, "status")}>
              <button type="button" role="combobox" aria-label={`Status of ${row.number}`}>
                {STATUS.find((s) => s.value === row.status)?.label}
              </button>
            </td>
            <td {...grid.cell(row, "qty")} style={hideQty ? { display: "none" } : undefined} data-testid={`qty-${row.id}`}>
              {row.qty ?? ""}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const cell = (text: string) => screen.getByText(text).closest("td") as HTMLElement;
const qty = (id: string) => screen.getByTestId(`qty-${id}`);
const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document, { key, ...init });
function clip(type: "copy" | "paste", data: Record<string, string> = {}) {
  const store = { ...data };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { getData: (t: string) => store[t] ?? "", setData: (t: string, v: string) => (store[t] = v) },
  });
  document.dispatchEvent(event);
  return { store, prevented: event.defaultPrevented };
}

describe("clipboard formats", () => {
  test("TSV round-trips cells holding tabs, line breaks and quotes", () => {
    const m = [["a\tb", 'say "hi"'], ["two\nlines", ""]];
    expect(parseTSV(toTSV(m))).toEqual(m);
  });
  test("a paste prefers the HTML table Sheets and Excel put beside the text", () => {
    const html = toHTML([["Ready", "3"]]);
    expect(readClipboard({ getData: (t) => (t === "text/html" ? html : "ignored") })).toEqual([["Ready", "3"]]);
    expect(readClipboard({ getData: (t) => (t === "text/plain" ? "1\t2\r\n3\t4\r\n" : "") })).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
  });
});

describe("useCellGrid", () => {
  test("a click selects; shift-click makes a range; copy carries both formats", () => {
    render(<Page />);
    fireEvent.pointerDown(cell("101"));
    fireEvent.pointerDown(qty("b"), { shiftKey: true });
    expect(document.querySelectorAll("[data-grid-selected]")).toHaveLength(6);
    const { store, prevented } = clip("copy");
    expect(prevented).toBe(true);
    expect(store["text/plain"]).toBe("101\tReady\t2\n102\tDone\t8");
    expect(store["text/html"]).toContain("<td>Ready</td>");
  });

  test("a tap on a phone selects the cell and brings up the action bar", () => {
    render(<Page />);
    fireEvent.pointerDown(cell("103"), { pointerType: "touch" });
    fireEvent.pointerUp(window, { pointerType: "touch" });
    expect(clip("copy").store["text/plain"]).toBe("103");
    expect(screen.getByRole("toolbar", { name: "Selected cells" }).style.display).toBe("block");
  });

  test("the phone bar's Copy goes through the browser's copy event, with both formats", async () => {
    render(<Page />);
    fireEvent.pointerDown(cell("101"), { pointerType: "touch" });
    fireEvent.pointerUp(window, { pointerType: "touch" });
    let copied: Record<string, string> = {};
    // What a browser does on execCommand("copy") from a tap.
    document.execCommand = (command: string) => {
      if (command === "copy") copied = clip("copy").store;
      return true;
    };
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { value: { writeText, write: writeText }, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(copied["text/plain"]).toBe("101");
    expect(copied["text/html"]).toContain("<td>101</td>");
    expect(writeText).not.toHaveBeenCalled();
    expect(await screen.findByText("Copied 1 cell")).toBeDefined();
  });

  // jsdom does no hit testing, so these check the switch that decides it;
  // the taps themselves were tried in a browser.
  test("the dots and the bar take no press until the tap that drew them is over", () => {
    vi.useFakeTimers();
    try {
      render(<Page />);
      const covered = () => [".grove-grid-layer", ".grove-grid-bar"].map((s) => document.querySelector(s)?.hasAttribute("data-through"));
      fireEvent.pointerDown(screen.getByLabelText("Status of 102"), { pointerType: "touch" });
      expect(covered()).toEqual([true, true]);
      // A long press: still down, so still covered.
      vi.advanceTimersByTime(2000);
      expect(covered()).toEqual([true, true]);
      fireEvent.pointerUp(window, { pointerType: "touch" });
      expect(covered()).toEqual([true, true]);
      vi.advanceTimersByTime(400);
      expect(covered()).toEqual([false, false]);
      // The bar is up now, so the next tap leaves it pressable.
      fireEvent.pointerDown(cell("101"), { pointerType: "touch" });
      expect(covered()).toEqual([true, false]);
      // The page scrolling takes the gesture over: no lift, a cancel.
      fireEvent.pointerCancel(window, { pointerType: "touch" });
      vi.advanceTimersByTime(400);
      expect(covered()).toEqual([false, false]);
      fireEvent.pointerDown(cell("101"), { button: 2 });
      expect(covered()).toEqual([false, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a tap beside a dot goes to what is under it, unless several cells are selected", () => {
    render(<Page />);
    const pressed = vi.fn();
    const under = screen.getByLabelText("Status of 102");
    under.addEventListener("click", pressed);
    // jsdom has none of its own; the afterEach takes this one away.
    document.elementFromPoint = () => under;
    const dot = () => document.querySelector(".grove-grid-dot") as HTMLElement;
    fireEvent.pointerDown(cell("101"), { pointerType: "touch" });
    fireEvent.pointerUp(window, { pointerType: "touch" });
    // jsdom puts every box at 0,0: that is the middle of the dot that shows.
    fireEvent.click(dot(), { clientX: 2, clientY: 2 });
    expect(pressed).not.toHaveBeenCalled();
    const page = vi.fn();
    document.addEventListener("click", page);
    fireEvent.click(dot(), { clientX: 12, clientY: 4 });
    document.removeEventListener("click", page);
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(page).toHaveBeenCalledTimes(1);
    expect(clip("copy").store["text/plain"]).toBe("Done");
    press("ArrowDown", { shiftKey: true });
    fireEvent.click(dot(), { clientX: 12, clientY: 4 });
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(clip("copy").store["text/plain"]).toBe("Done\nReady");
  });

  test("a click on a control inside a cell keeps the control's click and selects the cell", () => {
    render(<Page />);
    const trigger = screen.getByLabelText("Status of 102");
    const notPrevented = fireEvent.pointerDown(trigger);
    expect(notPrevented).toBe(true);
    expect(clip("copy").store["text/plain"]).toBe("Done");
  });

  test("a paste parses each cell for its column, and names what it skipped", async () => {
    const writes: CellChange<Part>[][] = [];
    render(<Page onWrite={(c) => writes.push(c)} />);
    fireEvent.pointerDown(cell("101"));
    press("ArrowRight");
    clip("paste", { "text/plain": "done\t5\nWood\t7" });
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].map((c) => [c.row.id, c.key, c.value])).toEqual([
      ["a", "status", "done"],
      ["a", "qty", 5],
      ["b", "qty", 7],
    ]);
    expect(await screen.findByText(/Pasted 3 cells · 1 skipped: “Wood” isn't a status/)).toBeDefined();
  });

  test("a read-only column refuses a paste", async () => {
    const write = vi.fn();
    render(<Page onWrite={write} />);
    fireEvent.pointerDown(cell("101"));
    clip("paste", { "text/plain": "999" });
    expect(await screen.findByText(/Nothing changed · 1 skipped: Part is read-only/)).toBeDefined();
    expect(write).not.toHaveBeenCalled();
  });

  test("⌘D fills down from the top row, and ⌘Z puts it back in one write", async () => {
    const writes: CellChange<Part>[][] = [];
    render(<Page onWrite={(c) => writes.push(c)} />);
    fireEvent.pointerDown(qty("a"));
    fireEvent.pointerDown(qty("c"), { shiftKey: true });
    press("d", { metaKey: true });
    await vi.waitFor(() => expect(qty("c").textContent).toBe("2"));
    expect(qty("b").textContent).toBe("2");
    press("z", { metaKey: true });
    await vi.waitFor(() => expect(qty("b").textContent).toBe("8"));
    expect(qty("c").textContent).toBe("1");
    expect(writes).toHaveLength(2);
    expect(writes[1].map((c) => [c.row.id, c.value, c.previous])).toEqual([
      ["b", 8, 2],
      ["c", 1, 2],
    ]);
  });

  test("Delete clears what a column allows to be empty", async () => {
    render(<Page />);
    fireEvent.pointerDown(cell("101"));
    fireEvent.pointerDown(qty("a"), { shiftKey: true });
    press("Delete");
    await vi.waitFor(() => expect(qty("a").textContent).toBe(""));
    expect(await screen.findByText(/Cleared 1 cell · 2 skipped/)).toBeDefined();
  });

  test.each([
    ["The server said no", "Not saved: The server said no"],
    [new TutorialModeError().message, new TutorialModeError().message],
  ])("a refused write says it once (%s)", async (message, shown) => {
    const onWrite = () => {
      throw new Error(message);
    };
    render(<Page onWrite={onWrite} />);
    fireEvent.pointerDown(cell("2"));
    press("Delete");
    await vi.waitFor(() => expect(document.querySelector(".grove-grid-toast")?.textContent).toBe(shown));
  });

  test("a column the layout hides is not part of the grid", () => {
    render(<Page hideQty />);
    fireEvent.pointerDown(cell("101"));
    press("a", { metaKey: true });
    expect(clip("copy").store["text/plain"]).toBe("101\tReady\n102\tDone\n103\tReady");
  });

  test("a grid inside a dialog keeps the keyboard and the clipboard", () => {
    render(
      <div role="dialog" aria-label="History" tabIndex={-1}>
        <Page />
      </div>,
    );
    fireEvent.pointerDown(cell("101"));
    // A dialog's focus trap takes focus back to the dialog after the click.
    screen.getByRole("dialog", { name: "History" }).focus();
    press("ArrowDown");
    expect(clip("copy").store["text/plain"]).toBe("102");
  });

  test("in a modal, the selection, phone bar and toast live inside the modal", () => {
    render(
      <div role="dialog" aria-label="Diff">
        <Page />
      </div>,
    );
    fireEvent.pointerDown(cell("101"), { pointerType: "touch" });
    fireEvent.pointerUp(window, { pointerType: "touch" });
    const modal = screen.getByRole("dialog", { name: "Diff" });
    // Above its backdrop, and a tap on the bar is not a click outside it.
    expect(modal.contains(document.querySelector(".grove-grid-layer"))).toBe(true);
    expect(modal.contains(screen.getByRole("toolbar", { name: "Selected cells" }))).toBe(true);
    expect(modal.contains(document.querySelector(".grove-grid-toast"))).toBe(true);
  });

  test("a phone row whose list is hidden is not a column", () => {
    function Both() {
      const grid = useCellGrid<Part>({ rows: START, rowKey: (row) => row.id, columns: { number: {}, status: {} } });
      return (
        <div ref={grid.ref}>
          <ul style={{ display: "none" }}>
            {START.map((row) => (
              <li key={row.id} {...grid.rowCell(row)}>
                {row.number} card
              </li>
            ))}
          </ul>
          <table>
            <tbody>
              {START.map((row) => (
                <tr key={row.id}>
                  <td {...grid.cell(row, "number")}>{row.number}</td>
                  <td {...grid.cell(row, "status")}>{row.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    render(<Both />);
    fireEvent.pointerDown(cell("101"));
    press("a", { metaKey: true });
    expect(clip("copy").store["text/plain"]).toBe("101\tready\n102\tdone\n103\tready");
  });

  test("arrow keys move, shift extends, Escape drops the selection", () => {
    render(<Page />);
    fireEvent.pointerDown(cell("101"));
    press("ArrowDown");
    press("ArrowRight", { shiftKey: true });
    expect(clip("copy").store["text/plain"]).toBe("102\tDone");
    press("Escape"); // the copy's marching ants
    press("Escape");
    expect(clip("copy").prevented).toBe(false);
  });
});
