export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;

/** Escapes dynamic text for Telegram Bot API HTML parse_mode exactly once. */
export function escapeTelegramHtml(value: string): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function unescapeTelegramHtml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
}

/** Strips Telegram HTML tags and unescapes entities for plain-text fallback. */
export function stripTelegramHtml(html: string): string {
  return unescapeTelegramHtml(html.replace(/<\/?[a-z][^>]*>/gi, ""));
}

const OPEN_TAG_PATTERN = /<(b|i|u|s|code|pre|blockquote)(?:\s+expandable)?\s*>|<\/(b|i|u|s|code|pre|blockquote)>/gi;

interface OpenTag {
  name: string;
  open: string;
}

function updateOpenTags(stack: OpenTag[], text: string): void {
  OPEN_TAG_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OPEN_TAG_PATTERN.exec(text)) !== null) {
    if (match[1]) {
      stack.push({ name: match[1].toLowerCase(), open: match[0] });
    } else if (match[2]) {
      const closing = match[2].toLowerCase();
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === closing) {
          stack.splice(i, 1);
          break;
        }
      }
    }
  }
}

function closeTags(stack: readonly OpenTag[]): string {
  return [...stack].reverse().map((tag) => `</${tag.name}>`).join("");
}

function openTags(stack: readonly OpenTag[]): string {
  return stack.map((tag) => tag.open).join("");
}

const ATOMIC_HTML_TOKEN = /<[^>]+>|&[a-zA-Z0-9#]+;|[^<&]+|[<&]/g;

function splitLongHtmlLine(line: string, maxLen: number): string[] {
  const safeMax = Math.max(16, maxLen);
  const tokens = line.match(ATOMIC_HTML_TOKEN) ?? [line];
  const parts: string[] = [];
  let buf = "";

  for (const token of tokens) {
    if (token.length > safeMax && !token.startsWith("<") && !token.startsWith("&")) {
      if (buf) {
        parts.push(buf);
        buf = "";
      }
      for (let i = 0; i < token.length; i += safeMax) {
        parts.push(token.slice(i, i + safeMax));
      }
      continue;
    }
    if (buf && buf.length + token.length > safeMax) {
      parts.push(buf);
      buf = token;
    } else {
      buf += token;
    }
  }

  if (buf) parts.push(buf);
  return parts;
}

function splitChunkUnits(html: string, maxLen: number): string[] {
  if (html.length <= maxLen) return [html];
  const segments = html.split("\n\n");
  const units: string[] = [];
  for (const segment of segments) {
    if (segment.length <= maxLen) {
      units.push(segment);
      continue;
    }
    const lines = segment.split("\n");
    for (const line of lines) {
      if (line.length <= maxLen) {
        units.push(line);
      } else {
        units.push(...splitLongHtmlLine(line, Math.max(16, maxLen - 64)));
      }
    }
  }
  return units;
}

/**
 * Splits a Telegram HTML message to respect the 4096-character limit on
 * section/line boundaries while keeping inline/blockquote tags balanced.
 */
export function splitTelegramHtmlMessage(
  html: string,
  maxLen = TELEGRAM_MAX_MESSAGE_LENGTH,
): string[] {
  const limit = Math.max(128, maxLen);
  if (html.length <= limit) return [html];

  const paragraphs = html.split("\n\n");
  const tokens: Array<{ text: string; sep: string }> = [];
  for (let p = 0; p < paragraphs.length; p++) {
    const para = paragraphs[p];
    const sep = p === 0 ? "" : "\n\n";
    if (para.length <= limit - 40) {
      tokens.push({ text: para, sep });
    } else {
      const lines = splitChunkUnits(para, limit - 80);
      for (let l = 0; l < lines.length; l++) {
        tokens.push({ text: lines[l], sep: l === 0 ? sep : "\n" });
      }
    }
  }

  const chunks: string[] = [];
  let current = "";
  const activeStack: OpenTag[] = [];

  for (const token of tokens) {
    const candidate = current ? `${current}${token.sep}${token.text}` : token.text;
    const trialStack = [...activeStack];
    updateOpenTags(trialStack, token.text);
    const closingSuffix = closeTags(trialStack);

    if (current && candidate.length + closingSuffix.length > limit) {
      chunks.push(`${current}${closeTags(activeStack)}`);
      const reopenPrefix = openTags(activeStack);
      current = `${reopenPrefix}${token.text}`;
      updateOpenTags(activeStack, token.text);
    } else {
      current = candidate;
      activeStack.length = 0;
      activeStack.push(...trialStack);
    }
  }

  if (current) {
    chunks.push(`${current}${closeTags(activeStack)}`);
  }

  return chunks;
}
