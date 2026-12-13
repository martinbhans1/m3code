import type { ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { EventNdjsonLogger } from "../Layers/EventNdjsonLogger.ts";
import type { AcpSessionRequestLogEvent, AcpSessionRuntimeOptions } from "./AcpSessionRuntime.ts";

export const makeAcpNativeLoggerFactory = Effect.fn("makeAcpNativeLoggerFactory")(function* () {
  const crypto = yield* Crypto.Crypto;
  return (input: {
    readonly nativeEventLogger: EventNdjsonLogger | undefined;
    readonly provider: ProviderDriverKind;
    readonly threadId: ThreadId;
  }): Pick<AcpSessionRuntimeOptions, "requestLogger" | "protocolLogging"> => {
    // Native notifications already describe the conversation. Capturing raw
    // and decoded ACP frames again duplicates every chunk and risks recording
    // credentials from initialization payloads. Keep request lifecycle metadata.
    const requestLogger = (event: AcpSessionRequestLogEvent) =>
      Effect.gen(function* () {
        if (!input.nativeEventLogger) return;
        const observedAt = DateTime.formatIso(yield* DateTime.now);
        yield* input.nativeEventLogger.write(
          {
            observedAt,
            event: {
              id: yield* crypto.randomUUIDv4,
              kind: "request",
              provider: input.provider,
              createdAt: observedAt,
              threadId: input.threadId,
              payload: { method: event.method, status: event.status },
            },
          },
          input.threadId,
        );
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to write native ACP event log.", {
            cause,
            provider: input.provider,
            threadId: input.threadId,
          }),
        ),
      );

    return input.nativeEventLogger ? { requestLogger } : {};
  };
});
