import { decodeText } from "@t3tools/shared/filePreview/bytes";
import { useMemo } from "react";

import { PreviewNotice } from "./PreviewChrome";

/**
 * A web page drawn in a sandboxed frame. Served through a signed URL (whose
 * response carries its own sandbox policy) the page may run its scripts, in an
 * origin of its own; a page with no URL, such as one inside an archive, is
 * shown with scripts off.
 */
export default function HtmlView({
  bytes,
  name,
  assetUrl,
}: {
  bytes: Uint8Array;
  name: string;
  assetUrl: string | null;
}) {
  const srcDoc = useMemo(() => (assetUrl ? undefined : decodeText(bytes)), [assetUrl, bytes]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {assetUrl ? null : (
        <PreviewNotice>
          Scripts are off in this preview, and linked files are not loaded.
        </PreviewNotice>
      )}
      <iframe
        title={name}
        className="min-h-0 flex-1 border-0 bg-white"
        // No allow-same-origin: the page never reaches the app or its storage.
        sandbox={assetUrl ? "allow-scripts allow-forms" : ""}
        referrerPolicy="no-referrer"
        {...(assetUrl ? { src: assetUrl } : { srcDoc })}
      />
    </div>
  );
}
