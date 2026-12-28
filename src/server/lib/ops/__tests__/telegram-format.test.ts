import { describe, expect, it } from "vitest";
import {
  escapeTelegramHtml,
  splitTelegramHtmlMessage,
  stripTelegramHtml,
  TELEGRAM_MAX_MESSAGE_LENGTH,
} from "../telegram-format";

describe("telegram-format HTML helpers", () => {
  it("escapes dynamic HTML special characters exactly once", () => {
    expect(escapeTelegramHtml("A & B <tag> \"q\"")).toBe("A &amp; B &lt;tag&gt; \"q\"");
    expect(escapeTelegramHtml("Komik_Indo & Co")).toBe("Komik_Indo &amp; Co");
  });

  it("strips Telegram HTML tags for plain-text fallback and unescapes entities", () => {
    const html =
      "<b>Yomirra</b>\n<blockquote expandable><code>A &amp; B &lt;1&gt;</code></blockquote>";
    expect(stripTelegramHtml(html)).toBe("Yomirra\nA & B <1>");
  });

  it("keeps short valid HTML messages as a single chunk", () => {
    const msg = "<b>Header</b>\n\nBody text";
    expect(splitTelegramHtmlMessage(msg)).toEqual([msg]);
  });

  it("splits very long messages on section boundaries without breaking open tags", () => {
    const sections = Array.from(
      { length: 25 },
      (_, idx) =>
        `<b>Section ${idx + 1}</b>\n${"• Item detail line <code>abc &amp; def</code>\n".repeat(6).trim()}`,
    );
    const full = sections.join("\n\n");
    expect(full.length).toBeGreaterThan(TELEGRAM_MAX_MESSAGE_LENGTH);

    const chunks = splitTelegramHtmlMessage(full, 1200);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(1200);
      const opens = (chunk.match(/<b>/g) ?? []).length;
      const closes = (chunk.match(/<\/b>/g) ?? []).length;
      expect(opens).toBe(closes);
    }
    expect(stripTelegramHtml(chunks.join("\n\n"))).toContain("Section 25");
  });

  it("balances expandable blockquote tags when a long blockquote splits across chunks", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `• Source ${i + 1} · <code>OK</code>`);
    const html = `<b>Header</b>\n\n<blockquote expandable>${lines.join("\n")}</blockquote>`;
    const chunks = splitTelegramHtmlMessage(html, 500);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(500);
      const opens = (chunk.match(/<blockquote(?:\s+expandable)?>/g) ?? []).length;
      const closes = (chunk.match(/<\/blockquote>/g) ?? []).length;
      expect(opens).toBe(closes);
    }
  });
});
