import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { ServerConfig } from "../config.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import { ConversationSearch, ConversationSearchLive } from "./ConversationSearch.ts";

const layer = it.layer(
  Layer.mergeAll(
    NodeSqliteClient.layerMemory(),
    ServerConfig.layerTest(process.cwd(), { prefix: "conversation-search-test-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
);
layer("conversation date filtering", (it) => {
  it.effect(
    "filters metadata, keyword, relaxed and exact matches before applying the limit, including the cutoff",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations();
        yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, default_model_selection_json,
          scripts_json, created_at, updated_at, deleted_at
        ) VALUES (
          'project-1', 'Deal Journey', '/tmp/deal-journey', NULL,
          '[]', '2026-08-05T00:00:00.000Z', '2026-08-05T00:00:00.000Z', NULL
        )
      `;
        yield* sql`
        INSERT INTO projection_threads (
          thread_id, project_id, title, model_selection_json, runtime_mode,
          interaction_mode, branch, worktree_path, latest_turn_id, created_at,
          updated_at, archived_at, latest_user_message_at, pending_approval_count,
          pending_user_input_count, has_actionable_proposed_plan,
          pending_followup_count, deleted_at
        ) VALUES (
          'thread-1', 'project-1', 'Unexpected title',
          '{"provider":"codex","model":"gpt-5.4"}', 'full-access', 'default',
          NULL, NULL, NULL, '2026-08-05T00:00:00.000Z',
          '2026-08-05T00:00:00.000Z', NULL, NULL, 0, 0, 0, 0, NULL
        )
      `;
        yield* sql`
        INSERT INTO projection_thread_messages (
          message_id, thread_id, turn_id, role, text, attachments_json,
          is_streaming, created_at, updated_at
        ) VALUES
          (
            'message-1', 'thread-1', NULL, 'user', 'Fix the Visma NXT sprint tasks',
            NULL, 0, '2026-08-05T00:01:00.000Z', '2026-08-05T00:01:00.000Z'
          ),
          (
            'message-2', 'thread-1', NULL, 'assistant', 'Streaming placeholder',
            NULL, 1, '2026-08-05T00:02:00.000Z', '2026-08-05T00:02:00.000Z'
          )
      `;

        yield* sql`UPDATE projection_threads SET title = 'Visma sprint tasks'`;
        yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode,
        interaction_mode, created_at, updated_at
      ) VALUES (
        'recent', 'project-1', 'Visma sprint tasks',
        '{"provider":"codex","model":"gpt-5.4"}', 'full-access', 'default',
        '2026-09-08T00:00:00.000Z', '2026-09-08T00:00:00.000Z'
      )
    `;
        yield* sql`
      INSERT INTO projection_thread_messages (
        message_id, thread_id, role, text, is_streaming, created_at, updated_at
      ) VALUES ('recent-message', 'recent', 'user', 'Fix the Visma NXT sprint tasks', 0,
        '2026-09-08T00:00:00.000Z', '2026-09-08T00:00:00.000Z')
    `;
        yield* Effect.gen(function* () {
          const search = yield* ConversationSearch;
          for (const input of [
            { query: "Visma" },
            { query: "NXT" },
            { query: "NXT absentword" },
            { query: "Visma NXT", exact: true },
          ]) {
            const all = yield* search.search({ ...input, includeSemantic: false });
            assert.deepStrictEqual(
              new Set(all.results.map((row) => row.threadId)),
              new Set(["recent", "thread-1"]),
            );
            const recent = yield* search.search({
              ...input,
              includeSemantic: false,
              updatedSince: "2026-09-08T00:00:00.000Z",
              limit: 1,
            });
            assert.deepStrictEqual(
              recent.results.map((row) => row.threadId),
              ["recent"],
            );
            const none = yield* search.search({
              ...input,
              includeSemantic: false,
              updatedSince: "2026-09-08T00:00:00.001Z",
            });
            assert.deepStrictEqual(none.results, []);
          }

          // Titles only: the title words find it, message-only words do not.
          const byTitle = yield* search.search({ query: "sprint visma", titlesOnly: true });
          assert.deepStrictEqual(
            new Set(byTitle.results.map((row) => row.threadId)),
            new Set(["recent", "thread-1"]),
          );
          const byMessage = yield* search.search({ query: "NXT", titlesOnly: true });
          assert.deepStrictEqual(byMessage.results, []);

          // Keyword hits still carry a snippet around the word, now built outside SQL.
          const content = yield* search.search({ query: "NXT", includeSemantic: false });
          assert.ok(content.results.every((row) => row.snippet?.includes("NXT")));
        }).pipe(Effect.provide(ConversationSearchLive));
      }),
  );

  it.effect("never returns a side chat as a result of its own", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, default_model_selection_json,
          scripts_json, created_at, updated_at, deleted_at
        ) VALUES (
          'project-side', 'Side project', '/tmp/side-project', NULL,
          '[]', '2026-08-05T00:00:00.000Z', '2026-08-05T00:00:00.000Z', NULL
        )
      `;
      yield* sql`
        INSERT INTO projection_threads (
          thread_id, project_id, title, model_selection_json, runtime_mode,
          interaction_mode, created_at, updated_at, is_side_chat
        ) VALUES
          ('quokka-main', 'project-side', 'Quokka migration',
            '{"provider":"codex","model":"gpt-5.4"}', 'full-access', 'default',
            '2026-08-05T00:00:00.000Z', '2026-08-05T00:00:00.000Z', 0),
          ('quokka-side', 'project-side', 'Quokka question',
            '{"provider":"codex","model":"gpt-5.4"}', 'full-access', 'default',
            '2026-08-05T00:00:00.000Z', '2026-08-05T00:00:00.000Z', 1)
      `;
      yield* sql`
        INSERT INTO projection_thread_messages (
          message_id, thread_id, role, text, is_streaming, created_at, updated_at
        ) VALUES
          ('quokka-main-message', 'quokka-main', 'user', 'Move the quokka tables', 0,
            '2026-08-05T00:00:00.000Z', '2026-08-05T00:00:00.000Z'),
          ('quokka-side-message', 'quokka-side', 'user', 'Which quokka tables move?', 0,
            '2026-08-05T00:00:00.000Z', '2026-08-05T00:00:00.000Z')
      `;
      yield* Effect.gen(function* () {
        const search = yield* ConversationSearch;
        for (const input of [
          { query: "quokka" },
          { query: "quokka tables", exact: true },
          { query: "quokka", titlesOnly: true },
          { query: "quokka", includeArchived: true },
        ]) {
          const found = yield* search.search({ ...input, includeSemantic: false });
          assert.deepStrictEqual(
            found.results.map((row) => row.threadId),
            ["quokka-main"],
          );
        }
      }).pipe(Effect.provide(ConversationSearchLive));
    }),
  );
});
