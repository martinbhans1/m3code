# Conversation tools

## Change providers

After a turn finishes, open the model picker and select the next provider and model. Check the name above the composer before sending. M3 passes recent conversation text and excerpts from older messages to the new provider. A long conversation may be shortened. Reattach files the new model needs and repeat any critical constraints. A provider that requires a new conversation for model changes still has that restriction.

## Ask a council

In a regular project conversation, type `/council` followed by your question. For example, try `/council Ask Claude and Gemini to assess the rollout risks in this plan.`

The current agent prepares a brief and asks independent models in supervised side chats. By default M3 prefers different providers and uses two or three models. You can name two to four distinct models. The parent collects the answers, compares the evidence and recommends a course of action. Open **Side chats** to inspect the answers and respond to requests for approval.

For one assignment, ask the agent to delegate it to a particular model. For example, try "Delegate a review of this diff to Codex and report what it finds." Delegates share the workspace. Coordinate edits when more than one agent is working.

These features use M3's agent tools and consume provider quota. They require a tool-capable parent and configured models. The orchestrator's custom model list also limits delegation. Side chats cannot start additional delegates.

## Save an unfinished prompt

With the composer focused, press **Ctrl+S** or **Cmd+S** to stash a draft and its files on this device. Use the shortcut in an empty composer in the same conversation to restore the draft. If you saved several, choose one from the list.

## Open a desktop window

In a saved conversation, use **Open conversation in a separate window** in the header. Repeating this action focuses the existing window. Each window has its own draft and outgoing queue. Keep it open while messages are queued or reopen that conversation's separate window to resume delivery.

## Send offline from your phone

Open a cached conversation or start a chat in a cached project. Attach files or photos and press send. Queued messages and attachments stay in the app's local storage until delivery or discard. Open the app with the same account and machine connected to resume delivery after a restart.

See also [Scheduled tasks](./scheduled-tasks.md).
