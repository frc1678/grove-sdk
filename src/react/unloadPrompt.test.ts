import { afterEach, describe, expect, test } from "vitest";
import { resetUnloadPromptsForTests, suppressUnloadPrompts } from "./unloadPrompt";

afterEach(() => resetUnloadPromptsForTests());

describe("leave-page prompts", () => {
  test("a listener added afterwards, as @convex-dev/auth's is, never runs", () => {
    const target = new EventTarget();
    suppressUnloadPrompts(target as unknown as Window);
    let asked = false;
    target.addEventListener("beforeunload", (event) => {
      asked = true;
      event.preventDefault();
    });
    const event = new Event("beforeunload", { cancelable: true });
    target.dispatchEvent(event);
    expect(asked).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  test("installed once however often it is asked for", () => {
    let added = 0;
    const target = { addEventListener: (type: string) => void (added += type === "beforeunload" ? 1 : 0) };
    suppressUnloadPrompts(target);
    suppressUnloadPrompts(target);
    expect(added).toBe(1);
  });
});
