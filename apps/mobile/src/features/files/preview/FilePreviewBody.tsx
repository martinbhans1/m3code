import {
  FILE_PREVIEW_KIND_LABELS,
  filePreviewKind,
  type FilePreviewKind,
} from "@t3tools/shared/filePreview";
import { decodeText, formatByteSize } from "@t3tools/shared/filePreview/bytes";
import {
  isParsedPreviewKind,
  type ParsedPreviewKind,
  parsePreview,
} from "@t3tools/shared/filePreview/parse";
import { type ReactNode, useMemo } from "react";
import { ScrollView, View } from "react-native";

import { AssistantMarkdownText } from "../../threads/ThreadFeed";
import { DeckPreview } from "./DeckPreview";
import { DocumentPreview } from "./DocumentPreview";
import { ExternalOpenCard } from "./ExternalOpenCard";
import { FontPreview } from "./FontPreview";
import { ImagePreview } from "./ImagePreview";
import { NotebookPreview } from "./NotebookPreview";
import { looksBinary } from "./previewModel";
import {
  PreviewBanner,
  PreviewErrorBoundary,
  PreviewLoading,
  PreviewNotice,
} from "./PreviewStates";
import { SqlitePreview } from "./SqlitePreview";
import { MermaidPreview, SvgPreview } from "./SvgPreview";
import { TextSourceView } from "./TextSourceView";
import { usePreviewTask } from "./usePreviewTask";
import { WorkbookPreview } from "./WorkbookPreview";
import { ZipPreview } from "./ZipPreview";

/** Text past this is cut for the phone's source view. */
const TEXT_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

/** What a preview was loaded from: raw bytes, or the server's capped text read. */
export type FilePreviewContent =
  | { readonly type: "bytes"; readonly bytes: Uint8Array }
  | { readonly type: "text"; readonly text: string; readonly truncated: boolean };

export interface FilePreviewBodyProps {
  readonly kind: FilePreviewKind;
  readonly name: string;
  /** Null for kinds that are never read on the phone (PDF). */
  readonly content: FilePreviewContent | null;
  /** Show the raw text instead of the rendered view, where a kind has both. */
  readonly showSource?: boolean;
  /** 1-based line to scroll the source view to. */
  readonly line?: number | null;
  /** Opens the file in the phone's browser; null when the file has no shareable link. */
  readonly openExternal?: (() => Promise<void>) | null;
  readonly bottomInset: number;
}

function textFromContent(content: FilePreviewContent): {
  readonly text: string | null;
  readonly truncated: boolean;
} {
  if (content.type === "text") return { text: content.text, truncated: content.truncated };
  if (looksBinary(content.bytes)) return { text: null, truncated: false };
  const truncated = content.bytes.length > TEXT_PREVIEW_MAX_BYTES;
  return {
    text: decodeText(truncated ? content.bytes.subarray(0, TEXT_PREVIEW_MAX_BYTES) : content.bytes),
    truncated,
  };
}

function CannotPreview(props: {
  readonly kind: FilePreviewKind;
  readonly byteLength: number | null;
}) {
  return (
    <PreviewNotice
      title="No preview for this file"
      detail={`The phone can't show this kind of file${
        props.kind === "text" ? "" : ` (${FILE_PREVIEW_KIND_LABELS[props.kind]})`
      }${props.byteLength !== null ? `. It is ${formatByteSize(props.byteLength)}.` : "."}`}
    />
  );
}

/** Files that parse into a model (documents, sheets, slides, notebooks, fonts). */
function ParsedFilePreview(props: {
  readonly kind: ParsedPreviewKind;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly bottomInset: number;
}) {
  const parsed = usePreviewTask(
    () => parsePreview(props.kind, props.bytes, props.name),
    [props.kind, props.bytes, props.name],
  );
  if (parsed.status === "loading") {
    return <PreviewLoading label={`Opening ${FILE_PREVIEW_KIND_LABELS[props.kind]}...`} />;
  }
  if (parsed.status === "error") {
    return <PreviewNotice title="Couldn't preview this file" detail={parsed.message} />;
  }
  const model = parsed.value;
  switch (model.kind) {
    case "document":
      return <DocumentPreview document={model.document} bottomInset={props.bottomInset} />;
    case "workbook":
      return <WorkbookPreview workbook={model.workbook} bottomInset={props.bottomInset} />;
    case "deck":
      return <DeckPreview deck={model.deck} bottomInset={props.bottomInset} />;
    case "notebook":
      return <NotebookPreview notebook={model.notebook} bottomInset={props.bottomInset} />;
    case "font":
      return <FontPreview font={model.font} bytes={props.bytes} bottomInset={props.bottomInset} />;
  }
}

function TextKindPreview(props: FilePreviewBodyProps & { readonly content: FilePreviewContent }) {
  const { text, truncated } = useMemo(() => textFromContent(props.content), [props.content]);
  if (text === null) {
    return (
      <CannotPreview
        kind={props.kind}
        byteLength={props.content.type === "bytes" ? props.content.bytes.length : null}
      />
    );
  }

  let body: ReactNode;
  if (props.kind === "markdown" && !props.showSource) {
    body = (
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: props.bottomInset + 24,
        }}
      >
        <AssistantMarkdownText markdown={text} />
      </ScrollView>
    );
  } else if (props.kind === "svg" && !props.showSource) {
    body = <SvgPreview source={text} bottomInset={props.bottomInset} />;
  } else if (props.kind === "mermaid" && !props.showSource) {
    body = <MermaidPreview source={text} bottomInset={props.bottomInset} />;
  } else {
    body = (
      <TextSourceView contents={text} line={props.line ?? null} bottomInset={props.bottomInset} />
    );
  }

  return (
    <View className="flex-1">
      {props.kind === "html" ? (
        <ExternalOpenCard kind="html" openExternal={props.openExternal ?? null} />
      ) : null}
      {truncated ? <PreviewBanner text="Large file: showing the first part only." /> : null}
      {body}
    </View>
  );
}

/**
 * The phone's preview for any file, shared by files linked in chat and chat
 * attachments. Each format has its own renderer; anything unknown gets the
 * text view or a plain "no preview" message, and a renderer that throws shows
 * a message instead of taking the screen down.
 */
export function FilePreviewBody(props: FilePreviewBodyProps) {
  return (
    <PreviewErrorBoundary resetKey={`${props.kind}:${props.name}:${props.showSource ? 1 : 0}`}>
      <FilePreviewByKind {...props} />
    </PreviewErrorBoundary>
  );
}

function FilePreviewByKind(props: FilePreviewBodyProps) {
  const { kind, content } = props;

  if (kind === "pdf") {
    return <ExternalOpenCard kind="pdf" openExternal={props.openExternal ?? null} />;
  }
  if (!content) return <CannotPreview kind={kind} byteLength={null} />;

  if (
    kind === "text" ||
    kind === "markdown" ||
    kind === "html" ||
    kind === "svg" ||
    kind === "mermaid" ||
    (kind === "delimited" && props.showSource)
  ) {
    return <TextKindPreview {...props} content={content} />;
  }

  if (content.type !== "bytes") return <CannotPreview kind={kind} byteLength={null} />;
  const { bytes } = content;

  switch (kind) {
    case "image":
    case "heic":
    case "tiff":
      return (
        <ImagePreview kind={kind} name={props.name} bytes={bytes} bottomInset={props.bottomInset} />
      );
    case "zip":
      return (
        <ZipPreview
          bytes={bytes}
          bottomInset={props.bottomInset}
          renderEntry={(entryName, entryBytes) => (
            <FilePreviewBody
              kind={filePreviewKind(entryName)}
              name={entryName}
              content={{ type: "bytes", bytes: entryBytes }}
              // Files inside an archive have no link of their own to open in a browser.
              openExternal={null}
              bottomInset={props.bottomInset}
            />
          )}
        />
      );
    case "sqlite":
      return <SqlitePreview bytes={bytes} bottomInset={props.bottomInset} />;
    default:
      if (isParsedPreviewKind(kind)) {
        return (
          <ParsedFilePreview
            kind={kind}
            name={props.name}
            bytes={bytes}
            bottomInset={props.bottomInset}
          />
        );
      }
      return <CannotPreview kind={kind} byteLength={bytes.length} />;
  }
}
