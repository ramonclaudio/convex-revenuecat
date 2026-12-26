import type {
  GenericDataModel,
  GenericMutationCtx,
  GenericQueryCtx,
} from "convex/server";
import type { ComponentApi } from "../component/_generated/component.js";

export {
  type AccessChange,
  accessChangeArgs,
  eventArgs,
} from "../component/hooks.js";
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

  /** Whether the customer has this entitlement right now. */
  hasEntitlement(
    ctx: QueryCtx,
    args: User & { entitlementId: string },
  ): Promise<boolean> {
    return ctx.runQuery(this.component.lib.hasEntitlement, args);
  }

  /** The customer's active entitlements and all subscriptions, or null. */
  getCustomer(ctx: QueryCtx, args: User): Promise<Customer | null> {
    return ctx.runQuery(this.component.lib.getCustomer, args);
  }

  /** Reads the customer from RevenueCat again, at most every 10 seconds. */
  refresh(ctx: MutationCtx, args: User): Promise<null> {
    return ctx.runMutation(this.component.lib.refresh, args);
  }

  /** Deletes what's stored here about the customer, except their ID. */
  deleteCustomer(ctx: MutationCtx, args: User): Promise<null> {
    return ctx.runMutation(this.component.lib.deleteCustomer, args);
  }
}
