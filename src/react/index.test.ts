// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useRevenueCat } from "./index.js";

const ANONYMOUS = "$RCAnonymousID:1";

type Info = { entitlements: { active: Record<string, object> } };
let sdkUser: string;
let onPhone: Map<string, string[]>;
let inConvex: Map<string, string[]>;
let listeners: ((info: Info) => void)[];
let delays: Record<string, number>;
let failures: number;
let calls: string[];
let refreshes: string[];
let refresh: () => Promise<unknown>;
let signedIn: boolean;
let root: ReturnType<typeof createRoot>;

const info = (): Info => ({
  entitlements: {
    active: Object.fromEntries(
      (onPhone.get(sdkUser) ?? []).map((id) => [id, {}]),
    ),
  },
});

const purchases = {
  async logIn(id: string) {
    calls.push(`logIn ${id}`);
    await new Promise((done) => setTimeout(done, delays[id] ?? 10));
    if (failures-- > 0) throw new Error("offline");
    if (sdkUser === ANONYMOUS && onPhone.has(ANONYMOUS))
      onPhone.set(id, onPhone.get(ANONYMOUS)!);
    sdkUser = id;
    return { customerInfo: info() };
  },
  async logOut() {
    calls.push("logOut");
    sdkUser = ANONYMOUS;
  },
  isAnonymous: async () => sdkUser === ANONYMOUS,
  addCustomerInfoUpdateListener: (listener: (info: Info) => void) =>
    void listeners.push(listener),
  removeCustomerInfoUpdateListener(listener: (info: Info) => void) {
    listeners = listeners.filter((other) => other !== listener);
  },
};

function App({ userId }: { userId: string | null | undefined }) {
  const ids = (userId && inConvex.get(userId)) || [];
  const customer = {
    entitlements: ids.map((id) => ({ id, expiresAt: null })),
  };
  signedIn = useRevenueCat(purchases, { userId, customer, refresh });
  return null;
}

const show = (userId: string | null | undefined) =>
  act(async () => root.render(createElement(App, { userId })));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const buy = (id: string) =>
  act(async () => {
    onPhone.set(sdkUser, [id]);
    for (const listener of listeners) listener(info());
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  sdkUser = ANONYMOUS;
  onPhone = new Map();
  inConvex = new Map();
  listeners = [];
  delays = {};
  failures = 0;
  calls = [];
  refreshes = [];
  refresh = async () => refreshes.push(sdkUser);
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  expect(listeners).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("doesn't refresh when the phone and Convex agree", async () => {
  onPhone.set("ann", ["premium"]);
  inConvex.set("ann", ["premium"]);
  await show("ann");
  await wait(60_000);
  expect(signedIn).toBe(true);
  expect(refreshes).toEqual([]);
});

test("refreshes once after a purchase", async () => {
  await show("ann");
  await wait(10);
  await buy("premium");
  await wait(60_000);
  expect(refreshes).toEqual(["ann"]);
});

test("refreshes after a login that brings an earlier purchase", async () => {
  await show(null);
  await wait(10);
  await buy("premium");
  expect(refreshes).toEqual([]);
  await show("ann");
  expect(signedIn).toBe(false);
  await wait(10);
  expect(signedIn).toBe(true);
  expect(refreshes).toEqual(["ann"]);
});

test("tries a failed login and a failed refresh again", async () => {
  failures = 1;
  onPhone.set("ann", ["premium"]);
  refresh = async () => {
    refreshes.push(sdkUser);
    if (refreshes.length === 1) throw new Error("offline");
  };
  await show("ann");
  await wait(10);
  expect(signedIn).toBe(false);
  await wait(5_010);
  expect(signedIn).toBe(true);
  await wait(60_000);
  expect(refreshes).toEqual(["ann", "ann"]);
});

test("ends on the last account, even when an earlier login is slower", async () => {
  delays = { ann: 1_000 };
  onPhone.set("ann", ["premium"]);
  await show("ann");
  await wait(10);
  await show("bob");
  await wait(2_000);
  expect(sdkUser).toBe("bob");
  expect(refreshes).toEqual([]);
});

test("logs out when signed out, but not while auth is loading", async () => {
  await show(undefined);
  await wait(10);
  await show("ann");
  await wait(10);
  await show(undefined);
  await wait(10);
  expect(calls).toEqual(["logIn ann"]);
  await show(null);
  await wait(10);
  expect(calls).toEqual(["logIn ann", "logOut"]);
  expect(signedIn).toBe(false);
});
