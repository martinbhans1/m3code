import { ApprovalRequestId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/unstable/ai";

import { OrchestrationEngineService } from "../../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { SecretRequests } from "../../../secrets/SecretRequests.ts";
import { ServerRuntimeStartup } from "../../../serverRuntimeStartup.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// The follow-up toolkit is every conversation's own to-do deck: the agent
// records what should happen next and what it noticed but is not doing
// (`suggest_followup`), reads back what is still open (`list_followups`), and
// closes out what no longer applies (`resolve_followup`).
//
// `suggest_followup` is deliberately forward-leaning. It used to ask only for
// work that was *out of scope*, which meant a thread that finished what it was
// asked ended with an empty deck — and every reader downstream, the sidebar and
// the orchestrator alike, correctly concluded there was nothing left to do. The
// judgement of whether a piece of work is exhausted can only be made here, in
// the thread, while the context is still loaded; the orchestrator reads
// truncated tails and cannot reconstruct it. So this tool is where that
// judgement gets written down, and the four continuation moves in its
// description are the shape it gets written in.
//
// All three are scoped to the conversation the credential
// belongs to — there is no thread id to pass and no way to reach another
// thread's chips from here. Cross-thread follow-up management is the
// orchestrator toolkit's job, on a separate mount.
const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ProjectionSnapshotQuery,
  OrchestrationEngineService,
  ServerRuntimeStartup,
  Crypto.Crypto,
];

export class FollowupToolError extends Schema.TaggedErrorClass<FollowupToolError>()(
  "FollowupToolError",
  {
    message: Schema.String,
  },
) {}

export const FollowupStatus = Schema.Literals(["pending", "spunOff", "done", "dismissed"]);

/**
 * The conversation a follow-up was spun off into, with enough state to say
 * whether anything actually came of it. Present only on `spunOff` follow-ups,
 * and null when that conversation has since been deleted or archived away.
 */
export const FollowupImplementationThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  /**
   * Coarse state of that conversation: "running", "waiting_for_approval",
   * "waiting_for_input", "failed", "interrupted", "completed" (its last turn
   * finished) or "idle" (it never ran).
   *
   * "completed" means its last turn ended, not that the follow-up's work is
   * right — check before telling the user it is done.
   */
  state: Schema.String,
  updatedAt: IsoDateTime,
});

export const FollowupRecord = Schema.Struct({
  /** Pass this back verbatim as `followupId` to close the follow-up. */
  followupId: Schema.String,
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  rationale: Schema.NullOr(Schema.String),
  /**
   * "pending" is still on the user's deck as a chip. "spunOff" was handed to
   * another conversation, "done" was acted on here, "dismissed" was waved away
   * — none of those three show as chips any more.
   */
  status: FollowupStatus,
  /** The turn that suggested it, so you can find what was being worked on. */
  turnId: Schema.NullOr(Schema.String),
  /** Set on `spunOff` follow-ups; null otherwise, or if that thread is gone. */
  implementationThread: Schema.NullOr(FollowupImplementationThread),
  createdAt: IsoDateTime,
  /** When its status last moved. Equal to `createdAt` while still pending. */
  updatedAt: IsoDateTime,
});

// The field names are spelled out in each annotation because they end up in the
// published JSON schema, and a bare `title`/`detail`/`rationale` triple invites
// the model to reach for `description` or `body` instead. Misnamed bodies are
// recovered on the way in (see the follow-up alias handling in ClaudeAdapter),
// but arriving under the declared name is better than being rescued.
export const SuggestFollowupInput = Schema.Struct({
  title: Schema.String.annotate({
    description:
      "Short imperative headline for the card, e.g. 'Retire the orphaned /tasks route'. Required.",
  }),
  detail: Schema.optional(
    Schema.String.annotate({
      description:
        "The body of the card, in markdown. This field is named `detail` — there is no `description`, `body`, `summary` or `prompt` parameter, and text sent under those names is not what the card shows. Lead with one or two plain-language sentences on what is wrong and why it matters, then the specifics.",
    }),
  ),
  rationale: Schema.optional(
    Schema.String.annotate({
      description:
        "Optional one-liner on why it is worth doing, shown as 'Why:' when the card is expanded. Do not repeat `detail`.",
    }),
  ),
});

export const SuggestFollowupTool = Tool.make("suggest_followup", {
  description:
    'Record what should happen next in this conversation: the rung above the work you just did, and anything you noticed but are not doing. It appears to the user as a card above the composer that they can act on later, either here or in a brand-new conversation.\n\nA turn that shipped something substantial almost always leaves a next rung. Satisfying the request is not the same as exhausting the work, and now is the only cheap moment to say so — you are holding context nobody reading a summary later can reconstruct. Four moves worth reaching for:\n\n- **Extend** — the same technique has other targets. You made one page fast; the next page is still slow.\n- **Deepen** — is this at the floor? Name what the next increment would cost and what it would buy.\n- **Verify** — you just claimed something works. Say what would actually prove it, and what you did not check.\n- **Generalise** — turn the one fix into the thing that kills the class: a lint rule, a helper, a codemod, a test.\n\nRecord the ordinary out-of-scope observations too: a bug you spotted but did not fix, a refactor you had to skip, a missing test. Prefer this over silently dropping one or tacking \'you may also want to…\' onto your reply.\n\nDo NOT use it for work you are about to do this turn (use your todo list) or for questions to the user (use AskUserQuestion). Call list_followups first if there is any chance this is already on the deck; a near-duplicate chip is worse than a missing one, and one already recorded may only need closing with resolve_followup.\n\nA specific rung beats a vague one — "audit the other five list endpoints for the same N+1" is worth recording, "consider further improvements" is not. Skip it only when you genuinely cannot name one.\n\nWrite it for a human skimming one card, not for yourself:\n- `title`: short and imperative, e.g. "Retire the orphaned /tasks route".\n- `detail`: markdown, and it renders as markdown — lists, `inline code` and file links work. Lead with one or two plain-language sentences saying what is wrong and why it matters to the user. Only then give specifics, and only the file paths that are actually needed to start; do not dump every path you touched. If you are laying out alternatives, use a markdown bullet or numbered list — one option per line — never a run-on "(a) … (b) … (c) …" sentence. Aim for well under 100 words; the card is collapsed to two lines until the user expands it, so the first sentence carries the weight.\n- `rationale`: optional one-liner on why it is worth doing, shown as "Why:" when expanded. Do not repeat the detail.',
  parameters: SuggestFollowupInput,
  success: Schema.Struct({ acknowledged: Schema.Boolean }),
  failure: Schema.Never,
  dependencies: [],
})
  .annotate(Tool.Title, "Suggest a follow-up")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false);

export const ListFollowupsInput = Schema.Struct({
  status: Schema.optional(
    Schema.Array(FollowupStatus).annotate({
      description:
        'Which statuses to return. Defaults to `["pending"]` — the chips still on the user\'s deck. Pass the others when you need the history: what was already spun off into another conversation, done, or dismissed.',
    }),
  ),
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).annotate({
      description: "Maximum follow-ups to return, oldest first. Defaults to 50.",
    }),
  ),
});

export const ListFollowupsTool = Tool.make("list_followups", {
  description:
    "List this conversation's follow-up to-dos with their current state, so you can see what is still on the user's deck instead of guessing. Use it when the user asks what is outstanding here, before suggesting a follow-up that may already exist, and when they ask you to go through the chips and work out which still apply.\n\nDefaults to the pending ones — the chips they can still see. `counts` covers every status regardless of what you asked for, so you can say \"3 pending, 2 already spun off\" without a second call.\n\nA follow-up is a note somebody wrote earlier, not a fact about the code. Before telling the user one is stale, check the current state of the thing it describes; before closing one as done, check the work is actually there. A `spunOff` follow-up carries the conversation that picked it up and that conversation's state, which tells you whether the work started — not whether it succeeded.",
  parameters: ListFollowupsInput,
  success: Schema.Struct({
    followups: Schema.Array(FollowupRecord),
    /** Totals for the whole conversation, whatever `status` filtered to. */
    counts: Schema.Struct({
      pending: Schema.Int,
      spunOff: Schema.Int,
      done: Schema.Int,
      dismissed: Schema.Int,
    }),
    /** True when `limit` cut the list short. */
    truncated: Schema.Boolean,
  }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Title, "List this conversation's follow-ups")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const ResolveFollowupInput = Schema.Struct({
  followupId: Schema.String.annotate({
    description: "The `followupId` exactly as returned by list_followups.",
  }),
  status: Schema.Literals(["done", "dismissed"]).annotate({
    description:
      "'done' when the work actually happened and you have checked it is there. 'dismissed' when it no longer applies — already fixed elsewhere, superseded, or the user decided against it. Do not use 'done' for work that was merely started.",
  }),
});

export const ResolveFollowupTool = Tool.make("resolve_followup", {
  description:
    "Close out one of this conversation's follow-up to-dos, which removes its chip from the user's deck. Use it when you have just finished the work a chip describes, or when you have checked and it no longer applies.\n\nThe chip is the user's, so closing one is their call: say which follow-up you would close and why, and wait for them to agree in that turn. \"Clear the ones that are done\" is such an agreement; a general instruction from earlier in the conversation is not. A follow-up closed by mistake is gone from the deck and they have no way to bring it back, whereas a stale pending one is merely noise — when unsure, leave it and say so.\n\nDo not close a follow-up because you intend to do it. Do the work, verify it, then close it.",
  parameters: ResolveFollowupInput,
  success: Schema.Struct({
    followupId: Schema.String,
    title: Schema.String,
    status: Schema.Literals(["done", "dismissed"]),
    /** Pending follow-ups still on the deck after this one closed. */
    remainingPending: Schema.Int,
  }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Title, "Close a follow-up")
  .annotate(Tool.Readonly, false)
  // Destructive so a conversation running in approval-required mode surfaces a
  // real approve/deny dialog before a chip disappears from the user's deck.
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const RenameConversationInput = Schema.Struct({
  title: Schema.String.annotate({
    description:
      "The new name, exactly as the user should see it in the sidebar, e.g. 'Telavox dial bug'. Short and plain; no quotes or trailing punctuation.",
  }),
});

// Rides on this mount because it is the one every conversation already has,
// and it shares the same scoping: the credential names the thread, so an agent
// can only ever rename the conversation it is running in.
export const RenameConversationTool = Tool.make("rename_conversation", {
  description:
    "Rename this conversation — the title the user sees in the sidebar and the header. Use it when the user asks you to rename, retitle or call this conversation something, or agrees when you offer because the work has drifted far from what the current name says.\n\nDo not rename on your own initiative: the name is how the user finds this conversation again, and one that changes under them is lost. Only this conversation can be renamed from here.",
  parameters: RenameConversationInput,
  success: Schema.Struct({
    previousTitle: Schema.String,
    title: Schema.String,
  }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Title, "Rename this conversation")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const SetAttentionInput = Schema.Struct({
  state: Schema.Literals(["needs_you", "done", "clear"]).annotate({
    description:
      "'needs_you' when this conversation cannot finish until the user does something only they can: run a migration, make a product decision, approve something outside this chat, test on a real device, supply a credential. 'done' when what they asked for is finished and you have nothing more to add. 'clear' to withdraw a verdict you set earlier this turn that no longer holds.",
  }),
  reason: Schema.optional(
    Schema.String.annotate({
      description:
        "One short line the user reads in the sidebar without opening the conversation. For 'needs_you', the action itself, imperative and specific: 'Run the 045 migration on staging', 'Pick monthly or annual billing'. For 'done', what was finished. Required for 'needs_you'.",
    }),
  ),
});

export const SetAttentionTool = Tool.make("set_attention", {
  description:
    "Tell the user, through the sidebar, where this conversation stands now that your turn is ending. The user runs many conversations at once and cannot read them all; this flag is how they find the ones that are stuck waiting on them.\n\nCall it once, as the last thing you do in a turn that settles something:\n- 'needs_you' — you are blocked, or the work cannot be finished, until the user acts. The conversation is flagged in the sidebar until they reply or dismiss it, so use it only for a real blocker. A question you asked in passing is not one; an open follow-up card is not one.\n- 'done' — the request is complete and verified as far as you can verify it, and nothing more is expected from you.\n\nSkip it when neither is true — mid-discussion, exploring options, or when only the user knows whether they want to keep going. Absence is an honest answer; a wrong 'needs_you' teaches the user to ignore the flag.\n\nFor a question with fixed choices that you need answered right now, use AskUserQuestion instead; this is for what remains after your turn is over. The user replying clears the flag automatically.",
  parameters: SetAttentionInput,
  success: Schema.Struct({
    state: Schema.Literals(["needs_you", "done", "clear"]),
  }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Title, "Flag where this conversation stands")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const SetGoalInput = Schema.Struct({
  goal: Schema.String.annotate({
    description:
      "What finished looks like for this conversation, in one or two plain sentences, as the user would put it: 'Ticket list loads under a second on staging and the slow query is gone.' If the user stated a goal, use their words as closely as you can. If they did not, write your best reading of what they are after.",
  }),
});

// The goal is the user's, not the agent's. The agent gets exactly one write —
// the first one, on a conversation that has none — so the user sees from the
// start how their opening message was understood. Every change after that is
// the user's own edit; an agent that thinks the goal has drifted says so in
// its reply instead.
export const SetGoalTool = Tool.make("set_goal", {
  description:
    "Record the goal of this conversation: what finished looks like. The user sees it above the conversation and it is sent back to you with every message, so it is how both of you know where the finish line is.\n\nCall it once, early in your first turn, when this conversation has no goal yet. Take the goal from what the user said; do not wait for a sentence that starts 'the goal is'. If they did not state one, write your best understanding, so they can see at a glance whether you understood them.\n\nYou cannot change a goal once it is set; only the user can. If the work has clearly outgrown it, say so in one line in your reply and suggest the new wording.",
  parameters: SetGoalInput,
  success: Schema.Struct({ goal: Schema.String }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Title, "Set this conversation's goal")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const ThreadTagEntry = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  aliases: Schema.optional(
    Schema.Array(Schema.String).annotate({
      description: "Other names for the same area. Any of them resolves to `name`.",
    }),
  ),
});

export const ListTagsTool = Tool.make("list_tags", {
  description:
    "Read this project's approved tags — every tag a conversation here may carry, what belongs under each, and the other names it answers to — plus proposals still waiting for the user, and the tags this conversation already has. Always read it before set_tags.",
  // No `parameters` on purpose. `Schema.Struct({})` renders as
  // `{anyOf: [{type: "object"}, {type: "array"}]}`, which MCP clients reject
  // because a tool's input schema must be `type: "object"` — and the Claude
  // client then drops the WHOLE server's tool list, not just this tool.
  // Omitting it renders `{type: "object", additionalProperties: false}`.
  success: Schema.Struct({
    vocabulary: Schema.Array(ThreadTagEntry),
    /** Suggested by agents, not usable until the user approves them. */
    proposals: Schema.Array(ThreadTagEntry),
    threadTags: Schema.Array(Schema.String),
  }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read the project's tags")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const SetTagsInput = Schema.Struct({
  tags: Schema.Array(Schema.String).annotate({
    description:
      "The full set of approved tags this conversation should carry, replacing what it has. Up to four names from list_tags. May be empty only when you are proposing a tag because nothing fits.",
  }),
  proposeTags: Schema.optional(
    Schema.Array(ThreadTagEntry).annotate({
      description:
        "Tags to suggest to the user, only when no approved tag covers the area even loosely. name: short, lower-case, the product area as the user would call it. description: one line on what belongs under it. The user decides; if they approve, this conversation gets the tag automatically.",
    }),
  ),
});

// Tags only work if one area of the product has exactly one name, so the list
// is the user's. An agent picks from it; what it cannot place it proposes, and
// the conversation waits untagged rather than under an invented name.
export const SetTagsTool = Tool.make("set_tags", {
  description:
    "Tag this conversation with the areas of the product it works on, so the user can filter their conversations by area later and find this one again.\n\nRules:\n- Call list_tags first. Only approved tags can be used; their aliases work too.\n- Tag by the area of the product or codebase touched — a page, a feature, a subsystem — not by the kind of work ('bugfix', 'refactor') or by status.\n- At most four tags. Work that spans the whole app gets the broad tag for it rather than a tag per page.\n- You cannot create tags. If nothing fits even loosely, propose one in proposeTags and leave the conversation untagged; do not force a wrong tag.\n\nCall it once the subject of the conversation is clear, usually in your first turn, and again only when the work moves into an area the tags do not cover.",
  parameters: SetTagsInput,
  success: Schema.Struct({
    tags: Schema.Array(Schema.String),
    proposed: Schema.Array(Schema.String),
  }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Title, "Tag this conversation")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const RequestSecretInput = Schema.Struct({
  label: Schema.String.annotate({
    description: "Card title naming the secret, such as 'GitHub personal access token'.",
  }),
  reason: Schema.String.annotate({
    description: "One line on what you will use it for, shown under the title.",
  }),
  placeholder: Schema.optional(
    Schema.String.annotate({ description: "Hint inside the field, such as 'ghp_...'." }),
  ),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 60 * 60 * 1_000 })).annotate({
      description: "How long to wait for the user. Default 10 minutes.",
    }),
  ),
});

export const RequestSecretResult = Schema.Struct({
  status: Schema.Literals(["saved", "declined", "cancelled", "timed_out"]).annotate({
    description:
      "saved: the value is in `file`. declined: the user chose not to; do not ask again. cancelled: the turn ended or moved on. timed_out: no answer in time.",
  }),
  file: Schema.optional(
    Schema.String.annotate({
      description:
        "Owner-only file holding the value. Read it only inside the command that needs it.",
    }),
  ),
  note: Schema.String.annotate({ description: "What to do next." }),
});

// The value never comes back through this tool: the user types it into a
// private card, the server writes it to an owner-only file, and the agent gets
// the path. Nothing the agent can print to the transcript holds the secret
// unless it cats the file on its own, which the description forbids.
export const RequestSecretTool = Tool.make("request_secret", {
  description:
    'Ask the user for a password, API key, token or other secret through a private card, and wait for the answer. Never ask for a secret in chat, and when the user asks how to give you one, call this instead of explaining. You never see the value: on `saved` you get a private `file` to read only inside the command that uses it, e.g. `TOKEN="$(cat <file>)" gh auth login --with-token <<< "$TOKEN"` or `curl -H "Authorization: Bearer $(cat <file>)" ...`. Never print, echo, cat on its own, copy or commit the file or its contents, and never put the value in a message, a file in the repo, or a task for another agent.',
  parameters: RequestSecretInput,
  success: RequestSecretResult,
  failure: FollowupToolError,
  dependencies: [McpInvocationContext.McpInvocationContext, SecretRequests],
})
  .annotate(Tool.Title, "Ask the user for a secret")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const ListQuestions = Tool.make("list_pending_questions", {
  description:
    "List unanswered asynchronous questions in this conversation before asking again. Reuse a pending decision. If a new instruction or discovery makes it obsolete, withdraw it before asking a replacement.",
  success: Schema.Struct({
    requests: Schema.Array(
      Schema.Struct({ requestId: Schema.String, questions: Schema.Array(Schema.String) }),
    ),
  }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const WithdrawQuestion = Tool.make("withdraw_question", {
  description:
    "Withdraw one obsolete asynchronous request in this conversation by ID from list_pending_questions. This never supplies an answer or grants permission. Do not withdraw a still-needed decision.",
  parameters: Schema.Struct({ requestId: ApprovalRequestId }),
  success: Schema.Struct({ withdrawn: Schema.Boolean }),
  failure: FollowupToolError,
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false);
export const FollowupToolkit = Toolkit.make(
  ListQuestions,
  WithdrawQuestion,
  SuggestFollowupTool,
  ListFollowupsTool,
  ResolveFollowupTool,
  RenameConversationTool,
  SetAttentionTool,
  SetGoalTool,
  ListTagsTool,
  SetTagsTool,
  RequestSecretTool,
);
