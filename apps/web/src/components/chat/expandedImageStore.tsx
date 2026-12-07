import { useEffect } from "react";
import { useLocation } from "@tanstack/react-router";
import { create } from "zustand";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

/**
 * One app-wide image viewer. Pictures inside chat markdown are re-created whenever
 * the message re-renders (a clock tick, a skills refresh, streaming), so a viewer
 * owned by the picture itself closed at random. Holding it here keeps it open
 * until the user closes it.
 */
interface ExpandedImageStore {
  preview: ExpandedImagePreview | null;
  open: (preview: ExpandedImagePreview) => void;
  close: () => void;
}

export const useExpandedImageStore = create<ExpandedImageStore>((set) => ({
  preview: null,
  open: (preview) => set({ preview }),
  close: () => set({ preview: null }),
}));

export function openExpandedImage(preview: ExpandedImagePreview): void {
  useExpandedImageStore.getState().open(preview);
}

export function ExpandedImageHost() {
  const preview = useExpandedImageStore((state) => state.preview);
  const close = useExpandedImageStore((state) => state.close);
  const pathname = useLocation({ select: (location) => location.pathname });
  useEffect(() => {
    useExpandedImageStore.getState().close();
  }, [pathname]);
  if (!preview) return null;
  return <ExpandedImageDialog preview={preview} onClose={close} />;
}
