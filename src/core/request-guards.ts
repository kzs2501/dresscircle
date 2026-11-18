/**
 * Checks a server route makes before it acts on a request: whether it comes from one of
 * this site's own pages, whether its body is JSON, and its body read without ever holding
 * more than a limit. Shared by `/ai/plan` and server mode's API.
 */

/**
 * Whether the request comes from one of this site's own pages. A browser says where a
 * request comes from (`Sec-Fetch-Site`, `Origin`) and a page can't change it; a request
 * that says nothing isn't from a browser, and meets the per-client limits like any other.
 */
export function isFromThisSite(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const origin = request.headers.get("origin");
  return origin === null || origin === new URL(request.url).origin;
}

/**
 * A JSON body. A page on another site can send plain text or a form without asking the
 * browser first; JSON makes the browser ask, and this site never says yes.
 */
export const isJson = (request: Request) =>
  (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";

/** The body as text, or null once it passes `limit` bytes: a large body is never read whole. */
export async function readUpTo(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done: isDone, value } = await reader.read();
    if (isDone) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}
