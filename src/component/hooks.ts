import { v } from "convex/values";
import { entitlement } from "./schema.js";

const { id: entitlementId, ...change } = entitlement.fields;

export const accessChangeArgs = {
  appUserId: v.string(),
  entitlementId,
  active: v.boolean(),
  ...change,
};

export const eventArgs = { event: v.any() };
