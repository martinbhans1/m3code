import type { EnvironmentId } from "@t3tools/contracts";
import { FILE_PREVIEW_KIND_LABELS, filePreviewKind } from "@t3tools/shared/filePreview";
import { formatByteSize } from "@t3tools/shared/filePreview/bytes";

import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";

import { RichFilePreview } from "./RichFilePreview";

export interface PreviewableAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

/** A file attached to a chat message, previewed in a large dialog. */
export default function AttachmentPreviewDialog({
  environmentId,
  attachment,
  cwd,
  onClose,
}: {
  environmentId: EnvironmentId;
  attachment: PreviewableAttachment;
  cwd: string | undefined;
  onClose: () => void;
}) {
  const kind = filePreviewKind(attachment.name, attachment.mimeType);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup
        className="h-[min(90vh,1200px)] max-w-[min(96vw,1400px)] overflow-hidden p-0"
        bottomStickOnMobile={false}
      >
        <div className="flex h-10 shrink-0 items-center gap-3 border-b px-4 pe-12">
          <DialogTitle className="min-w-0 truncate text-sm">{attachment.name}</DialogTitle>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {FILE_PREVIEW_KIND_LABELS[kind]} · {formatByteSize(attachment.sizeBytes)}
          </span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col">
          <RichFilePreview
            source={{ type: "attachment", environmentId, attachmentId: attachment.id }}
            kind={kind}
            name={attachment.name}
            cwd={cwd}
          />
        </div>
      </DialogPopup>
    </Dialog>
  );
}
