import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  tokenPacks: defineTable({
    appUserId: v.string(),
    originalTransactionId: v.string(),
    refunded: v.boolean(),
  }).index("by_original_transaction_id", ["originalTransactionId"]),
});
