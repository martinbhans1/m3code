import { formatByteSize } from "@t3tools/shared/filePreview/bytes";
import {
  buildZipTree,
  readZip,
  readZipEntry,
  type ZipArchive,
  type ZipTreeNode,
} from "@t3tools/shared/filePreview/zip";
import { type ReactNode, useState } from "react";
import { FlatList, Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/AppText";
import { PierreEntryIcon } from "../../../components/PierreEntryIcon";
import { PreviewBanner, PreviewLoading, PreviewNotice } from "./PreviewStates";
import { usePreviewTask } from "./usePreviewTask";

interface OpenedArchive {
  readonly archive: ZipArchive;
  readonly root: ZipTreeNode;
}

function BackBar(props: {
  readonly label: string;
  readonly title: string;
  readonly onBack: () => void;
}) {
  return (
    <View className="flex-row items-center gap-3 border-b border-border px-4 py-2.5">
      <Pressable accessibilityRole="button" hitSlop={8} onPress={props.onBack}>
        <Text className="font-t3-medium text-[14px] text-foreground-muted">‹ {props.label}</Text>
      </Pressable>
      <Text numberOfLines={1} className="flex-1 text-right font-t3-medium text-[13px]">
        {props.title}
      </Text>
    </View>
  );
}

/** One file from the archive, inflated off the critical path and previewed like any other. */
function ZipEntryView(props: {
  readonly archive: ZipArchive;
  readonly node: ZipTreeNode;
  readonly renderEntry: (name: string, bytes: Uint8Array) => ReactNode;
}) {
  const inflated = usePreviewTask(() => {
    if (!props.node.entry) throw new Error("This is a folder.");
    return readZipEntry(props.archive, props.node.entry);
  }, [props.archive, props.node]);
  if (inflated.status === "loading")
    return <PreviewLoading label={`Unpacking ${props.node.name}...`} />;
  if (inflated.status === "error") {
    return <PreviewNotice title="Couldn't open this file" detail={inflated.message} />;
  }
  return <>{props.renderEntry(props.node.name, inflated.value)}</>;
}

/**
 * ZIP archives (and JAR, wheel, VSIX...): browse folders with their sizes and
 * open any file inside with the same preview, archives within archives too.
 */
export function ZipPreview(props: {
  readonly bytes: Uint8Array;
  readonly bottomInset: number;
  readonly renderEntry: (name: string, bytes: Uint8Array) => ReactNode;
}) {
  const opened = usePreviewTask<OpenedArchive>(() => {
    const archive = readZip(props.bytes);
    return { archive, root: buildZipTree(archive.entries) };
  }, [props.bytes]);
  const [folderPath, setFolderPath] = useState<ReadonlyArray<ZipTreeNode>>([]);
  const [openFile, setOpenFile] = useState<ZipTreeNode | null>(null);

  if (opened.status === "loading") return <PreviewLoading label="Reading archive..." />;
  if (opened.status === "error") {
    return <PreviewNotice title="Couldn't read this archive" detail={opened.message} />;
  }

  const { archive, root } = opened.value;
  if (openFile) {
    return (
      <View className="flex-1">
        <BackBar label="Back" title={openFile.path} onBack={() => setOpenFile(null)} />
        <ZipEntryView archive={archive} node={openFile} renderEntry={props.renderEntry} />
      </View>
    );
  }

  const folder = folderPath[folderPath.length - 1] ?? root;
  return (
    <View className="flex-1">
      {folderPath.length > 0 ? (
        <BackBar
          label={
            folderPath.length > 1 ? (folderPath[folderPath.length - 2]?.name ?? "Up") : "Archive"
          }
          title={folder.path}
          onBack={() => setFolderPath((path) => path.slice(0, -1))}
        />
      ) : (
        <PreviewBanner
          text={`${root.fileCount.toLocaleString()} ${root.fileCount === 1 ? "file" : "files"}, ${formatByteSize(root.size)} unpacked`}
        />
      )}
      <FlatList
        data={folder.children}
        keyExtractor={(node) => node.path}
        contentContainerStyle={{ paddingBottom: props.bottomInset + 24 }}
        ListEmptyComponent={<PreviewBanner text="This folder is empty." />}
        renderItem={({ item }) => {
          const isFolder = item.entry === null;
          const locked = item.entry?.encrypted ?? false;
          return (
            <Pressable
              accessibilityRole="button"
              disabled={locked}
              onPress={() =>
                isFolder ? setFolderPath((path) => [...path, item]) : setOpenFile(item)
              }
              className="flex-row items-center gap-3 border-b border-border px-4 py-3 active:opacity-60"
            >
              <PierreEntryIcon path={item.name} kind={isFolder ? "directory" : "file"} size={18} />
              <Text numberOfLines={1} className="flex-1 text-[15px]">
                {item.name}
              </Text>
              <Text className="text-xs tabular-nums text-foreground-muted">
                {locked
                  ? "Encrypted"
                  : isFolder
                    ? `${item.fileCount.toLocaleString()} · ${formatByteSize(item.size)}`
                    : formatByteSize(item.size)}
              </Text>
            </Pressable>
          );
        }}
      />
    </View>
  );
}
