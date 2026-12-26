import { type Package, Purchases } from "@revenuecat/purchases-js";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { api } from "../convex/_generated/api";

const purchases = Purchases.configure({
  apiKey: import.meta.env.VITE_REVENUECAT_API_KEY as string,
  appUserId: "demo-user",
});
const date = (ms: number | null) =>
  ms === null ? "never" : new Date(ms).toLocaleString();

export function App() {
  const isPremium = useQuery(api.revenuecat.isPremium);
  const customer = useQuery(api.revenuecat.customer);
  const changes = useQuery(api.revenuecat.accessChanges);
  const refresh = useMutation(api.revenuecat.refresh);
  const [packages, setPackages] = useState<Package[]>([]);
  const [message, setMessage] = useState("");

  useEffect(() => {
    purchases
      .getOfferings()
      .then((o) => setPackages(o.current?.availablePackages ?? []))
      .catch((e: unknown) => setMessage(String(e)));
  }, []);

  const buy = async (rcPackage: Package) => {
    try {
      await purchases.purchase({ rcPackage });
      await refresh();
    } catch (e) {
      setMessage(String(e));
    }
  };

  return (
    <main
      style={{ maxWidth: 640, margin: "48px auto", font: "16px system-ui" }}
    >
      <h1>{isPremium ? "You have premium" : "You don't have premium"}</h1>
      {packages.map((p) => (
        <button key={p.identifier} onClick={() => void buy(p)}>
          Buy {p.webBillingProduct.title}
        </button>
      ))}{" "}
      <button onClick={() => void refresh()}>Refresh</button>
      <p role="alert">{message}</p>
      <h2>Subscriptions</h2>
      <ul>
        {customer?.subscriptions.map((s) => (
          <li key={s.id}>
            {s.productId}: {s.status}, {s.willRenew ? "renews" : "ends"}{" "}
            {date(s.periodEndsAt)}
          </li>
        ))}
      </ul>
      <h2>Access changes</h2>
      <ul>
        {changes?.map((c) => (
          <li key={c._id}>
            {date(c._creationTime)}: {c.entitlementId} {c.active ? "on" : "off"}
          </li>
        ))}
      </ul>
    </main>
  );
}
