import localFont from "next/font/local";

// Self-hosted Span faces through next/font: preloaded, hashed and paired with metric-adjusted
// fallbacks, so swapping in the real face does not reflow text (no layout shift on slow networks).
export const heading = localFont({
  src: "../../node_modules/@fontsource/manrope/files/manrope-latin-800-normal.woff2",
  weight: "800",
  variable: "--eb-font-heading",
  adjustFontFallback: "Arial",
});
export const body = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/source-sans-3/files/source-sans-3-latin-400-normal.woff2",
      weight: "400",
    },
    {
      path: "../../node_modules/@fontsource/source-sans-3/files/source-sans-3-latin-600-normal.woff2",
      weight: "600",
    },
  ],
  variable: "--eb-font-body",
  adjustFontFallback: "Arial",
});
export const data = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
      weight: "400",
    },
    {
      path: "../../node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2",
      weight: "500",
    },
  ],
  variable: "--eb-font-data",
  adjustFontFallback: false,
  preload: false,
});
export const arabic = localFont({
  src: "../../node_modules/@fontsource/noto-sans-arabic/files/noto-sans-arabic-arabic-400-normal.woff2",
  weight: "400",
  variable: "--eb-font-arabic",
  adjustFontFallback: "Arial",
  preload: false,
});
export const fontVariables = [heading, body, data, arabic]
  .map((f) => f.variable)
  .join(" ");
