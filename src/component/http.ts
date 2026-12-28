import { httpRouter } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import { env, httpAction, internalMutation } from "./_generated/server.js";
import { eventArgs } from "./hooks.js";
import { requestRead } from "./sync.js";
import { isAnonymous, succeeded } from "./tables.js";

type Event = {
  id: string;
  type: string;
  app_user_id?: string | null;
  original_app_user_id?: string | null;
  aliases?: string[] | null;
  transferred_from?: string[] | null;
  transferred_to?: string[] | null;
  redeemed_by?: string[] | null;
};

const NO_ACCESS_CHANGE = new Set([
  "TEST",
  "VIRTUAL_CURRENCY_TRANSACTION",
  "PRICE_INCREASE_CONSENT_REQUIRED",
  "PRICE_INCREASE_CONSENT_APPROVED",
  "INVOICE_ISSUANCE",
  "EXPERIMENT_ENROLLMENT",
  "EXPERIMENT_EXPOSURE",
]);
const SIGNATURE_TOLERANCE_S = 300;
const encoder = new TextEncoder();

/** Convex refuses names that start with $ or aren't ASCII, as metadata can have. */
const withValidNames = (_: string, value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).map(([name, field]) => [
          /^\$|[^ -~]/.test(name) ? encodeURIComponent(name) : name,
          field,
        ]),
      )
    : value;

const withoutBearer = (header: string) =>
  header.replace(/^\s*bearer\s/i, "").trim();

const digest = async (text: string) =>
  new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(text)),
  ).join();

/** Compares hashes, so the time taken says nothing about the password. */
const sameSecret = async (actual: string, expected: string) =>
  !!expected && (await digest(actual)) === (await digest(expected));

async function validSignature(
  header: string,
  body: Uint8Array,
  secret: string,
): Promise<boolean> {
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header) ?? [];
  if (
    !t ||
    !v1 ||
    Math.abs(Date.now() / 1000 - Number(t)) > SIGNATURE_TOLERANCE_S
  )
    return false;
  const prefix = encoder.encode(`${t}.`);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);
  const signature = Uint8Array.from(v1.match(/../g) ?? [], (hex) =>
    Number.parseInt(hex, 16),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return await crypto.subtle.verify("HMAC", key, signature, signed);
}

function customersToRead(event: Event): Set<string> {
  if (NO_ACCESS_CHANGE.has(event.type)) return new Set();
  const others = [event.original_app_user_id, ...(event.aliases ?? [])].filter(
    (id) => id && !isAnonymous(id),
  );
  const ids = [
    event.app_user_id,
    ...others,
    ...(event.transferred_from ?? []),
    ...(event.transferred_to ?? []),
    ...(event.redeemed_by ?? []),
  ];
  return new Set(ids.filter((id): id is string => !!id));
}

export const receive = internalMutation({
  args: eventArgs,
  returns: v.boolean(),
  handler: async (ctx, { event }) => {
    const seen = await ctx.db
      .query("events")
      .withIndex("by_event_id", (q) => q.eq("eventId", event.id))
      .unique();
    if (seen) return true;
    for (const appUserId of customersToRead(event))
      await requestRead(ctx, appUserId);
    if (
      env.ON_EVENT &&
      !(await succeeded(ctx.runMutation(env.ON_EVENT, { event })))
    )
      return false;
    await ctx.db.insert("events", { eventId: event.id });
    return true;
  },
});

function refuse(reason: string): Response {
  console.error(`[revenuecat] Refused a webhook. ${reason}`);
  return new Response(null, { status: 401 });
}

const http = httpRouter();

http.route({
  path: "/revenuecat",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (
      !(await sameSecret(
        withoutBearer(request.headers.get("authorization") ?? ""),
        withoutBearer(env.WEBHOOK_AUTH),
      ))
    )
      return refuse("Its authorization header isn't the same as WEBHOOK_AUTH.");
    const body = new Uint8Array(await request.arrayBuffer());
    const signature =
      request.headers.get("x-revenuecat-webhook-signature") ?? "";
    if (
      env.SIGNING_SECRET &&
      !(await validSignature(signature, body, env.SIGNING_SECRET))
    )
      return refuse("Its signature doesn't match SIGNING_SECRET.");
    let event;
    try {
      ({ event } = JSON.parse(new TextDecoder().decode(body), withValidNames));
    } catch {
      return new Response(null, { status: 400 });
    }
    if (typeof event?.id !== "string")
      return new Response(null, { status: 400 });
    const { subscriber_attributes: _, ...rest } = event;
    const save = () => ctx.runMutation(internal.http.receive, { event: rest });
    const handled = await save().catch(async () => {
      await new Promise((done) => setTimeout(done, 200 + Math.random() * 800));
      return await save();
    });
    return new Response(null, { status: handled ? 200 : 500 });
  }),
});

export default http;
