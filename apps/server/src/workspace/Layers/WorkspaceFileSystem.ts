// @effect-diagnostics nodeBuiltinImport:off
import fsPromises from "node:fs/promises";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { PROJECT_READ_FILE_BYTES_MAX_BYTES } from "@t3tools/contracts";

import {
  WorkspaceFileSystem,
  WorkspaceFileSystemError,
  type WorkspaceFileSystemShape,
} from "../Services/WorkspaceFileSystem.ts";
import * as WorkspaceEntries from "../WorkspaceEntries.ts";
import { WorkspacePaths } from "../Services/WorkspacePaths.ts";

const PROJECT_READ_FILE_MAX_BYTES = 1024 * 1024;

export const makeWorkspaceFileSystem = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths;
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;

  /**
   * Open a workspace file for reading after confirming its real path (symlinks
   * resolved) still lies inside the real workspace root, then hand the open
   * handle and its size to `read`.
   */
  const readWorkspaceFile = <A extends object>(
    input: { readonly cwd: string; readonly relativePath: string },
    operation: string,
    read: (handle: fsPromises.FileHandle, size: number) => Promise<A>,
  ) =>
    Effect.gen(function* () {
      const target = yield* workspacePaths.resolveRelativePathWithinRoot({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
      const result = yield* Effect.tryPromise({
        try: async () => {
          const [realWorkspaceRoot, realTargetPath] = await Promise.all([
            fsPromises.realpath(input.cwd),
            fsPromises.realpath(target.absolutePath),
          ]);
          const relativeRealPath = path.relative(realWorkspaceRoot, realTargetPath);
          if (
            relativeRealPath.startsWith(`..${path.sep}`) ||
            relativeRealPath === ".." ||
            path.isAbsolute(relativeRealPath)
          ) {
            throw new Error("Workspace file path resolves outside the project root.");
          }

          const handle = await fsPromises.open(realTargetPath, "r");
          try {
            const stat = await handle.stat();
            if (!stat.isFile()) {
              throw new Error("Workspace path is not a file.");
            }
            return await read(handle, stat.size);
          } finally {
            await handle.close();
          }
        },
        catch: (cause) =>
          new WorkspaceFileSystemError({
            cwd: input.cwd,
            relativePath: input.relativePath,
            operation,
            detail: cause instanceof Error ? cause.message : String(cause),
            cause,
          }),
      });
      return { relativePath: target.relativePath, ...result };
    });

  const readFile: WorkspaceFileSystemShape["readFile"] = Effect.fn("WorkspaceFileSystem.readFile")(
    function* (input) {
      return yield* readWorkspaceFile(
        input,
        "workspaceFileSystem.readFile",
        async (handle, size) => {
          const bytesToRead = Math.min(size, PROJECT_READ_FILE_MAX_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
          const fileBytes = buffer.subarray(0, bytesRead);
          if (fileBytes.includes(0)) {
            throw new Error("Binary files cannot be previewed as text.");
          }
          return {
            contents: new TextDecoder("utf-8").decode(fileBytes),
            byteLength: size,
            truncated: size > PROJECT_READ_FILE_MAX_BYTES,
          };
        },
      );
    },
  );

  const readFileBytes: WorkspaceFileSystemShape["readFileBytes"] = Effect.fn(
    "WorkspaceFileSystem.readFileBytes",
  )(function* (input) {
    return yield* readWorkspaceFile(
      input,
      "workspaceFileSystem.readFileBytes",
      async (handle, size) => {
        if (size > PROJECT_READ_FILE_BYTES_MAX_BYTES) {
          throw new Error(
            `This file is ${Math.ceil(size / (1024 * 1024))} MB; previews stop at ${
              PROJECT_READ_FILE_BYTES_MAX_BYTES / (1024 * 1024)
            } MB.`,
          );
        }
        const buffer = Buffer.alloc(size);
        const { bytesRead } = await handle.read(buffer, 0, size, 0);
        return {
          byteLength: bytesRead,
          base64: buffer.subarray(0, bytesRead).toString("base64"),
        };
      },
    );
  });

  const writeFile: WorkspaceFileSystemShape["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input) {
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });

    yield* fileSystem.makeDirectory(path.dirname(target.absolutePath), { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceFileSystemError({
            cwd: input.cwd,
            relativePath: input.relativePath,
            operation: "workspaceFileSystem.makeDirectory",
            detail: cause.message,
            cause,
          }),
      ),
    );
    yield* fileSystem.writeFileString(target.absolutePath, input.contents).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceFileSystemError({
            cwd: input.cwd,
            relativePath: input.relativePath,
            operation: "workspaceFileSystem.writeFile",
            detail: cause.message,
            cause,
          }),
      ),
    );
    yield* workspaceEntries.refresh(input.cwd);
    return { relativePath: target.relativePath };
  });
  return { readFile, readFileBytes, writeFile } satisfies WorkspaceFileSystemShape;
});

export const WorkspaceFileSystemLive = Layer.effect(WorkspaceFileSystem, makeWorkspaceFileSystem);
