import { after, type NextRequest } from "next/server";
import { isFromThisSite, isJson } from "@/core/request-guards";
import { PROBLEM_CATALOG, PROBLEM_CONTENT_TYPE, problemTypeFor } from "@/contract/problems";
import { isServerMode } from "@/lib/backend-mode";

/**
 * The API, in server mode: every `/api/*` request, answered by the same handlers the
 * sandbox runs in the browser, over Postgres. In the default build the sandbox's
 * service worker answers these before they leave the page, so this only says so.
 */
export const dynamic = "force-dynamic";

/** Methods that only read: anyone may send them, from anywhere. */
const READS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Called by servers, not pages, and checked by their own signature or secret. */
const SERVER_TO_SERVER = ["/api/webhooks/", "/api/internal/"];

function refusal(request: Request, code: "forbidden" | "invalid_request", detail: string) {
  const { status, title } = PROBLEM_CATALOG[code];
  return Response.json(
    { type: problemTypeFor(code, request.url), title, status, detail, instance: request.url, code },
    { status, headers: { "Content-Type": PROBLEM_CONTENT_TYPE, "Cache-Control": "no-store" } },
  );
}

/**
 * A write must come from this site's own pages, as JSON (SEC-01). Otherwise a page on
 * another site could make its visitors' browsers hold tickets: a form or plain text needs
 * no permission to be sent, and each visitor brings an address of its own, past the
 * per-client limit. Webhooks and the scheduled delivery are left to their signatures.
 */
function guardWrite(request: Request): Response | null {
  if (READS.has(request.method)) return null;
  const { pathname } = new URL(request.url);
  if (SERVER_TO_SERVER.some((prefix) => pathname.startsWith(prefix))) return null;
  if (!isFromThisSite(request))
    return refusal(request, "forbidden", "Only this site’s own pages may change things here.");
  if (!isJson(request)) return refusal(request, "invalid_request", "Send the request as JSON.");
  return null;
}

/**
 * Nothing the API answers is kept by a browser's or a shared cache (SEC-02): orders carry
 * buyers' names and emails. A handler that says otherwise is left as it is.
 */
function uncached(response: Response): Response {
  if (response.headers.has("Cache-Control")) return response;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function handle(request: NextRequest): Promise<Response> {
  if (!isServerMode) {
    // The sandbox's API runs in the browser's service worker. A request gets here when
    // that worker isn't answering it (the browser stopped it, and it restarted without
    // knowing the page): said as a problem the page recovers from, by starting it again.
    const { status, title } = PROBLEM_CATALOG.backend_restarting;
    return Response.json(
      {
        type: new URL("/problems/backend-restarting", request.url).href,
        title,
        status,
        detail: "The sandbox’s backend wasn’t answering in this browser. The page starts it again.",
        instance: request.url,
        code: "backend_restarting",
      },
      { status, headers: { "Content-Type": PROBLEM_CONTENT_TYPE, "Cache-Control": "no-store" } },
    );
  }
  const refused = guardWrite(request);
  if (refused) return refused;
  // Loaded only in server mode, so the sandbox's build never touches a database.
  const { getServerApi } = await import("@/backend/server");
  let api: Awaited<ReturnType<typeof getServerApi>>;
  try {
    api = await getServerApi();
  } catch (error) {
    // Misconfigured, or the database is out of reach: logged, and said as a problem.
    console.error("[server] Couldn't start the server API", error);
    return Response.json(
      { title: "Busy for a moment", status: 503, detail: "The server is starting up or unwell. Try again soon." },
      { status: 503, headers: { "Content-Type": "application/problem+json", "Retry-After": "5" } },
    );
  }
  const response = await api.handle(request);
  const followUp = api.followUp(request, response);
  if (followUp) after(followUp);
  return uncached(response);
}

export { handle as DELETE, handle as GET, handle as PATCH, handle as POST, handle as PUT };
