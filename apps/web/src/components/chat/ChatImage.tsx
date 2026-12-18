import { useState, type ComponentProps } from "react";

import { LRUCache } from "../../lib/lruCache";

// Rows are virtualized. Remember dimensions, never image bytes, across unmounts.
const imageSizes = new LRUCache<{ width: number; height: number }>(512, 256 * 1024);

type ChatImageProps = Pick<
  ComponentProps<"img">,
  "className" | "loading" | "onClick" | "onError"
> & {
  src: string;
  alt: string;
  sizeKey: string | null;
  placeholderHeight: number;
};

export function ChatImage({
  sizeKey,
  placeholderHeight,
  src,
  alt,
  onError,
  ...props
}: ChatImageProps) {
  const [settledSrc, setSettledSrc] = useState<string | null>(null);
  const pending = settledSrc !== src;
  const size = pending && sizeKey ? imageSizes.get(sizeKey) : null;

  // The browser scales these hints to the current column width. Drop them on
  // load so a file replaced at the same path can adopt its new natural size.
  return (
    <img
      {...props}
      src={src}
      alt={alt}
      width={size?.width}
      height={size?.height}
      style={pending && !size ? { minHeight: placeholderHeight } : undefined}
      onLoad={({ currentTarget }) => {
        const { naturalWidth: width, naturalHeight: height } = currentTarget;
        if (sizeKey && width && height) {
          imageSizes.set(sizeKey, { width, height }, sizeKey.length * 2 + 16);
        }
        setSettledSrc(src);
      }}
      onError={(event) => {
        setSettledSrc(src);
        onError?.(event);
      }}
    />
  );
}
