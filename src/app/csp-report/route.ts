/**
 * Content Security Policy reports (SEC-03): the browser's word on what the policy
 * blocked, for Dress Circle's two sites and, from another origin, the portfolio. Anyone
 * can send a report, so one is taken for no more than it shows: which directive blocked
 * what, on which page of which site. Each is logged in one line (the site, the page's path
 * without its query, the directive, and the blocked address's host or the browser's
 * keyword for it) and nothing is kept.
 *
 * - Both formats: `report-uri`'s `application/csp-report`, and the `report-to` batches of
 *   `application/reports+json`, ten reports a request at most.
 * - 8 KB a request, read without ever holding more; 30 requests a minute from a client,
 *   counted in this instance's memory.
 * - A report about another site is answered and dropped. So is one whose directive or
 *   keyword isn't the shape a browser writes, so a sender can't forge a log line.
 * - The portfolio's pages may send here from their origin; no other site's may.
 */
import { clientIpHeaderFrom, clientKeyOf } from "@/core/client-key";
import { readUpTo } from "@/core/request-guards";
import { createSlidingWindowStore, type RateLimit } from "@/core/sliding-window";
import { PROBLEM_CATALOG, PROBLEM_CONTENT_TYPE, problemTypeFor, type ProblemCode } from "@/contract/problems";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 8_192;
const MAX_REPORTS_PER_REQUEST = 10;
const PER_MINUTE: RateLimit = { limit: 30, windowMs: 60_000 };
const perMinute = createSlidingWindowStore(Date.now);

/** The portfolio, whose pages send their reports here from another origin. */
export const PORTFOLIO_ORIGIN = "https://kshitizsonakiya.vercel.app";
/** The sites whose reports are kept, besides the one this runs on (which covers local runs). */
const SITES = new Set(["dresscircle.vercel.app", "dresscircle-server.vercel.app", "kshitizsonakiya.vercel.app"]);
const REPORT_TYPES = new Set(["application/csp-report", "application/reports+json", "application/json"]);
/** A directive's name, or a browser's keyword for what isn't an address: inline, eval, data… */
const WORD = /^[a-z][a-z-]{0,39}$/;
const MAX_PATH_LENGTH = 200;

interface Violation {
  document: string;
  directive: string;
  blocked: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The violations a body holds, in either format; null if it's neither. */
function violationsIn(json: unknown): Violation[] | null {
  if (Array.isArray(json)) {
    return json.flatMap((entry) =>
      isRecord(entry) && entry["type"] === "csp-violation" && isRecord(entry["body"])
        ? [
            {
              document: text(entry["body"]["documentURL"]),
              directive: text(entry["body"]["effectiveDirective"]),
              blocked: text(entry["body"]["blockedURL"]),
            },
          ]
        : [],
    );
  }
  if (isRecord(json) && isRecord(json["csp-report"])) {
    const report = json["csp-report"];
    // Older browsers send only the directive as written, sources and all: "script-src 'self'".
    const directive = text(report["effective-directive"]) || (text(report["violated-directive"]).split(" ")[0] ?? "");
    return [{ document: text(report["document-uri"]), directive, blocked: text(report["blocked-uri"]) }];
  }
  return null;
}

/** What was blocked, safe to log: an address's host, or the browser's keyword. Null if it's neither. */
function blockedName(blocked: string) {
  if (blocked === "") return "(unnamed)";
  try {
    const url = new URL(blocked);
    if (["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return url.host;
    const scheme = url.protocol.slice(0, -1);
    return WORD.test(scheme) ? scheme : null;
  } catch {
    return WORD.test(blocked) ? blocked : null;
  }
}

/** The log line for a violation, or null if it's about another site or isn't what a browser writes. */
function lineFor({ document, directive, blocked }: Violation, ownHost: string) {
  let page: URL;
  try {
    page = new URL(document);
  } catch {
    return null;
  }
  if (!SITES.has(page.host) && page.host !== ownHost) return null;
  const what = blockedName(blocked);
  if (!WORD.test(directive) || what === null) return null;
  return `[csp] ${page.host}${page.pathname.slice(0, MAX_PATH_LENGTH)}: ${directive} blocked ${what}`;
}

/** The portfolio's pages may read the answer; every answer varies by who asks. */
const corsFor = (request: Request): Record<string, string> =>
  request.headers.get("origin") === PORTFOLIO_ORIGIN
    ? { "Access-Control-Allow-Origin": PORTFOLIO_ORIGIN, Vary: "Origin" }
    : { Vary: "Origin" };

function problem(
  request: Request,
  code: Extract<ProblemCode, "invalid_request" | "payload_too_large" | "rate_limited">,
  detail: string,
  retryAfterSeconds?: number,
) {
  const { status, title } = PROBLEM_CATALOG[code];
  return Response.json(
    { type: problemTypeFor(code, request.url), title, status, detail, instance: request.url, code },
    {
      status,
      headers: {
        ...corsFor(request),
        "Content-Type": PROBLEM_CONTENT_TYPE,
        "Cache-Control": "no-store",
        ...(retryAfterSeconds === undefined ? {} : { "Retry-After": String(retryAfterSeconds) }),
      },
    },
  );
}

export async function POST(request: Request): Promise<Response> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!REPORT_TYPES.has(type)) {
    return problem(request, "invalid_request", "Send a report as application/csp-report or application/reports+json.");
  }
  const decision = perMinute.take(clientKeyOf(request, clientIpHeaderFrom(process.env)) ?? "unknown", PER_MINUTE);
  if (!decision.isAllowed) {
    return problem(
      request,
      "rate_limited",
      "This client has sent many reports in a short time.",
      Math.ceil(decision.retryAfterMs / 1000),
    );
  }
  const raw = await readUpTo(request, MAX_BODY_BYTES);
  if (raw === null) return problem(request, "payload_too_large", "A report is 8 KB at most.");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return problem(request, "invalid_request", "The report isn’t JSON.");
  }
  const violations = violationsIn(json);
  if (violations === null) return problem(request, "invalid_request", "That isn’t a CSP report.");
  const ownHost = new URL(request.url).host;
  for (const violation of violations.slice(0, MAX_REPORTS_PER_REQUEST)) {
    const line = lineFor(violation, ownHost);
    if (line !== null) console.warn(line);
  }
  return new Response(null, { status: 204, headers: corsFor(request) });
}

/** A report from the portfolio is a cross-origin POST with a JSON type, so its browser asks first. */
export function OPTIONS(request: Request): Response {
  if (request.headers.get("origin") !== PORTFOLIO_ORIGIN) {
    return new Response(null, { status: 403, headers: { Vary: "Origin" } });
  }
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": PORTFOLIO_ORIGIN,
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    },
  });
}
