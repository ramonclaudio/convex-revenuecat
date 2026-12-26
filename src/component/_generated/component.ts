/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    lib: {
      deleteCustomer: FunctionReference<
        "mutation",
        "internal",
        { appUserId: string },
        null,
        Name
      >;
      getCustomer: FunctionReference<
        "query",
        "internal",
        { appUserId: string },
        {
          entitlements: Array<{ expiresAt: number | null; id: string }>;
          subscriptions: Array<{
            entitlementIds: Array<string>;
            givesAccess: boolean;
            id: string;
            isSandbox: boolean;
            managementUrl: string | null;
            periodEndsAt: number | null;
            productId: string | null;
            startedAt: number;
            status: string;
            store: string;
            willRenew: boolean;
          }>;
        } | null,
        Name
      >;
      hasEntitlement: FunctionReference<
        "query",
        "internal",
        { appUserId: string; entitlementId: string },
        boolean,
        Name
      >;
      refresh: FunctionReference<
        "mutation",
        "internal",
        { appUserId: string },
        null,
        Name
      >;
    };
  };
