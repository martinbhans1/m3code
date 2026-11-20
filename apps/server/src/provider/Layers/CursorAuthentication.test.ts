import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CursorSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/unstable/process";

import { authenticateCursor } from "./CursorProvider.ts";

const encoder = new TextEncoder();
const settings = Schema.decodeSync(CursorSettings)({
  enabled: true,
  binaryPath: "m3-test-cursor-agent-not-on-path",
});

function handle(code: number, stderr = "") {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.empty,
    stderr: Stream.make(encoder.encode(stderr)),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function runWith(exitCodes: Record<string, number>, stderr: Record<string, string> = {}) {
  const calls: Array<string> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    const args = (command as unknown as { readonly args: ReadonlyArray<string> }).args;
    const verb = args.at(-1) ?? "";
    calls.push(verb);
    return Effect.succeed(handle(exitCodes[verb] ?? 0, stderr[verb] ?? ""));
  });
  const effect = authenticateCursor(settings, { PATH: process.env.PATH }).pipe(
    Effect.provide(
      Layer.merge(
        NodeServices.layer,
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    ),
    Effect.exit,
  );
  return { calls, effect };
}

describe("Cursor authentication", () => {
  it.effect("clears the stale sign-in, then runs the browser login", () => {
    const { calls, effect } = runWith({});
    return effect.pipe(
      Effect.map((exit) => {
        assert.isTrue(Exit.isSuccess(exit));
        assert.deepStrictEqual(calls, ["logout", "login"]);
      }),
    );
  });

  it.effect("still logs in when there was nothing to log out of", () => {
    const { calls, effect } = runWith({ logout: 1 });
    return effect.pipe(
      Effect.map((exit) => {
        assert.isTrue(Exit.isSuccess(exit));
        assert.deepStrictEqual(calls, ["logout", "login"]);
      }),
    );
  });

  it.effect("reports a failed login with Cursor's own reason", () => {
    const { effect } = runWith({ login: 1 }, { login: "Browser authentication timed out" });
    return effect.pipe(
      Effect.map((exit) => {
        assert.isTrue(Exit.isFailure(exit));
        assert.include(String(exit), "Browser authentication timed out");
      }),
    );
  });
});
