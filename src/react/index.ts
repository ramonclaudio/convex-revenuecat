import { useEffect, useRef, useState } from "react";
import type { Customer } from "../component/schema.js";

type CustomerInfo = { entitlements: { active: object } };

/** The parts of `react-native-purchases` this uses. */
type PurchasesSdk = {
  logIn(userId: string): Promise<{ customerInfo: CustomerInfo }>;
  logOut(): Promise<unknown>;
  isAnonymous(): Promise<boolean>;
  addCustomerInfoUpdateListener(listener: (info: CustomerInfo) => void): void;
  removeCustomerInfoUpdateListener(
    listener: (info: CustomerInfo) => void,
  ): unknown;
};

const RETRY_MS = 5_000;
const list = (ids: string[]) => ids.sort().join();

/** Runs the task until it works. Returns a function that stops it. */
function retry(task: () => Promise<unknown>): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const run = () => {
    task().catch((error) => {
      if (stopped) return;
      console.warn("[revenuecat]", error);
      timer = setTimeout(run, RETRY_MS);
    });
  };
  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/**
 * Signs your user in to RevenueCat, and refreshes Convex when the phone and
 * Convex don't agree on what the user has. Returns true once they are signed
 * in, so a purchase can't end up on an anonymous ID.
 */
export function useRevenueCat(
  purchases: PurchasesSdk,
  {
    userId,
    customer,
    refresh,
  }: {
    /** Your user's ID, null when signed out, undefined while loading. */
    userId: string | null | undefined;
    /** What `getCustomer` returned, undefined while loading. */
    customer: Pick<Customer, "entitlements"> | null | undefined;
    /** Your mutation that calls `refresh`. */
    refresh: () => Promise<unknown>;
  },
): boolean {
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [phone, setPhone] = useState<{ userId: string; active: string }>();

  useEffect(() => {
    if (userId === undefined) return;
    let current = true;
    const save = ({ entitlements }: CustomerInfo) => {
      if (current && userId)
        setPhone({ userId, active: list(Object.keys(entitlements.active)) });
    };
    const signIn = async () => {
      if (!current) return;
      if (userId) {
        save((await purchases.logIn(userId)).customerInfo);
        if (current) purchases.addCustomerInfoUpdateListener(save);
      } else if (!(await purchases.isAnonymous())) await purchases.logOut();
    };
    const stop = retry(() => {
      const turn = queue.current.then(signIn);
      queue.current = turn.catch(() => {});
      return turn;
    });
    return () => {
      current = false;
      stop();
      purchases.removeCustomerInfoUpdateListener(save);
    };
  }, [purchases, userId]);

  const onPhone = userId && phone?.userId === userId ? phone.active : undefined;
  const inConvex =
    customer === undefined
      ? undefined
      : list(customer?.entitlements.map((e) => e.id) ?? []);
  const differs =
    onPhone !== undefined && inConvex !== undefined && onPhone !== inConvex;

  useEffect(() => {
    if (differs) return retry(refresh);
  }, [userId, onPhone, inConvex, differs]);

  return onPhone !== undefined;
}
