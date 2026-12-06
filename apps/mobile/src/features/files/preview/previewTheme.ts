import { useMemo } from "react";
import { Platform } from "react-native";

import { useThemeColor } from "../../../lib/useThemeColor";

export const MONO_FONT = Platform.select({ ios: "Menlo", default: "monospace" });
export const BODY_FONT = "DMSans_400Regular";
export const MEDIUM_FONT = "DMSans_500Medium";
export const BOLD_FONT = "DMSans_700Bold";

export interface PreviewColors {
  readonly foreground: string;
  readonly muted: string;
  readonly border: string;
  readonly subtle: string;
  readonly card: string;
  readonly cardAlt: string;
  readonly sheet: string;
  readonly link: string;
  readonly codeBackground: string;
  readonly danger: string;
  readonly dangerForeground: string;
  readonly icon: string;
}

/**
 * Theme colours as plain strings, read once per preview. Grids and long
 * documents style thousands of cells with these instead of class names.
 */
export function usePreviewColors(): PreviewColors {
  const foreground = String(useThemeColor("--color-foreground"));
  const muted = String(useThemeColor("--color-foreground-muted"));
  const border = String(useThemeColor("--color-border"));
  const subtle = String(useThemeColor("--color-subtle"));
  const card = String(useThemeColor("--color-card"));
  const cardAlt = String(useThemeColor("--color-card-alt"));
  const sheet = String(useThemeColor("--color-sheet"));
  const link = String(useThemeColor("--color-md-link"));
  const codeBackground = String(useThemeColor("--color-md-code-bg"));
  const danger = String(useThemeColor("--color-danger"));
  const dangerForeground = String(useThemeColor("--color-danger-foreground"));
  const icon = String(useThemeColor("--color-icon"));
  return useMemo(
    () => ({
      foreground,
      muted,
      border,
      subtle,
      card,
      cardAlt,
      sheet,
      link,
      codeBackground,
      danger,
      dangerForeground,
      icon,
    }),
    [
      foreground,
      muted,
      border,
      subtle,
      card,
      cardAlt,
      sheet,
      link,
      codeBackground,
      danger,
      dangerForeground,
      icon,
    ],
  );
}
