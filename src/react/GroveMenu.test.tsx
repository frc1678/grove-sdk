import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GroveMenu } from "./GroveMenu";

// jsdom lays nothing out, so the button and the panel are given their sizes.
let panelWidth = 256;
beforeEach(() => {
  panelWidth = 256;
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  // A closed dialog has no width, as in a browser.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this instanceof HTMLDialogElement && this.open ? panelWidth : 0;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Where the panel's two sides land once the menu is open.
function sides(align: "start" | "end", viewport: number, button: { left: number; right: number }) {
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(viewport);
  render(
    <GroveMenu label="Sort" align={align} button="Sort">
      Name
    </GroveMenu>,
  );
  const opener = screen.getByRole("button", { name: "Sort" });
  opener.getBoundingClientRect = () => new DOMRect(button.left, 60, button.right - button.left, 36);
  fireEvent.click(opener);
  const dialog = document.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  const { left, right } = dialog.style;
  cleanup();
  if (left !== "auto") return [parseFloat(left), parseFloat(left) + panelWidth];
  return [viewport - parseFloat(right) - panelWidth, viewport - parseFloat(right)];
}

test("a menu lines up with its button where it fits", () => {
  expect(sides("start", 1280, { left: 300, right: 370 })).toEqual([300, 556]);
  expect(sides("end", 1280, { left: 1200, right: 1236 })).toEqual([980, 1236]);
});

test("a menu never runs off the side of a phone", () => {
  // The Sort button of a 375px toolbar: the panel used to end at 495.
  expect(sides("start", 375, { left: 239, right: 275 })).toEqual([111, 367]);
  // The same button lined up by its other edge, near the left of a 320px one.
  expect(sides("end", 320, { left: 100, right: 136 })).toEqual([8, 264]);
});

test("a menu wider than the screen starts at its left side", () => {
  panelWidth = 340;
  expect(sides("start", 320, { left: 200, right: 236 })[0]).toBe(8);
});
