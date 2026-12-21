import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  saveTurnOrder,
  deleteTurn,
  persistTurn,
  readTurn,
  restoreTurns,
  type MobileTurn,
} from "./mobileOutbox";
import { nextOutboxTurn, visibleTurns } from "./outboxDelivery";

const orderFiles = vi.hoisted(() => new Map<string, string>());
const disk = vi.hoisted(() => new Map<string, Map<string, string>>());
vi.mock("expo-file-system", () => {
  class Directory {
    name: string;
    constructor(_parent: unknown, name: string) {
      this.name = name;
    }
    get exists() {
      return this.name === "outbox-v1" || disk.has(this.name);
    }
    create() {
      disk.set(this.name, new Map());
    }
    delete() {
      disk.delete(this.name);
    }
    list() {
      return [...disk.keys()].map((key) => new Directory(this, key));
    }
  }
  class File {
    private readonly contents: Map<string, string>;
    private readonly name: string;
    constructor(dir: Directory, name: string) {
      this.contents = dir.name === "outbox-v1" ? orderFiles : disk.get(dir.name)!;
      this.name = name;
    }
    get exists() {
      return this.contents.has(this.name);
    }
    rename(name: string) {
      this.contents.set(name, this.contents.get(this.name)!);
      this.contents.delete(this.name);
    }
    write(content: string) {
      this.contents.set(this.name, content);
    }
    textSync() {
      return this.contents.get(this.name);
    }
    text() {
      return Promise.resolve(this.textSync());
    }
  }
  return { Directory, File, Paths: { document: "documents" } };
});

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("chat");
const projectId = ProjectId.make("project");
const connection = { environmentId, connectionState: "ready", isRelayManaged: false } as const;
const thread = { environmentId, id: threadId, session: null, archivedAt: null, worktreePath: null };
const state = {
  connectedEnvironments: [connection],
  threads: [thread],
  projects: [{ environmentId, id: projectId }],
  cached: {},
  retryAt: new Map<MessageId, number>(),
  now: 1000,
};

function turn(id: string): MobileTurn {
  return {
    type: "thread.turn.start",
    threadId,
    commandId: CommandId.make(id),
    createdAt: "2026-12-13T10:00:00.000Z",
    message: {
      messageId: MessageId.make("message-" + id),
      role: "user",
      text: "offline",
      attachments: [
        {
          type: "file",
          name: "input.txt",
          sizeBytes: 1,
          mimeType: "text/plain",
          dataUrl: "data:text/plain;base64,YQ==",
        },
        {
          type: "image",
          name: "photo.png",
          sizeBytes: 1,
          mimeType: "image/png",
          dataUrl: "data:image/png;base64,Yg==",
        },
      ],
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    modelSelection: "default",
  };
}

beforeEach(() => {
  disk.clear();
  orderFiles.clear();
});
it("retains manual order after relaunch and appends newer turns", () => {
  const a = persistTurn(environmentId, null, turn("first"));
  const b = persistTurn(environmentId, null, turn("second"));
  saveTurnOrder([b, a]);
  persistTurn(environmentId, null, turn("third"));
  expect(restoreTurns(vi.fn()).map((i) => i.command.commandId)).toEqual([
    "second",
    "first",
    "third",
  ]);
  orderFiles.set("order.json", "broken");
  expect(restoreTurns(vi.fn())).toHaveLength(3);
});

describe("mobile outbox", () => {
  it("keeps the chosen model per turn when switching accounts in the same thread", async () => {
    const first = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
    const next = { instanceId: ProviderInstanceId.make("claude_work"), model: "claude-opus-5-5" };
    persistTurn(environmentId, null, { ...turn("first"), modelSelection: first });
    persistTurn(environmentId, null, {
      ...turn("next"),
      createdAt: "2026-12-13T11:00:00.000Z",
      modelSelection: next,
    });
    const restored = await Promise.all(restoreTurns(vi.fn()).map((item) => readTurn(item)));
    expect(restored.map((command) => command.modelSelection)).toEqual([first, next]);
  });

  it("reopens the exact command and attachments after restart, then removes only the acknowledged item", async () => {
    const command = turn("first");
    persistTurn(environmentId, null, command);
    persistTurn(environmentId, null, { ...turn("second"), createdAt: "2026-12-13T11:00:00.000Z" });
    const restored = restoreTurns(vi.fn());
    expect(restored).toHaveLength(2);
    expect(JSON.stringify(restored)).not.toContain("base64");
    expect(await readTurn(restored[0]!)).toEqual(command);
    expect(await readTurn(restored[0]!)).toEqual(command);
    deleteTurn(restored[0]!);
    expect(restoreTurns(vi.fn()).map((entry) => entry.command.commandId)).toEqual(["second"]);
  });

  it("is not poisoned by interrupted writes or damaged entries", () => {
    disk.set("broken", new Map([["turn.json", "{"]]));
    disk.set("incomplete.partial", new Map());
    const valid = persistTurn(environmentId, null, turn("first"));
    const report = vi.fn();
    expect(restoreTurns(report)).toEqual([valid]);
    expect(report).toHaveBeenCalledOnce();
    expect(disk.has("incomplete.partial")).toBe(false);
    expect(disk.has("broken")).toBe(true);
  });

  it("does not expose a managed queue to another account, a local connection, or a signed-out session", () => {
    const item = persistTurn(environmentId, "owner", turn("first"));
    const relay = { ...connection, isRelayManaged: true };
    expect(visibleTurns([item], [relay], "other")).toEqual([]);
    expect(visibleTurns([item], [relay], undefined)).toEqual([]);
    expect(visibleTurns([item], [connection], "owner")).toEqual([]);
    expect(visibleTurns([item], [relay], "owner")).toEqual([item]);
  });

  it("waits for a live, idle thread and honours FIFO during transport retries", () => {
    const first = persistTurn(environmentId, null, turn("first"));
    const second = persistTurn(environmentId, null, turn("second"));
    const input = { ...state, visible: [first, second] };
    expect(
      nextOutboxTurn({
        ...input,
        connectedEnvironments: [{ ...connection, connectionState: "disconnected" }],
      }).kind,
    ).toBe("idle");
    expect(nextOutboxTurn({ ...input, cached: { [environmentId]: {} } }).kind).toBe("idle");
    expect(
      nextOutboxTurn({ ...input, threads: [{ ...thread, session: { status: "running" } }] }).kind,
    ).toBe("idle");
    expect(
      nextOutboxTurn({ ...input, retryAt: new Map([[first.command.message.messageId, 2000]]) }),
    ).toEqual({ kind: "wait", until: 2000 });
    expect(nextOutboxTurn(input)).toEqual({ kind: "send", item: first, alreadyCreated: true });
  });

  it("can bootstrap a new thread without replaying setup after it appears", () => {
    const command = turn("start");
    persistTurn(environmentId, null, {
      ...command,
      bootstrap: {
        createThread: {
          projectId,
          title: "New",
          branch: null,
          worktreePath: null,
          createdAt: command.createdAt,
          modelSelection: "default",
          runtimeMode: command.runtimeMode,
          interactionMode: command.interactionMode,
        },
      },
    });
    const visible = restoreTurns(vi.fn());
    expect(nextOutboxTurn({ ...state, visible, threads: [], projects: [] }).kind).toBe("idle");
    expect(nextOutboxTurn({ ...state, visible, threads: [] })).toEqual({
      kind: "send",
      item: visible[0],
      alreadyCreated: false,
    });
    expect(nextOutboxTurn({ ...state, visible })).toEqual({
      kind: "send",
      item: visible[0],
      alreadyCreated: true,
    });
  });
});
