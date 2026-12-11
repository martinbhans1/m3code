import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import {
  createOptimisticCreationStore,
  optimisticShell,
  optimisticThread,
  runPostCreationAction,
  reconcileCreatedThread,
  type CreateTurnCommand,
} from "./optimisticThreadCreation";

const environmentId = EnvironmentId.make("desktop");
const createdAt = "2026-10-04T12:00:00.000Z";
function command(): CreateTurnCommand {
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
  return {
    type: "thread.turn.start",
    commandId: CommandId.make("create-test"),
    threadId: ThreadId.make("thread-test"),
    message: {
      messageId: MessageId.make("message-test"),
      role: "user",
      text: "Build the feature",
      attachments: [],
    },
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    createdAt,
    bootstrap: {
      createThread: {
        projectId: ProjectId.make("project-test"),
        title: "Build the feature",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "main",
        worktreePath: null,
        createdAt,
      },
    },
  };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("publishes the conversation and first message before any remote work starts", async () => {
  const store = createOptimisticCreationStore();
  const send = vi.fn(() => new Promise(() => {}));
  const changed = vi.fn();
  store.subscribe(changed);
  expect(store.begin(environmentId, command(), send)).toEqual({
    environmentId,
    threadId: "thread-test",
  });
  expect(send).not.toHaveBeenCalled();
  const entry = store.getSnapshot()[0]!;
  expect(entry.status).toBe("sending");
  expect(entry.thread!.messages[0]?.text).toBe("Build the feature");
  expect(optimisticShell(environmentId, entry.thread!).projectId).toBe("project-test");
  expect(changed).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
});

it("preserves a failed message and retries with the same command identity without duplicate sends", async () => {
  const store = createOptimisticCreationStore();
  const original = command();
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce({ sequence: 1 });
  store.begin(environmentId, original, send);
  await vi.advanceTimersByTimeAsync(0);
  expect(store.getSnapshot()[0]).toMatchObject({
    status: "failed",
    error: "Connection lost",
    command: original,
  });
  const key = store.getSnapshot()[0]!.key;
  store.retry(key);
  store.retry(key);
  expect(store.getSnapshot()[0]?.thread?.messages[0]?.id).toBe(original.message.messageId);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(2);
  expect(store.getSnapshot()[0]).toMatchObject({
    status: "accepted",
    command: original,
    error: null,
  });
  store.complete(key);
  expect(store.getSnapshot()).toEqual([]);
});

it("ignores duplicate starts and cancels a send when its local creation is removed", async () => {
  const store = createOptimisticCreationStore();
  const send = vi.fn().mockResolvedValue({ sequence: 1 });
  store.begin(environmentId, command(), send);
  store.begin(environmentId, command(), send);
  expect(store.getSnapshot()).toHaveLength(1);
  store.complete(store.getSnapshot()[0]!.key);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).not.toHaveBeenCalled();
});

it("bridges an early empty detail snapshot without hiding the first message or duplicating the server copy", () => {
  const local = optimisticThread(command());
  const remote = { ...local, title: "Server title", messages: [] };
  expect(reconcileCreatedThread(local, remote)).toMatchObject({
    title: "Server title",
    messages: local.messages,
  });
  expect(reconcileCreatedThread(local, local)).toBe(local);
});
it("releases accepted creation payloads and removes pending work for a forgotten environment", async () => {
  const store = createOptimisticCreationStore();
  store.begin(environmentId, command(), async () => ({}));
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(store.getSnapshot()).toEqual([]);
  const send = vi.fn();
  store.begin(environmentId, command(), send);
  store.removeEnvironment(environmentId);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).not.toHaveBeenCalled();
  expect(store.getSnapshot()).toEqual([]);
});

it("runs link bookkeeping independently and retries it without starting another conversation", async () => {
  let reject!: (error: Error) => void;
  const action = vi.fn(
    () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
  );
  const failure = vi.fn();
  expect(runPostCreationAction(action, failure)).toBeUndefined();
  await Promise.resolve();
  expect(action).toHaveBeenCalledTimes(1);
  expect(failure).not.toHaveBeenCalled();
  reject(new Error("Link failed"));
  await vi.waitFor(() => expect(failure).toHaveBeenCalledTimes(1));
  failure.mock.calls[0]![1]();
  await Promise.resolve();
  expect(action).toHaveBeenCalledTimes(2);
});

it("sends a desktop-default creation without inventing a model for the optimistic preview", async () => {
  const store = createOptimisticCreationStore();
  const source = command();
  const deferred = {
    ...source,
    modelSelection: "default" as const,
    bootstrap: {
      ...source.bootstrap!,
      createThread: { ...source.bootstrap!.createThread!, modelSelection: "default" as const },
    },
  };
  const send = vi.fn(async () => {});
  store.begin(environmentId, deferred, send);
  expect(store.getSnapshot()[0]?.thread).toBeNull();
  expect(store.getSnapshot()[0]?.command).toBe(deferred);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(store.getSnapshot()[0]?.status).toBe("accepted");
});
