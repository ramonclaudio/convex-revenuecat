import { type Infer, v } from "convex/values";

export const accessChangeArgs = {
  appUserId: v.string(),
  entitlementId: v.string(),
  active: v.boolean(),
  expiresAt: v.union(v.number(), v.null()),
};

export const eventArgs = { event: v.any() };

const accessChange = v.object(accessChangeArgs);
export type AccessChange = Infer<typeof accessChange>;
