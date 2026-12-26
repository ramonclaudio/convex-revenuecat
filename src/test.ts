/// <reference types="vite/client" />
import type { TestConvex } from "convex-test";
import {
  componentsGeneric,
  type GenericSchema,
  type SchemaDefinition,
} from "convex/server";
import { type Infer, v } from "convex/values";
import type { ComponentApi } from "./component/_generated/component.js";
import { internalMutation } from "./component/_generated/server.js";
import schema, { snapshot } from "./component/schema.js";
import { subscriberOf } from "./component/tables.js";

type Test = TestConvex<SchemaDefinition<GenericSchema, boolean>>;

const testing = {
  setCustomer: internalMutation({
    args: { appUserId: v.string(), customer: snapshot },
    returns: v.null(),
    handler: async (ctx, { appUserId, customer }) => {
      const row = await subscriberOf(ctx, appUserId);
      if (row) await ctx.db.patch("subscribers", row._id, customer);
      else await ctx.db.insert("subscribers", { appUserId, ...customer });
      return null;
    },
  }),
};

const modules = {
  ...import.meta.glob("./component/**/*.ts"),
  "./component/testing.ts": async () => testing,
};

/** Adds the component to a `convex-test` instance and returns its API. */
export function register(t: Test, name = "revenuecat"): ComponentApi {
  t.registerComponent(name, schema, modules);
  return componentsGeneric()[name] as unknown as ComponentApi;
}

/** Sets what the component knows about a customer, without RevenueCat. */
export async function setCustomer(
  t: Test,
  appUserId: string,
  customer: Partial<Infer<typeof snapshot>>,
  name = "revenuecat",
): Promise<void> {
  await t.mutation((componentsGeneric()[name] as any).testing.setCustomer, {
    appUserId,
    customer: { entitlements: [], subscriptions: [], ...customer },
  });
}

export default { register, setCustomer, schema, modules };
