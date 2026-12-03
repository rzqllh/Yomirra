type JsonBody = { ok: true; data: unknown } | { ok: false; status: 400 | 413 };

export async function readBoundedJson(request: Request, maxBytes: number): Promise<JsonBody> {
  const invalid = { ok: false, status: 400 } as const;
  const oversized = { ok: false, status: 413 } as const;
  if (Number(request.headers.get("content-length")) > maxBytes) {
    void request.body?.cancel().catch(() => {});
    return oversized;
  }

  const reader = request.body?.getReader();
  if (!reader) return invalid;
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => {});
        return oversized;
      }
      text += decoder.decode(value, { stream: true });
    }
    return { ok: true, data: JSON.parse(text + decoder.decode()) };
  } catch {
    return invalid;
  } finally {
    reader.releaseLock();
  }
}

export async function readBoundedText(
  response: Pick<Response, "headers" | "body">,
  maxBytes: number,
): Promise<string> {
  const rawLength = response.headers.get("content-length");
  if (rawLength !== null && rawLength.trim() !== "") {
    const declaredBytes = Number(rawLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Response body exceeds limit");
    }
  }

  const reader = response.body?.getReader();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Response body exceeds limit");
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export async function readBoundedResponseJson<T = unknown>(
  response: Pick<Response, "headers" | "body">,
  maxBytes: number,
): Promise<T> {
  const text = await readBoundedText(response, maxBytes);
  return JSON.parse(text) as T;
}
