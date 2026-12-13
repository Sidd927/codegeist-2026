// A Forge async-events queue stand-in with the documented delivery semantics
// (developer.atlassian.com/platform/forge/runtime-reference/async-events-api): at most 50 events and
// 200 KB per push, `delayInSeconds` (≤ 900), at-least-once delivery, a returned InvocationError
// ({ retryAfter }) or a throw re-delivers the event with `retryContext` until its 24-hour retention
// window ends, after which it is dropped. For tests only; it is not evidence of live Forge behaviour.
export const RETENTION_MS = 24 * 3_600_000;
/** A Forge queue stand-in with the documented delivery semantics (see the file header). */
export function forgeQueue(clock) {
  const pending = [];
  const q = {
    pending, dropped: [], pushes: 0, failNext: 0, failAll: false,
    // Forge documents retryContext.retentionWindow as optional: tests can leave it out.
    omitRetentionWindow: false,
    async push(events) {
      const list = Array.isArray(events) ? events : [events];
      if (list.length > 50) throw new Error('too many events');
      if (Buffer.byteLength(JSON.stringify(list.map((e) => e.body))) > 200 * 1024) throw new Error('payload too big');
      if (q.failAll || q.failNext > 0) {
        q.failNext = Math.max(0, q.failNext - 1);
        throw Object.assign(new Error('queue unavailable'), { code: 'QUEUE_UNAVAILABLE' });
      }
      q.pushes++;
      for (const e of list) {
        if (!e || typeof e.body !== 'object') throw new Error('Event body must be an object.');
        pending.push({ body: structuredClone(e.body), concurrency: e.concurrency, dueAt: clock() + 1000 * Math.min(900, e.delayInSeconds ?? 0), enqueuedAt: clock(), retryCount: 0 });
      }
      return { jobId: `job-${q.pushes}` };
    },
    /** Deliver every event that is due now (in push order); returns how many were delivered. */
    async deliver(consumer, context) {
      let n = 0;
      for (;;) {
        const i = pending.findIndex((e) => e.dueAt <= clock());
        if (i < 0) return n;
        const [e] = pending.splice(i, 1);
        n++;
        const event = { body: structuredClone(e.body), concurrency: e.concurrency, ...(e.retryCount ? { retryContext: { retryCount: e.retryCount, retryReason: 'FUNCTION_RETRY_REQUEST', ...(q.omitRetentionWindow ? {} : { retentionWindow: { startTime: new Date(e.enqueuedAt).toISOString(), remainingTimeMs: e.enqueuedAt + RETENTION_MS - clock() } }) } } : {}) };
        let r;
        try {
          r = await consumer(event, context);
        } catch {
          r = { retryAfter: 60 }; // a throw is an app-level error: retried too
        }
        if (r?.retryAfter !== undefined) {
          const dueAt = clock() + 1000 * Math.min(900, r.retryAfter);
          if (dueAt - e.enqueuedAt > RETENTION_MS) q.dropped.push(e);
          else pending.push({ ...e, retryCount: e.retryCount + 1, dueAt });
        }
      }
    },
  };
  return q;
}

