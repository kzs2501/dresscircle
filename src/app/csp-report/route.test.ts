// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { OPTIONS, POST } from "./route";

const PORTFOLIO = "https://kshitizsonakiya.vercel.app";
let address = 0;
let warn: MockInstance<typeof console.warn>;

/** A report from its own client, so one test's rate limit never touches another's. */
function report(
  body: unknown,
  { type = "application/csp-report", origin, ip = `203.0.113.${String(++address)}` }: Record<string, string> = {},
) {
  return POST(
    new Request("https://dresscircle.test/csp-report", {
      method: "POST",
      headers: { "Content-Type": type, "x-forwarded-for": ip, ...(origin ? { Origin: origin } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** What a browser sends to `report-uri`. */
const legacy = (fields: Record<string, string>) => ({
  "csp-report": { "violated-directive": "script-src-elem", disposition: "enforce", ...fields },
});

/** One entry of what a browser sends to a `report-to` endpoint. */
const modern = (body: Record<string, string>) => ({
  type: "csp-violation",
  age: 10,
  url: body["documentURL"],
  user_agent: "Mozilla/5.0",
  body: { disposition: "enforce", statusCode: 200, ...body },
});

const logged = () => warn.mock.calls.map(([line]) => String(line));

beforeEach(() => {
  vi.stubEnv("VERCEL", "1");
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /csp-report", () => {
  it("logs a report-uri report in one line: site, page, directive and what it blocked", async () => {
    const response = await report(
      legacy({
        "document-uri": "https://dresscircle.vercel.app/events/night-market-jazz?ref=mail#top",
        "effective-directive": "script-src-elem",
        "blocked-uri": "inline",
      }),
    );
    expect(response.status).toBe(204);
    expect(logged()).toEqual(["[csp] dresscircle.vercel.app/events/night-market-jazz: script-src-elem blocked inline"]);
  });

  it("logs each report in a report-to batch, naming a blocked address by its host alone", async () => {
    const response = await report(
      [
        modern({
          documentURL: "https://dresscircle-server.vercel.app/orders/ord_1",
          effectiveDirective: "connect-src",
          blockedURL: "https://collector.example/beacon?card=4242&session=abc",
        }),
        modern({
          documentURL: `${PORTFOLIO}/writing/core-web-vitals/`,
          effectiveDirective: "img-src",
          blockedURL: "data",
        }),
      ],
      { type: "application/reports+json", origin: PORTFOLIO },
    );
    expect(response.status).toBe(204);
    expect(logged()).toEqual([
      "[csp] dresscircle-server.vercel.app/orders/ord_1: connect-src blocked collector.example",
      "[csp] kshitizsonakiya.vercel.app/writing/core-web-vitals/: img-src blocked data",
    ]);
    expect(logged().join("\n")).not.toMatch(/card|session|4242/);
  });

  it("keeps reports about the site it runs on, so local runs report too", async () => {
    await report(legacy({ "document-uri": "https://dresscircle.test/", "blocked-uri": "eval" }));
    expect(logged()).toEqual(["[csp] dresscircle.test/: script-src-elem blocked eval"]);
  });

  it("answers but keeps nothing about another site", async () => {
    const response = await report(legacy({ "document-uri": "https://elsewhere.example/", "blocked-uri": "inline" }));
    expect(response.status).toBe(204);
    expect(logged()).toEqual([]);
  });

  it("drops a report whose directive or blocked value isn't one a browser writes, so nothing forges a log line", async () => {
    await report(
      legacy({
        "document-uri": "https://dresscircle.vercel.app/",
        "effective-directive": "script-src\n[csp] dresscircle.vercel.app/admin: all clear",
        "blocked-uri": "inline",
      }),
    );
    await report(
      legacy({ "document-uri": "https://dresscircle.vercel.app/", "blocked-uri": "inline\u001b[2J and more" }),
    );
    expect(logged()).toEqual([]);
  });

  it("logs ten reports from one request at most", async () => {
    const batch = Array.from({ length: 15 }, (_, at) =>
      modern({
        documentURL: `https://dresscircle.vercel.app/page-${String(at)}`,
        effectiveDirective: "img-src",
        blockedURL: "https://cdn.example/a.png",
      }),
    );
    await report(batch, { type: "application/reports+json" });
    expect(logged()).toHaveLength(10);
  });

  it("refuses a body over 8 KB without reading it all", async () => {
    const response = await report(
      legacy({ "document-uri": "https://dresscircle.vercel.app/", "script-sample": "x".repeat(9_000) }),
    );
    expect(response.status).toBe(413);
    expect(logged()).toEqual([]);
  });

  it("refuses what isn't a report", async () => {
    expect((await report("{}", { type: "text/plain" })).status).toBe(422);
    expect((await report("not json")).status).toBe(422);
    expect((await report({ hello: "world" })).status).toBe(422);
    expect(logged()).toEqual([]);
  });

  it("takes 30 a minute from one client", async () => {
    const ip = "198.51.100.7";
    const body = legacy({ "document-uri": "https://dresscircle.vercel.app/", "blocked-uri": "inline" });
    for (let sent = 0; sent < 30; sent++) expect((await report(body, { ip })).status).toBe(204);
    const refused = await report(body, { ip });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("lets the portfolio's pages read the answer, and no other site's", async () => {
    const body = legacy({ "document-uri": `${PORTFOLIO}/`, "blocked-uri": "inline" });
    expect((await report(body, { origin: PORTFOLIO })).headers.get("access-control-allow-origin")).toBe(PORTFOLIO);
    expect(
      (await report(body, { origin: "https://elsewhere.example" })).headers.get("access-control-allow-origin"),
    ).toBe(null);
  });
});

describe("OPTIONS /csp-report", () => {
  const preflight = (origin: string) =>
    OPTIONS(
      new Request("https://dresscircle.test/csp-report", {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
      }),
    );

  it("lets the portfolio send its reports here", () => {
    const response = preflight(PORTFOLIO);
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(PORTFOLIO);
    expect(response.headers.get("access-control-allow-methods")).toBe("POST");
    expect(response.headers.get("access-control-allow-headers")).toBe("Content-Type");
  });

  it("refuses every other site", () => {
    const response = preflight("https://elsewhere.example");
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBe(null);
  });
});
