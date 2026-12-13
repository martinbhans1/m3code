// @effect-diagnostics nodeBuiltinImport:off
// Set M3_BENCH_PROVIDER=1 and run from the repository root:
// vp test --reporter=verbose --exclude "**/.claude/**" EventNdjsonLogger.bench.test.ts apps/desktop/src/preview/Manager.test.ts
// A real clock matters here. Count idle timer callbacks, not just total CPU time:
// other apps, coverage and V8 garbage collection can skew short CPU samples.
import { createHook } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";

if (process.env.M3_BENCH_PROVIDER === "1") {
  it.live("measures two event streams across 40 conversations followed by idle time", () =>
    Effect.gen(function* () {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m3-provider-bench-"));
      const timers = new Set<number>();
      let idleCallbacks = 0;
      let idle = false;
      const hook = createHook({
        init(id, type) {
          if (type === "Timeout") timers.add(id);
        },
        before(id) {
          if (timers.delete(id) && idle) idleCallbacks++;
        },
        destroy(id) {
          timers.delete(id);
        },
      });
      const threads = Array.from({ length: 40 }, (_, i) => ThreadId.make("thread-" + i));
      const files = path.join(dir, "provider.ndjson");
      const native = yield* makeEventNdjsonLogger(files, { stream: "native" });
      const canonical = yield* makeEventNdjsonLogger(files, { stream: "canonical" });
      if (!native || !canonical) throw new Error("Cannot initialize event loggers");
      try {
        hook.enable();
        const start = performance.now();
        for (const threadId of threads) {
          for (let i = 0; i < 20; i++) {
            yield* native.write(
              { event: { method: "item/agentMessage/delta", payload: { delta: "a" } } },
              threadId,
            );
            yield* canonical.write({ type: "content.delta", delta: "a" }, threadId);
          }
          yield* native.write({ event: { method: "turn/completed" } }, threadId);
          yield* canonical.write({ type: "turn.completed" }, threadId);
        }
        const enqueueMs = Math.round(performance.now() - start);
        yield* Effect.sleep(500);
        const idleStart = process.cpuUsage();
        idle = true;
        const pendingTimers = timers.size;
        yield* Effect.sleep(900);
        const idleUsage = process.cpuUsage(idleStart);
        hook.disable();
        yield* native.close();
        yield* canonical.close();
        const lines = fs
          .readdirSync(dir)
          .map((name) => fs.readFileSync(path.join(dir, name), "utf8"))
          .join("");
        yield* Effect.logInfo({
          enqueueMs,
          pendingTimers,
          idleCallbacks: idleCallbacks - 1, // subtract the 900 ms measurement timer
          idleCpuMs: (idleUsage.system + idleUsage.user) / 1000,
          bytes: Buffer.byteLength(lines),
          records: lines.split("\n").length - 1,
          completions: lines.match(/turn[./]completed/g)?.length,
        });
      } finally {
        hook.disable();
        yield* native.close();
        yield* canonical.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }),
  );
} else {
  it.skip("measures idle provider logging with M3_BENCH_PROVIDER=1", () => {});
}
