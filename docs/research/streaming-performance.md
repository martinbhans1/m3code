# Streaming and reconnect performance

Local measurements on Windows with Node 24.12.0, using synthetic workloads against the same checkout. The starting revision was `b31ffc240a`, after the conversation features landed. Timings measure the named operations only. They exclude model latency, network transfer, rendering and installed-app startup.

| Workload                                                      |           Before |            After |
| ------------------------------------------------------------- | ---------------: | ---------------: |
| SQLite projection of one 128 KiB reply                        |         685.5 ms |         227.3 ms |
| Prior reply text returned to Node                             | 67,174,400 bytes |          0 bytes |
| Bytes of message text bound to SQL                            |       67,305,472 |          131,072 |
| Thread writes per reply                                       |            2,050 |            1,025 |
| Turn writes per reply                                         |            1,025 |                2 |
| Add a command after 9,900 activities                          |         10.03 ms |          0.41 ms |
| Add to an update/completion history of the same size          |         12.97 ms |          0.69 ms |
| First projection of those histories                           | 11.56 / 12.50 ms | 12.91 / 13.96 ms |
| Short reconnect with three changed conversations in 1,000     |         28.32 ms |          0.30 ms |
| Serialized reconnect item                                     |    697,163 bytes |      2,283 bytes |
| Sidebar reads for one buffered tool burst                     |              401 |                1 |
| Detail updates in the burst                                   |              401 |                2 |
| Re-encoded JSON for both subscriptions including snapshots    |    899,657 bytes |      4,566 bytes |
| Diagnostic enqueue time for 40 conversations                  |            94 ms |             9 ms |
| Recurring logger timers after flush                           |               80 |                0 |
| Diagnostic log size                                           |    146,080 bytes |      5,280 bytes |
| Preview notifications emitted for 100 inputs with two changes |              100 |                2 |

## What the numbers cover

- SQLite uses the real projectors on a migrated in-memory database. Each sample processes 1,024 fragments of 128 bytes and an empty completion, then checks the resulting reply. The median covers seven samples after two warmups. SQL counts come from an untimed run.
- Work log measurements cover selector work in a single panel. Results are medians across three runs. Each uses 15 appends after three warmups and five cold projections after two warmups. The cache trades a slower first projection for cheaper updates.
- Reconnect compares the full and incremental paths in one run using 100 events across three threads. The median covers 11 samples after two warmups, including serialization. The original full query measured 30.14 ms separately. The web and desktop clients request a delta in memory. A new server generation, project changes, missing history, over 512 events or more than 24 changed threads require a full snapshot. Mobile refreshes its persisted snapshot.
- The RPC test supplies one already buffered batch of 400 updates with 1 KiB of output each and a completion. The final update and completion survive. Slower producers will send more updates. Follow-up pulls may wait 40 ms to batch updates. Live tool progress is coalesced while the event store keeps the complete history. Chat text fragments remain separate. At 2,048 queued events a stalled detail subscription ends and the client requests a new snapshot.
- The logging fixture uses 20 paired native and canonical deltas per conversation and 80 completion records. Medians cover five runs. All completions were logged. Diagnostic files omit transient progress, so they have less detail for debugging. Idle timer counts do not establish a CPU or battery percentage.

## Reproduce on PowerShell

Run the fixtures separately for timing. Use the same fixtures on the baseline for comparisons. The work log fixture header explains how to select the previous selector. The delivery tests assert the optimized counts.

```powershell
node apps/server/scripts/streaming-projection-bench.ts
$env:M3_WORK_LOG_BENCH="1"
vp test apps/web/src/session-logic.perf.test.ts --reporter verbose --silent=false
vp test Delivery.bench.test.ts --reporter verbose
$env:M3_BENCH_DELIVERY="1"
vp test apps/server/src/server.test.ts -t "measures tool delivery" --reporter verbose
$env:M3_BENCH_PROVIDER="1"
vp test EventNdjsonLogger.bench.test.ts apps/desktop/src/preview/Manager.test.ts --reporter verbose
```
