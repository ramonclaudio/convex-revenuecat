import { cronJobs } from "convex/server";
import { internal } from "./_generated/api.js";

const crons = cronJobs();
crons.interval("find lost reads", { minutes: 10 }, internal.sync.sweep, {});
crons.interval(
  "forget old events",
  { hours: 24 },
  internal.sync.forgetEvents,
  {},
);
crons.interval("upgrade from 0.3", { hours: 24 }, internal.legacy.upgrade, {
  cursor: null,
  queued: 0,
});
export default crons;
