import { decodeText } from "@t3tools/shared/filePreview/bytes";
import { lazy, Suspense, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";

import { PreviewError, PreviewLoading } from "./PreviewChrome";

const MermaidDiagram = lazy(() => import("~/components/chat/MermaidDiagram"));

/** A `.mmd` / `.mermaid` file drawn as its diagram, with the chat's renderer. */
export default function MermaidView({ bytes }: { bytes: Uint8Array }) {
  const source = useMemo(() => decodeText(bytes), [bytes]);
  const [expandedUrl, setExpandedUrl] = useState<string | null>(null);
  if (!source.trim()) return <PreviewError message="This diagram file is empty." />;
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <RenderErrorBoundary
        resetKeys={[source]}
        fallback={<PreviewError message="This diagram could not be drawn." />}
      >
        <Suspense fallback={<PreviewLoading label="Drawing diagram…" />}>
          <MermaidDiagram source={source} onExpand={setExpandedUrl} />
        </Suspense>
      </RenderErrorBoundary>
      {expandedUrl
        ? createPortal(
            <ExpandedImageDialog
              preview={{ images: [{ src: expandedUrl, name: "Mermaid diagram" }], index: 0 }}
              onClose={() => setExpandedUrl(null)}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
