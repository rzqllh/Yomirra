export const MAX_IMAGE_SIZE = 15 * 1024 * 1024;

// The probe and the reader must send the same request to the image provider.
export function readerImageHeaders(referer?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
  };
  if (referer) {
    const url = new URL(referer);
    if (url.protocol === "https:" && !url.username && !url.password) {
      headers.Referer = referer;
      headers.Origin = url.origin;
    }
  }
  return headers;
}
