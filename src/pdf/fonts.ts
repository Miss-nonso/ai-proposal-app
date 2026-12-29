import "server-only";
import path from "node:path";
import { Font } from "@react-pdf/renderer";

/**
 * Noto Sans is embedded in every PDF. It covers $, accented Latin names
 * (e.g. Yoruba, French, Portuguese) and combining marks. Files are traced into
 * the serverless bundle via outputFileTracingIncludes in next.config.ts.
 */
export const PDF_FONT_FAMILY = "NotoSans";

let registered = false;

export function registerPdfFonts() {
  if (registered) return;
  const dir = path.join(process.cwd(), "src", "pdf", "fonts");
  Font.register({
    family: PDF_FONT_FAMILY,
    fonts: [
      { src: path.join(dir, "NotoSans_400Regular.ttf"), fontWeight: 400 },
      { src: path.join(dir, "NotoSans_600SemiBold.ttf"), fontWeight: 600 },
      { src: path.join(dir, "NotoSans_700Bold.ttf"), fontWeight: 700 },
    ],
  });
  // Never hyphenate names or amounts.
  Font.registerHyphenationCallback((word) => [word]);
  registered = true;
}
