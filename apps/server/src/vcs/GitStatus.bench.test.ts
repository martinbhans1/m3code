// M3_BENCH_GIT=1 vp test --reporter=verbose --exclude "**/.claude/**" GitStatus.bench.test.ts
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsDriver from "./VcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layer = Layer.mergeAll(GitVcsDriver.vcsLayer, GitVcsDriver.layer).pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "m3-git-bench-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeServices.layer),
);

if (process.env.M3_BENCH_GIT === "1") {
  it.live("counts Git subprocesses during detection and repeated status reads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const vcs = yield* VcsDriver.VcsDriver;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "m3-git-bench-" });
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "m3-git-trace-" });
      const trace = path.join(temp, "trace.log").replaceAll("\\", "/");
      const git = (...args: string[]) => driver.execute({ operation: "bench", cwd, args });
      yield* git("init", "-b", "main");
      const file = path.join(cwd, "a.txt");
      yield* fs.writeFileString(file, "line\n");
      yield* git("add", "a.txt");
      yield* git(
        "-c",
        "user.name=Bench",
        "-c",
        "user.email=bench@example.com",
        "commit",
        "--no-gpg-sign",
        "-m",
        "initial",
      );
      yield* git("remote", "add", "origin", ".");
      yield* git("fetch", "origin");
      yield* git("branch", "--set-upstream-to=origin/main");
      const previous = process.env.GIT_TRACE;
      const measure = Effect.fn("measure")(function* <A, E>(
        label: string,
        read: Effect.Effect<A, E>,
      ) {
        yield* fs.writeFileString(trace, "");
        process.env.GIT_TRACE = trace;
        const times: number[] = [];
        try {
          for (let i = 0; i < 5; i++) {
            const start = performance.now();
            yield* read;
            times.push(Math.round(performance.now() - start));
          }
        } finally {
          if (previous === undefined) delete process.env.GIT_TRACE;
          else process.env.GIT_TRACE = previous;
        }
        const log = yield* fs.readFileString(trace);
        const calls = log.match(/built-in: git /g)?.length ?? 0;
        assert.isAbove(calls, 0);
        yield* Effect.logInfo(label, {
          commands: calls / 5,
          medianMs: times.toSorted((a, b) => a - b)[2],
        });
      });
      yield* measure("detection", vcs.detectRepository(cwd));
      yield* measure("clean", driver.statusDetailsLocal(cwd));
      yield* driver.statusDetailsRemote(cwd);
      yield* measure("remote cached fetch", driver.statusDetailsRemote(cwd));
      yield* fs.writeFileString(file, "changed\n");
      yield* measure("unstaged", driver.statusDetailsLocal(cwd));
      yield* git("add", "a.txt");
      yield* measure("staged", driver.statusDetailsLocal(cwd));
      yield* fs.writeFileString(file, "changed again\n");
      yield* measure("mixed", driver.statusDetailsLocal(cwd));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
} else {
  it.skip("measures Git process counts with M3_BENCH_GIT=1", () => {});
}
