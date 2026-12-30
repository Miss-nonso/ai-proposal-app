/**
 * The plain-text format salespeople edit sections in:
 *   - a blank line separates paragraphs
 *   - lines starting with "- " (or "• ", "* ") form a bulleted list
 *   - **bold** is the only inline formatting
 * Anything else (headings, links, HTML) is removed by sanitizeInline.
 */
import { sanitizeInline } from "@/lib/ai/checks";
import type { Block } from "@/lib/ai/schemas";

export const MAX_BLOCKS = 8;
export const MAX_ITEMS = 15;
export const MAX_TEXT = 2500;

export function blocksToText(blocks: Block[]): string {
  return blocks
    .map((b) => (b.type === "paragraph" ? b.text : b.items.map((i) => `- ${i}`).join("\n")))
    .join("\n\n");
}

const BULLET = /^\s*(?:[-•*]|\d+[.)])\s+/;

export type ParseResult = { blocks: Block[]; problems: string[]; changed: boolean };

/** Parses edited text into blocks; reports what doesn't fit rather than silently dropping it. */
export function textToBlocks(input: string): ParseResult {
  const problems: string[] = [];
  let changed = false;
  const blocks: Block[] = [];
  const chunks = input.replace(/\r\n?/g, "\n").split(/\n\s*\n/);

  for (const chunk of chunks) {
    const lines = chunk.split("\n").filter((l) => l.trim());
    if (!lines.length) continue;
    let para: string[] = [];
    let items: string[] = [];
    const flushPara = () => {
      if (!para.length) return;
      // Clean line by line, so a heading line drops only itself, not the paragraph.
      const cleaned = para.map((l) => sanitizeInline(l));
      changed ||= cleaned.some((r) => r.changed);
      const text = cleaned
        .map((r) => r.text)
        .filter(Boolean)
        .join(" ");
      if (text) blocks.push({ type: "paragraph", text });
      para = [];
    };
    const flushItems = () => {
      if (!items.length) return;
      blocks.push({ type: "bullets", items });
      items = [];
    };
    for (const line of lines) {
      if (BULLET.test(line)) {
        flushPara();
        const r = sanitizeInline(line.replace(BULLET, ""));
        changed ||= r.changed;
        if (r.text) items.push(r.text);
      } else {
        flushItems();
        para.push(line.trim());
      }
    }
    flushPara();
    flushItems();
  }

  if (!blocks.length) problems.push("The section is empty. Write some text, or regenerate it.");
  if (blocks.length > MAX_BLOCKS) problems.push(`A section can have at most ${MAX_BLOCKS} paragraphs or lists (this has ${blocks.length}).`);
  for (const b of blocks) {
    if (b.type === "bullets" && b.items.length > MAX_ITEMS) problems.push(`A list can have at most ${MAX_ITEMS} items.`);
    const texts = b.type === "paragraph" ? [b.text] : b.items;
    if (texts.some((t) => t.length > MAX_TEXT)) problems.push(`A paragraph or list item is longer than ${MAX_TEXT.toLocaleString("en-US")} characters.`);
  }
  return { blocks, problems: [...new Set(problems)], changed };
}
