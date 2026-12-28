import type {
  GenericDataModel,
  GenericMutationCtx,
  GenericQueryCtx,
} from "convex/server";
import type { ComponentApi } from "../component/_generated/component.js";

export { accessChangeArgs, eventArgs } from "../component/hooks.js";
export { snapshot as vCustomer } from "../component/schema.js";

type QueryCtx = Pick<GenericQueryCtx<GenericDataModel>, "runQuery">;
type MutationCtx = Pick<GenericMutationCtx<GenericDataModel>, "runMutation">;
type User = { appUserId: string };

export type Customer = NonNullable<
  ComponentApi["lib"]["getCustomer"]["_returnType"]
>;
export type Entitlement = Customer["entitlements"][number];
export type Subscription = Customer["subscriptions"][number];

export class RevenueCat {
  constructor(private readonly component: ComponentApi) {}

  /** Checks if the customer has this entitlement now. */
  hasEntitlement(
    ctx: QueryCtx,
    args: User & { entitlementId: string },
  ): Promise<boolean> {
    return ctx.runQuery(this.component.lib.hasEntitlement, args);
  }

  /** Gets active entitlements and all subscriptions, or null for an unknown customer. */
  getCustomer(ctx: QueryCtx, args: User): Promise<Customer | null> {
    return ctx.runQuery(this.component.lib.getCustomer, args);
  }

  /** Reads the customer from RevenueCat again, at most every 10 seconds. */
  refresh(ctx: MutationCtx, args: User): Promise<null> {
    return ctx.runMutation(this.component.lib.refresh, args);
  }

  /** Deletes the customer's data from Convex, except their IDs. */
  deleteCustomer(ctx: MutationCtx, args: User): Promise<null> {
    return ctx.runMutation(this.component.lib.deleteCustomer, args);
  }
}
