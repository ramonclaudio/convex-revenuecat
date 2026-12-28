import { defineComponent } from "convex/server";
import { v } from "convex/values";
import { accessChangeArgs, eventArgs } from "./hooks.js";

const hook = { fnType: "mutation", returns: v.null() } as const;

export default defineComponent("revenuecat", {
  env: {
    API_KEY: v.string(),
    PROJECT_ID: v.string(),
    WEBHOOK_AUTH: v.string(),
    SIGNING_SECRET: v.optional(v.string()),
    ON_ACCESS_CHANGE: v.optional(
      v.function({ ...hook, args: accessChangeArgs }),
    ),
    ON_EVENT: v.optional(v.function({ ...hook, args: eventArgs })),
  },
});
