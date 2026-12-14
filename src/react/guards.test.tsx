import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type MeStub = { _id: string; _creationTime: number; status: string } | null | undefined;

// A JWT-shaped token carrying the given claims; the signature is never read.
function jwt(claims: Record<string, unknown>) {
  const payload = btoa(JSON.stringify({ sub: "u1|s1", exp: Math.floor(Date.now() / 1000) + 3600, ...claims }));
  return `e30.${payload.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.sig`;
}

const ACTIVE_ME = { _id: "u1", _creationTime: 0, status: "active" };

const state = vi.hoisted(() => ({
  app: { isLoading: false, isAuthenticated: true },
  grove: { isLoading: false, isAuthenticated: true },
  token: null as string | null,
  me: undefined as MeStub,
}));

vi.mock("convex/react", () => ({ useConvexAuth: () => state.app }));
vi.mock("./provider", () => ({
  useGrove: () => ({
    ...state.grove,
    token: state.token,
    signInPath: "/sign-in",
    appName: "Test",
    signOut: async () => {},
  }),
  useGroveQuery: () => state.me,
}));

const { AUTH_PROBLEM_DELAY_MS, RequireSignedIn, useMe } = await import("./guards");

let mounts = 0;

function Child() {
  useEffect(() => {
    mounts += 1;
  }, []);
  return <div>page content</div>;
}

function mount() {
  const view = render(
    <RequireSignedIn>
      <Child />
    </RequireSignedIn>,
  );
  return (next: { isLoading: boolean; isAuthenticated: boolean }) => {
    state.app = next;
    act(() => {
      view.rerender(
        <RequireSignedIn>
          <Child />
        </RequireSignedIn>,
      );
    });
  };
}

const authProblemShown = () => screen.queryByText(/could not verify your sign-in/i) !== null;
const childShown = () => screen.queryByText("page content") !== null;

beforeEach(() => {
  mounts = 0;
  state.app = { isLoading: false, isAuthenticated: true };
  state.grove = { isLoading: false, isAuthenticated: true };
  state.token = jwt({ status: "active" });
  state.me = ACTIVE_ME;
  vi.useFakeTimers();
});

afterEach(() => {
  // Auto-cleanup only registers itself when vitest runs with globals.
  cleanup();
  vi.useRealTimers();
});

describe("RequireSignedIn", () => {
  test("keeps children mounted through a token rotation", () => {
    const update = mount();
    expect(childShown()).toBe(true);
    expect(mounts).toBe(1);

    // The app client goes unauthenticated while it verifies the rotated JWT.
    update({ isLoading: false, isAuthenticated: false });
    expect(childShown()).toBe(true);
    expect(authProblemShown()).toBe(false);

    act(() => void vi.advanceTimersByTime(AUTH_PROBLEM_DELAY_MS - 100));
    expect(childShown()).toBe(true);

    update({ isLoading: false, isAuthenticated: true });
    act(() => void vi.advanceTimersByTime(AUTH_PROBLEM_DELAY_MS));
    expect(childShown()).toBe(true);
    expect(authProblemShown()).toBe(false);
    // Never remounted: long-running page state survives the rotation.
    expect(mounts).toBe(1);
  });

  test("shows the auth problem once the unauthenticated window persists", () => {
    const update = mount();
    update({ isLoading: false, isAuthenticated: false });

    act(() => void vi.advanceTimersByTime(AUTH_PROBLEM_DELAY_MS));
    expect(authProblemShown()).toBe(true);
    expect(childShown()).toBe(false);
  });

  test("an app client that was never authenticated fails immediately", () => {
    state.app = { isLoading: false, isAuthenticated: false };
    mount();

    expect(authProblemShown()).toBe(true);
    expect(childShown()).toBe(false);
    expect(mounts).toBe(0);
  });

  test("a resolved rotation cancels its timer instead of arming a later one", () => {
    const update = mount();

    // First blip: starts a 3s timer, then recovers before it fires.
    update({ isLoading: false, isAuthenticated: false });
    act(() => void vi.advanceTimersByTime(1000));
    update({ isLoading: false, isAuthenticated: true });

    // Second blip starts its own fresh 3s timer at this later point in time.
    update({ isLoading: false, isAuthenticated: false });
    act(() => void vi.advanceTimersByTime(2100));
    // Only 2.1s since the second blip: too soon for either timer to have
    // legitimately fired, unless the first blip's uncancelled timer (armed
    // 1s earlier) reached its 3s mark and fired early.
    expect(childShown()).toBe(true);
    expect(authProblemShown()).toBe(false);
  });
});

// Someone coming back to an app they are already signed in to: the token is
// on the device, and nothing has come back from either deployment yet.
describe("RequireSignedIn before any deployment has answered", () => {
  const spinnerShown = () => screen.queryByLabelText("Loading") !== null;

  beforeEach(() => {
    state.grove = { isLoading: true, isAuthenticated: false };
    state.app = { isLoading: true, isAuthenticated: false };
    state.me = undefined;
  });

  test("a stored session mounts the page at once", () => {
    mount();
    expect(childShown()).toBe(true);
    expect(spinnerShown()).toBe(false);
  });

  test("the page stays mounted as the answers arrive", () => {
    const update = mount();
    state.grove = { isLoading: false, isAuthenticated: true };
    update({ isLoading: true, isAuthenticated: false });
    state.me = ACTIVE_ME;
    update({ isLoading: false, isAuthenticated: true });
    expect(childShown()).toBe(true);
    expect(mounts).toBe(1);
  });

  test("no stored session waits", () => {
    state.token = null;
    mount();
    expect(childShown()).toBe(false);
    expect(spinnerShown()).toBe(true);
  });

  test("a pending account's token shows the holding page, not the app", () => {
    state.token = jwt({ status: "pending" });
    mount();
    expect(childShown()).toBe(false);
    expect(screen.queryByText(/pending approval/i)).not.toBeNull();
  });

  test("a token that doesn't say waits for the account", () => {
    state.token = jwt({});
    const update = mount();
    expect(childShown()).toBe(false);
    state.me = ACTIVE_ME;
    update(state.app);
    expect(childShown()).toBe(true);
  });

  test("the live account overrides the token once it loads", () => {
    const update = mount();
    expect(childShown()).toBe(true);
    state.grove = { isLoading: false, isAuthenticated: true };
    state.me = { _id: "u1", _creationTime: 0, status: "archived" };
    update(state.app);
    expect(childShown()).toBe(false);
    expect(screen.queryByText(/archived/i)).not.toBeNull();
  });

  test("the app deployment refusing the token reports the problem", () => {
    const update = mount();
    update({ isLoading: false, isAuthenticated: false });
    expect(authProblemShown()).toBe(true);
    expect(childShown()).toBe(false);
  });

  test("an expired stored token waits for its replacement by default", () => {
    state.token = jwt({ status: "active", exp: Math.floor(Date.now() / 1000) - 60 });
    const update = mount();
    expect(childShown()).toBe(false);
    expect(spinnerShown()).toBe(true);
    state.token = jwt({ status: "active" });
    update(state.app);
    expect(childShown()).toBe(true);
  });

  test('when="stored" mounts on an expired token too', () => {
    state.token = jwt({ status: "active", exp: Math.floor(Date.now() / 1000) - 60 });
    render(
      <RequireSignedIn when="stored">
        <Child />
      </RequireSignedIn>,
    );
    expect(childShown()).toBe(true);
  });

  test('when="verified" waits for the Grove, the account and the app, as the gate used to', () => {
    const view = render(
      <RequireSignedIn when="verified">
        <Child />
      </RequireSignedIn>,
    );
    const again = () =>
      act(() => {
        view.rerender(
          <RequireSignedIn when="verified">
            <Child />
          </RequireSignedIn>,
        );
      });
    expect(childShown()).toBe(false);
    state.grove = { isLoading: false, isAuthenticated: true };
    again();
    expect(childShown()).toBe(false);
    state.me = ACTIVE_ME;
    again();
    expect(childShown()).toBe(false);
    state.app = { isLoading: false, isAuthenticated: true };
    again();
    expect(childShown()).toBe(true);
    expect(mounts).toBe(1);
  });

  test("the Grove refusing the session takes the page away", () => {
    const update = mount();
    state.grove = { isLoading: false, isAuthenticated: false };
    state.token = null;
    update({ isLoading: false, isAuthenticated: false });
    expect(childShown()).toBe(false);
  });
});

describe("useMe", () => {
  function Name() {
    const me = useMe();
    return <div>{me === undefined ? "nobody yet" : `${me?.name} (${me?.effectiveRole})`}</div>;
  }

  test("is the account the token describes until users.me loads, then the live one", () => {
    state.grove = { isLoading: true, isAuthenticated: false };
    state.me = undefined;
    state.token = jwt({ status: "active", name: "Ada", role: "student", effectiveRole: "admin" });
    const view = render(<Name />);
    expect(screen.queryByText("Ada (admin)")).not.toBeNull();

    state.grove = { isLoading: false, isAuthenticated: true };
    state.me = { ...ACTIVE_ME, name: "Ada L.", effectiveRole: "lead" } as MeStub;
    act(() => view.rerender(<Name />));
    expect(screen.queryByText("Ada L. (lead)")).not.toBeNull();
  });

  test("is nothing for someone signed out", () => {
    state.grove = { isLoading: false, isAuthenticated: false };
    state.me = undefined;
    state.token = null;
    render(<Name />);
    expect(screen.queryByText("nobody yet")).not.toBeNull();
  });
});
