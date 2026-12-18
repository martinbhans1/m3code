# Performance pass two

Local Windows results against `2511e36693`. The tests use generated data and isolated repositories. They do not contact model providers.

| Workload                                                                      |               Before |                                     After |
| ----------------------------------------------------------------------------- | -------------------: | ----------------------------------------: |
| Chat route to sidebar in Chromium                                             |               353 ms |                                    313 ms |
| JavaScript requested on that route, uncompressed                              |          6,015,137 B |                               5,703,867 B |
| Message text retained after 50 released chats and eight simulated hours       | 6,553,600 characters |                                         0 |
| 24 synchronous Markdown chunks after 60 paragraphs, through last DOM mutation |             364.0 ms |                                   53.4 ms |
| DOM nodes removed by that burst                                               |                1,440 |                                         0 |
| Terminal writes for 1,000 adjacent output events                              |                1,000 |                                         1 |
| Identical terminal resize requests                                            |                    3 |                                         1 |
| Repository detection commands                                                 |                    3 |                                         1 |
| Clean status commands                                                         |                    5 |                                         3 |
| Staged-only or unstaged-only status commands                                  |                    5 |                                         4 |
| Mixed status commands                                                         |                    5 |                                         5 |
| Warm remote status commands                                                   |                    8 |                                         6 |
| Windows CPU lookup for 12 process IDs                                         |             8,834 ms |                                    750 ms |
| Recent timeline for 60 turns with 20 commands each                            |             19.74 ms | 12.10 ms existing rows / 3.33 ms new rows |
| Initial timeline JSON                                                         |            201,420 B |                                  49,332 B |
| SQLite page growth for the same new conversation                              |         24,948,736 B |                              15,618,048 B |

## Reading the results

The startup fixture alternates production builds in headless Chromium, with one warmup and seven measured runs. It mocks the environment descriptor and session, closes the WebSocket and waits for the sidebar. Electron, authentication and loading a real workspace add time. Splitting every route took 306 ms but made 38 script requests. Deferring settings took 313 ms with 16 requests. We kept chat eager to reduce round trips. The original used six requests.

The memory test counts reachable message text in the store, not physical RAM. It verifies the 32-entry warm cache and expiration after 15 idle minutes, using a simulated eight-hour clock. Active conversations and pending approvals remain protected. The delivery test interleaves 10 synthetic responses and five tool streams while 20 other subscriptions stay idle. It checks routing and ordering without spawning paid agents.

The streaming test uses Chromium, mocked document visibility and a terminal spy. Hidden windows catch up when visible. Git counts use real repositories and command traces. Durations varied under load. Windows CPU times are the median of three PowerShell runs over 12 process IDs, comparing individual performance-counter lookups to one bulk query. They exclude the initial process listing.

The SQLite fixture uses seven warmed reads. Existing activity rows are simulated by restoring full payloads. Full output remains available in the event log. The first read includes fewer activity rows, with older steps available on demand. Adding 10,000 messages gave a 4,348,225-byte snapshot and medians of 58.53 ms for simulated existing rows and 49.82 ms for new rows. Text is still fully loaded.

Mobile uses incremental sidebar recovery only with a matching in-memory snapshot. In the shared 1,000-thread fixture a three-thread change takes 2,283 bytes instead of 697,163. Mobile elapsed-time labels share one timer and suspend in the background. The test simulates an hour with 20 listeners and observes zero background callbacks. This measures wakeups and payloads. Physical battery life remains unmeasured.

## Reproduce

Use the same machine without competing builds. Run from the repository root with Vite+ on PATH. For startup pass two production web output directories to the script. The checked-in tests assert correctness and operation counts without timing thresholds.

```powershell
node apps/web/measure-startup.mjs <before> <after>
node apps/server/scripts/long-thread-open-bench.ts
node apps/server/scripts/long-thread-open-bench.ts --legacy
node apps/server/scripts/long-thread-open-bench.ts --messages
node apps/server/scripts/long-thread-open-bench.ts --messages --legacy
vp test liveDelivery.test.ts service.threadSubscriptions.test.ts use-foreground-clock.test.ts socketTraffic.test.ts Delivery.bench.test.ts --reporter verbose
$env:M3_BENCH_GIT="1"
vp test GitStatus.bench.test.ts --reporter verbose
Set-Location apps/web
vp test run src/components/ChatMarkdown.browser.tsx src/components/ThreadTerminalDrawer.browser.tsx --project browser --reporter verbose --silent=false -t profiles
```

Open **Settings / Diagnostics** to see live window traffic, frame rate, process data and local database size. **Run benchmark** compares a fixed 5,000-event work log across builds. History stores up to 20 results locally. It excludes messages and command lines.
