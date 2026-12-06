# Claude Agent SDK: what we are not using yet

Checked against the installed SDK, version 0.3.170 (its type definitions are the
ground truth here; the package ships no changelog). Compared with how the Claude
adapter and provider in `apps/server/src/provider/` use it today.

**Plain-English summary.** Today a subagent in M3 Code is a box with a label,
a model badge and a final status. The SDK can already give us much more: the
subagent's full conversation nested under its card, a live one-line "what it is
doing now", a stop button per subagent, and a (limited) way to hand a running
subagent a note. Separately, two kinds of message the SDK sends today are shown
as "unknown message" warnings, and one of them means a reply should have been
removed from the screen and was not.

Legend: **V** = verified in the installed typings. **I** = inferred from docs or
behaviour, not provable from the typings alone. Size: S (hours), M (a day or
two of work), L (bigger).

## Worth building (ranked by value)

### 1. See each subagent's whole conversation, nested under its card — M, V

- **What the user gets:** expand a subagent and read what it thought, which
  tools it ran and what it saw, live, instead of only its final summary.
- **How:** option `forwardSubagentText: true`. By default the SDK only forwards
  a subagent's tool calls; with it on, its text and thinking arrive too, each
  tagged with `parent_tool_use_id` (the Agent tool call that spawned it). We
  already read that tag (that is how the model badge works) and currently drop
  the rest on purpose so it does not splice into the main reply. Route those
  messages into a child timeline instead of dropping them.
- **After a reload / for old threads:** `listSubagents(sessionId)` and
  `getSubagentMessages(sessionId, agentId)` read the saved subagent transcripts
  from disk, so history can be rebuilt without having been live.
- **Catch:** more traffic per turn; the agent id used on disk is not the same as
  the tool-call id, so we need the mapping (the SubagentStart/SubagentStop hooks
  carry `agent_id`, `agent_type` and `agent_transcript_path`, see item 4).

### 2. A live "doing X right now" line per subagent — S, V

- **What the user gets:** each running subagent shows a short present-tense line
  ("Reading the auth module") that refreshes about every 30 seconds.
- **How:** option `agentProgressSummaries: true`. The text arrives in the
  `summary` field of `task_progress`, which our adapter already passes through,
  so this is mostly turning it on and showing it.
- **Catch:** small extra cost (a cheap side-call every ~30s that reuses the
  subagent's prompt cache).

### 3. Stop, or push to the background, one subagent — S/M, V

- **What the user gets:** a stop button on a single runaway subagent without
  interrupting the whole turn; and a "send to background" button so the main
  conversation carries on while a slow subagent keeps working.
- **How:** `query.stopTask(taskId)` (emits a `task_notification` with status
  `stopped`, which we already handle) and `query.backgroundTasks(toolUseId)`.
  Neither is called anywhere today; the background-work bar has no controls.

### 4. Hand a note to a subagent — M, V for the mechanism, I for the UX

- **What the user gets:** "tell the reviewer agent to also check the tests".
- **Reality check:** there is **no** SDK call that types into a running
  subagent (verified: nothing in the typings targets a subagent with a user
  message). Two real levers:
  - **Hooks (V):** passing in-process `hooks` for `SubagentStart` and
    `SubagentStop`. Both can return `additionalContext`; for SubagentStop the
    typings say the subagent receives it as feedback _and keeps going_. So a
    queued note can be delivered the moment the subagent tries to finish, or at
    start. We pass no `hooks` option today.
  - **Via the main thread (I):** send the main conversation a message asking it
    to relay to agent X with its SendMessage tool. Works only for agents the
    model can address; behaviour, not a contract.
- **Catch:** neither is instant mid-thought; be honest in the UI ("delivered
  when it next pauses").

### 5. Stop showing retracted replies; explain retries — S, V

- **What the user gets:** when Claude refuses and the CLI silently retries on a
  fallback model, the refused half-reply disappears as it should, and a calm
  "retried on <model>" note appears. During API hiccups, "retrying (2 of 10)"
  instead of a stall.
- **How:** handle system subtypes `model_refusal_fallback` (carries
  `retracted_message_uuids` that must be removed from the transcript, plus
  original/fallback model) and `api_retry` (attempt, max, delay, error). Both
  currently fall into the adapter's default branch and surface as an "unknown
  Claude system message" warning; the retracted text stays on screen.

### 6. Branch a conversation from any earlier message — M, V

- **What the user gets:** "try again from here" as a new thread, keeping the
  original intact.
- **How:** `resume` + `resumeSessionAt` (we already use both) + option
  `forkSession: true`, or the standalone `forkSession(sessionId)` function. Our
  rollback today trims our own turn list and moves the resume point in place.
- **Catch:** needs product work on how forked threads appear in the sidebar.

### 7. Steer while it works — S/M, V (behaviour I)

- **What the user gets:** type a correction mid-turn and choose "now" (lands at
  the next step) versus "after this turn"; or add context without starting a
  turn.
- **How:** `priority: 'now' | 'next' | 'later'` and `shouldQuery: false` on the
  user messages we stream in. We set neither. Check first how the composer
  currently handles sending during a running turn.

### 8. Import and manage sessions started in the terminal — M, V

- **What the user gets:** pick up a Claude Code session started in a terminal
  and continue it in M3 Code, with its title and history.
- **How:** `listSessions`, `getSessionInfo`, `getSessionMessages`, plus
  `renameSession` / `tagSession` to keep titles in sync both ways. None used.

## Small wins

- **Context breakdown panel (S, V):** we already call `getContextUsage()` but
  keep only the totals. The response also lists tokens per category, per memory
  file and per MCP tool — i.e. "what is eating the context window".
- **Reliable "finished" signal (S, V):** system subtype `session_state_changed`
  (`idle` / `running` / `requires_action`) is documented as the authoritative
  turn-over signal, including after background agents. Currently unhandled.
- **Suggested next prompt (S, V):** option `promptSuggestions: true` emits one
  `prompt_suggestion` after each turn (arrives after `result`; nearly free).
- **Cost guard per thread (S, V):** `maxBudgetUsd` (stops with
  `error_max_budget_usd`); `taskBudget` (alpha) lets the model pace itself.
- **Fallback model (S, V):** `fallbackModel` for when the chosen model is
  overloaded.
- **Subagent picker / app-defined agents (M, V):** `supportedAgents()` lists
  available subagent types with their model; the `agents` option defines our
  own (each with `model`, `effort`, `tools`, `background`, `maxTurns`), and the
  `agent` option starts a thread _as_ a named agent.
- **MCP server status (S, V):** `mcpServerStatus()`, `reconnectMcpServer()`,
  `toggleMcpServer()` for a "tools connected / needs auth / failed" indicator.
- **Quiet the unknown-message warnings (S, V):** `notification`,
  `memory_recall` (which memory files were pulled in), `commands_changed`,
  `local_command_output`, `plugin_install`, `elicitation_complete` all fall to
  the default warning today; each needs either a small UI or an explicit ignore.
- **Why a turn ended (S, V):** `terminal_reason` and `permission_denials` on the
  result message are not read; they explain "stopped at max turns", "hook
  stopped it", etc.

## Not worth it / already covered

- **File rewind** (`enableFileCheckpointing` + `rewindFiles`): we have our own
  checkpointing; two undo systems would disagree. Revisit only if ours is
  dropped.
- **Plan usage / rate limits** (`usage_EXPERIMENTAL...`): already used.
- **Task events, hook events, files persisted, prompt-cache TTL, subagent model
  label:** already handled.
- **`sessionStore` / custom storage, `spawnClaudeCodeProcess`, `sandbox`,
  `outputFormat` (structured JSON output), `readFile`, `seedReadState`:** aimed
  at hosted or headless products; no clear win for a local desktop GUI.
- **`setMaxThinkingTokens`:** deprecated in favour of `thinking`/`effort`,
  which we already set.
