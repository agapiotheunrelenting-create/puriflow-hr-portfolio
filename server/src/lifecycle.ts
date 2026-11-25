// How the process starts and stops on Render (audit, 15 Oct 2026).
import type { Server } from "node:http";

/** A stray failed promise is written to the log instead of bringing the whole app down in the middle of requests. */
export function keepRunningOnStrayErrors(tag: string) {
  process.on("unhandledRejection", (e) => console.error(`[${tag}] unhandled:`, e instanceof Error ? (e.stack ?? e.message) : e));
}

/**
 * Render stops the old copy with SIGTERM once a new version is live: requests in hand (a candidate submitting a test,
 * an upload) finish first, for up to 25 seconds, instead of being cut off. The start scripts begin with `exec` so npm's
 * shell hands over to node: without it the signal stops at the shell and node is killed mid-request.
 */
export function stopGently(server: Server, tag: string) {
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[${tag}] ${signal}: finishing the requests in hand, then stopping`);
    server.close(() => process.exit(0));
    // idle keep-alive connections would otherwise hold the close open
    server.closeIdleConnections?.();
    setTimeout(() => process.exit(0), 25_000).unref();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}
