import { LegendList } from "@legendapp/list/react";
import { formatByteSize } from "@t3tools/shared/filePreview/bytes";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import {
  buildZipTree,
  readZip,
  readZipEntry,
  type ZipArchive,
  type ZipTreeNode,
} from "@t3tools/shared/filePreview/zip";
import { previewErrorMessage } from "@t3tools/shared/filePreview/parse";
import { ChevronLeft, ChevronRight, FileIcon, FolderIcon, LockIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "~/lib/utils";

import { FilePreviewBody, type FilePreviewContext } from "./FilePreviewBody";
import { PreviewError, PreviewNotice } from "./PreviewChrome";

/**
 * A ZIP archive as a folder browser. Only the archive's directory is read up
 * front; a file is inflated when opened, and previews like any other file.
 */
export default function ZipView({
  bytes,
  resetKey,
  context,
}: {
  bytes: Uint8Array;
  resetKey: string;
  context: FilePreviewContext;
}) {
  const parsed = useMemo(() => {
    try {
      const archive = readZip(bytes);
      return { archive, tree: buildZipTree(archive.entries), error: null };
    } catch (cause) {
      return { archive: null, tree: null, error: previewErrorMessage(cause) };
    }
  }, [bytes]);
  const [folderPath, setFolderPath] = useState("");
  const [openFile, setOpenFile] = useState<ZipTreeNode | null>(null);

  if (!parsed.archive || !parsed.tree) {
    return <PreviewError message={parsed.error ?? "This archive could not be read."} />;
  }
  if (openFile) {
    return (
      <ZipEntryPreview
        archive={parsed.archive}
        node={openFile}
        resetKey={`${resetKey}:${openFile.path}`}
        context={context}
        onBack={() => setOpenFile(null)}
      />
    );
  }

  const folder = findFolder(parsed.tree, folderPath) ?? parsed.tree;
  const crumbs = folder.path ? folder.path.split("/") : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border/60 px-2 py-1 text-xs">
        <button
          type="button"
          className={cn(
            "rounded px-1.5 py-0.5 hover:bg-accent",
            crumbs.length === 0 && "font-medium",
          )}
          onClick={() => setFolderPath("")}
        >
          Archive
        </button>
        {crumbs.map((crumb, index) => {
          const path = crumbs.slice(0, index + 1).join("/");
          return (
            <span key={path} className="flex items-center gap-1">
              <ChevronRight className="size-3 text-muted-foreground/60" />
              <button
                type="button"
                className={cn(
                  "rounded px-1.5 py-0.5 whitespace-nowrap hover:bg-accent",
                  index === crumbs.length - 1 && "font-medium",
                )}
                onClick={() => setFolderPath(path)}
              >
                {crumb}
              </button>
            </span>
          );
        })}
        <span className="ml-auto shrink-0 pl-3 text-muted-foreground tabular-nums">
          {parsed.tree.fileCount.toLocaleString()} {parsed.tree.fileCount === 1 ? "file" : "files"},{" "}
          {formatByteSize(parsed.tree.size)}
        </span>
      </div>
      {folder.children.length === 0 ? (
        <PreviewNotice>This folder is empty.</PreviewNotice>
      ) : (
        <LegendList<ZipTreeNode>
          data={folder.children}
          keyExtractor={(node) => node.path}
          estimatedItemSize={28}
          drawDistance={600}
          className="min-h-0 flex-1"
          style={{ flex: 1, minHeight: 0 }}
          renderItem={({ item }) => (
            <button
              type="button"
              className="flex h-7 w-full items-center gap-2 px-3 text-left text-xs hover:bg-accent"
              onClick={() => (item.entry ? setOpenFile(item) : setFolderPath(item.path))}
            >
              {item.entry ? (
                <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              {item.entry?.encrypted ? (
                <LockIcon
                  className="size-3 shrink-0 text-muted-foreground"
                  aria-label="Encrypted"
                />
              ) : null}
              <span className="w-28 shrink-0 text-right text-muted-foreground tabular-nums">
                {item.entry?.modifiedAt ? formatModified(item.entry.modifiedAt) : ""}
              </span>
              <span className="w-20 shrink-0 text-right text-muted-foreground tabular-nums">
                {item.entry
                  ? formatByteSize(item.size)
                  : `${item.fileCount.toLocaleString()} ${item.fileCount === 1 ? "file" : "files"}`}
              </span>
            </button>
          )}
        />
      )}
    </div>
  );
}

function formatModified(timestamp: number): string {
  // ZIP times are local wall-clock values without a zone; show them as written.
  const iso = new Date(timestamp).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function findFolder(root: ZipTreeNode, path: string): ZipTreeNode | null {
  if (!path) return root;
  let current: ZipTreeNode | undefined = root;
  for (const segment of path.split("/")) {
    current = current?.children.find((child) => child.entry === null && child.name === segment);
    if (!current) return null;
  }
  return current;
}

function ZipEntryPreview({
  archive,
  node,
  resetKey,
  context,
  onBack,
}: {
  archive: ZipArchive;
  node: ZipTreeNode;
  resetKey: string;
  context: FilePreviewContext;
  onBack: () => void;
}) {
  const result = useMemo(() => {
    try {
      return { bytes: readZipEntry(archive, node.entry!), error: null };
    } catch (cause) {
      return { bytes: null, error: previewErrorMessage(cause) };
    }
  }, [archive, node]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-2 py-1 text-xs">
        <button
          type="button"
          className="flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-accent"
          onClick={onBack}
        >
          <ChevronLeft className="size-3.5" />
          Back
        </button>
        <span className="min-w-0 truncate text-muted-foreground">{node.path}</span>
      </div>
      {result.bytes ? (
        <FilePreviewBody
          kind={filePreviewKind(node.name)}
          name={node.name}
          bytes={result.bytes}
          resetKey={resetKey}
          context={{ ...context, assetUrl: null }}
        />
      ) : (
        <PreviewError message={result.error ?? "This file could not be read."} />
      )}
    </div>
  );
}
