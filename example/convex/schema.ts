import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { accessChangeArgs } from "convex-revenuecat";

export default defineSchema({
  accessChanges: defineTable(accessChangeArgs),
  coins: defineTable({ appUserId: v.string(), coins: v.number() }),
});
