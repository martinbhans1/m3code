# Handoff and reconnect measurements

Synthetic runs on Windows with local data. Neither test measures provider latency.

## History reconstruction

Run `node apps/server/scripts/handoff-bench.ts`. For the baseline, point its import at the old standalone `apps/server/src/provider/sessionSeedHistory.ts` from `ec4ec40e37`. Each process warms up five times and reports the median of 31 samples over the same 10,000 messages.

Three baseline processes measured 0.725, 0.509 and 0.520 ms. Three updated processes measured 0.223, 0.293 and 0.326 ms. An earlier pair was essentially flat at 0.405 and 0.402 ms. These sub-millisecond timings vary with system load. The predictable savings are avoiding reconstruction entirely on session reuse and bounding the candidate list to 80 references plus the original request on session start. Counting omissions still scans the history.

## Oversized WebSocket replay

Run in PowerShell from the repository root.

```powershell
$env:M3_BENCH_REPLAY='1'
vp test run --reporter=verbose --exclude '**/.claude/**' OrchestrationReplay.bench.test.ts
```

For 256 events of 64 KiB each in SQLite, the median over nine samples after warmup was 27.741 ms for full collection and decoding versus 0.438 ms for detecting overflow and rejecting the request. A client must then refresh its snapshot. This excludes snapshot cost and says nothing about normal replay latency. The WebSocket budget is 1,000 events or 8 MiB of stored JSON. Server recovery still reads the full history.
