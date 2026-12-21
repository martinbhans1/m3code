import {
  ClientOrchestrationCommand,
  EnvironmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type UploadChatAttachment,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { Directory, File, Paths } from "expo-file-system";

export type MobileTurn = Extract<ClientOrchestrationCommand, { type: "thread.turn.start" }>;

const manifest = Schema.Struct({
  accountId: Schema.NullOr(Schema.String),
  environmentId: EnvironmentId,
  command: ClientOrchestrationCommand,
  followupUpdate: Schema.optional(ClientOrchestrationCommand),
  attachments: Schema.Array(
    Schema.Struct({
      type: Schema.Literals(["file", "image"]),
      sizeBytes: Schema.Number,
      name: Schema.String,
      mimeType: Schema.String,
    }),
  ).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
});

export type OutboxItem = Omit<typeof manifest.Type, "command" | "followupUpdate"> & {
  readonly followupUpdate?: Extract<ClientOrchestrationCommand, { type: "thread.followup.upsert" }>;
  readonly command: MobileTurn;
};

function root() {
  return new Directory(Paths.document, "outbox-v1");
}

function directoryName(command: MobileTurn) {
  // Only the locally generated UUID is ever used as a path component.
  if (!/^[a-z0-9-]+$/i.test(command.commandId)) throw new Error("Invalid queued command ID.");
  return command.commandId;
}

// Commit one immutable directory per send. A kill while writing cannot damage
// earlier messages or leave a visible message without all of its attachments.
export function persistTurn(
  environmentId: EnvironmentId,
  accountId: string | null,
  command: MobileTurn,
  followupUpdate?: OutboxItem["followupUpdate"],
): OutboxItem {
  const name = directoryName(command);
  const staging = new Directory(root(), name);
  staging.create({ intermediates: true });
  try {
    const attachments = command.message.attachments.map(
      ({ type, name, mimeType, sizeBytes, dataUrl }, index) => {
        new File(staging, String(index)).write(dataUrl);
        return { type, name, mimeType, sizeBytes };
      },
    );
    const item: OutboxItem = {
      environmentId,
      accountId,
      ...(followupUpdate ? { followupUpdate } : {}),
      attachments,
      command: { ...command, message: { ...command.message, attachments: [] } },
    };
    const pending = new File(staging, "turn.partial");
    pending.write(JSON.stringify(item));
    pending.rename("turn.json");
    return item;
  } catch (error) {
    if (staging.exists) staging.delete();
    throw error;
  }
}

// Keep reordering separate from the immutable turn payloads. A damaged order
// file must never stop restoration of a queued message.
export function saveTurnOrder(items: readonly OutboxItem[]) {
  new File(root(), "order.json").write(JSON.stringify(items.map((item) => item.command.commandId)));
}

export function restoreTurns(onError: () => void): OutboxItem[] {
  const directory = root();
  if (!directory.exists) return [];
  const items: OutboxItem[] = [];
  for (const entry of directory.list()) {
    if (!(entry instanceof Directory)) continue;
    try {
      const file = new File(entry, "turn.json");
      if (!file.exists) {
        entry.delete();
        continue;
      }
      const item = Schema.decodeUnknownSync(manifest)(JSON.parse(file.textSync()));
      const { command, followupUpdate, ...rest } = item;
      if (
        command.type !== "thread.turn.start" ||
        (followupUpdate &&
          (followupUpdate.type !== "thread.followup.upsert" ||
            followupUpdate.threadId !== command.threadId)) ||
        directoryName(command) !== entry.name ||
        command.message.attachments.length !== 0
      ) {
        throw new Error("Invalid queued turn.");
      }
      items.push({ ...rest, command, ...(followupUpdate ? { followupUpdate } : {}) });
    } catch {
      // Preserve the damaged entry for recovery, and keep reading the rest.
      onError();
    }
  }
  items.sort((a, b) => a.command.createdAt.localeCompare(b.command.createdAt));
  try {
    const file = new File(directory, "order.json");
    if (file.exists) {
      const ids = Schema.decodeUnknownSync(Schema.Array(Schema.String))(
        JSON.parse(file.textSync()),
      );
      const order = new Map(ids.map((id, i) => [id, i]));
      items.sort(
        (a, b) =>
          (order.get(a.command.commandId) ?? ids.length) -
          (order.get(b.command.commandId) ?? ids.length),
      );
    }
  } catch {
    // Fall back to chronological order.
  }
  return items;
}

// Load only one send's binary payload at a time, never the whole backlog at startup.
export async function readTurn(item: OutboxItem): Promise<MobileTurn> {
  const { command } = item;
  if (!item.attachments.length) return command;
  const directory = new Directory(root(), directoryName(command));
  const attachments: UploadChatAttachment[] = [];
  for (const [index, attachment] of item.attachments.entries()) {
    const dataUrl = await new File(directory, String(index)).text();
    if (!dataUrl.startsWith("data:")) throw new Error("Could not load a queued attachment.");
    attachments.push({ ...attachment, dataUrl });
  }
  return { ...command, message: { ...command.message, attachments } };
}

export function deleteTurn(item: OutboxItem) {
  const directory = new Directory(root(), directoryName(item.command));
  if (directory.exists) directory.delete();
}
