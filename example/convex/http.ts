import { httpRouter } from "convex/server";
import { RevenueCat } from "convex-revenuecat";
import { components, internal } from "./_generated/api";

const http = httpRouter();

const revenuecat = new RevenueCat(components.revenuecat, {
  REVENUECAT_WEBHOOK_AUTH: process.env.REVENUECAT_WEBHOOK_AUTH,
  hooks: {
    onConsumablePurchased: internal.subscriptions.recordTokenPack,
    onConsumableRefunded: internal.subscriptions.refundTokenPack,
  },
});

revenuecat.registerRoutes(http);

export default http;
