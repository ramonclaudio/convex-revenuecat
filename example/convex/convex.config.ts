import { defineApp } from "convex/server";
import { v } from "convex/values";
import revenuecat from "convex-revenuecat/convex.config";
import { internal } from "./_generated/api.js";

const app = defineApp({
  env: {
    REVENUECAT_API_KEY: v.string(),
    REVENUECAT_PROJECT_ID: v.string(),
    REVENUECAT_WEBHOOK_AUTH: v.string(),
  },
});

app.use(revenuecat, {
  httpPrefix: "/webhooks/",
  env: {
    API_KEY: app.env.REVENUECAT_API_KEY,
    PROJECT_ID: app.env.REVENUECAT_PROJECT_ID,
    WEBHOOK_AUTH: app.env.REVENUECAT_WEBHOOK_AUTH,
    ON_ACCESS_CHANGE: internal.revenuecat.onAccessChange,
    ON_EVENT: internal.revenuecat.onEvent,
  },
});

export default app;
