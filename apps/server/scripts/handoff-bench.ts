import { renderSeedHistoryForThread } from "../src/provider/sessionSeedHistory.ts";
import { strict as assert } from "node:assert";
const history = Array.from({ length: 10000 }, (_, i) => ({
  role: i % 2 ? "assistant" : "user",
  createdAt: "2026-01-01T00:00:00Z",
  replyToMessageId: null,
  streaming: false,
  text: "message-" + i + " " + " detail ".repeat(30),
}));
const times: number[] = [];
for (let i = 0; i < 36; i++) {
  const start = performance.now();
  const result = renderSeedHistoryForThread(history);
  const elapsed = performance.now() - start;
  assert(result);
  assert(result.text.includes("message-9999 "));
  assert.equal(result.stats.droppedCount, 9920);
  if (i >= 5) times.push(elapsed);
}
process.stdout.write("Median handoff ms " + times.toSorted((a, b) => a - b)[15] + "\n");
