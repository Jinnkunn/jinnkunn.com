import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Finishes `work` after the answer has been sent, so the person at the screen
 * does not wait for it. Cloudflare allows it 30 more seconds. It has to deal
 * with its own errors: nobody is left to show them to.
 */
export function afterResponse(work: () => Promise<unknown>): void {
  const settled = work().catch(() => undefined);
  try {
    getCloudflareContext().ctx.waitUntil(settled);
  } catch {
    // Outside Cloudflare the server keeps running, and the work with it.
  }
}
