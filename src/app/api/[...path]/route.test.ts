// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const handle = vi.fn<(request: Request) => Promise<Response>>();
vi.mock("@/lib/backend-mode", () => ({ isServerMode: true }));
vi.mock("@/backend/server", () => ({
  getServerApi: () => Promise.resolve({ handle, followUp: () => null }),
}));

const { POST, GET, DELETE } = await import("./route");

const SITE = "https://dresscircle-server.example";
const send = (
  method: "POST" | "GET" | "DELETE",
  path: string,
  { headers = {}, body }: { headers?: Record<string, string>; body?: string } = {},
) => {
  const request = new Request(`${SITE}${path}`, { method, headers, body: body ?? null });
  const route = method === "POST" ? POST : method === "GET" ? GET : DELETE;
  return route(request as never);
};
const json = { "Content-Type": "application/json" };
const hold = JSON.stringify({ eventSlug: "lakeside-lights", items: [{ tierId: "llf-day", quantity: 1 }] });

beforeEach(() => {
  handle.mockImplementation(() => Promise.resolve(Response.json({ ok: true }, { status: 201 })));
});
afterEach(() => {
  handle.mockReset();
});

describe("server mode's API takes writes only from this site's own pages (SEC-01)", () => {
  it.each([
    ["another site, by Sec-Fetch-Site", { ...json, "Sec-Fetch-Site": "cross-site" }],
    ["another site, by Origin", { ...json, Origin: "https://evil.example" }],
    ["a sibling site", { ...json, "Sec-Fetch-Site": "same-site" }],
  ])("refuses %s with 403", async (_, headers) => {
    const response = await send("POST", "/api/holds", { headers, body: hold });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "forbidden" });
    expect(handle).not.toHaveBeenCalled();
  });

  it.each([
    ["plain text", "text/plain"],
    ["a form", "application/x-www-form-urlencoded"],
    ["a multipart form", "multipart/form-data; boundary=x"],
  ])("refuses a body sent as %s with 422", async (_, type) => {
    const response = await send("POST", "/api/holds", { headers: { "Content-Type": type }, body: hold });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "invalid_request" });
    expect(handle).not.toHaveBeenCalled();
  });

  it("refuses a cross-site delete too", async () => {
    const response = await send("DELETE", "/api/session", { headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(response.status).toBe(403);
  });

  it("lets the site's own JSON request through", async () => {
    const response = await send("POST", "/api/holds", {
      headers: { ...json, "Sec-Fetch-Site": "same-origin", Origin: SITE },
      body: hold,
    });
    expect(response.status).toBe(201);
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("lets reads through from anywhere", async () => {
    const response = await send("GET", "/api/events", { headers: { "Sec-Fetch-Site": "cross-site" } });
    expect(response.status).toBe(201);
  });

  it.each(["/api/webhooks/razorpay", "/api/webhooks/payments", "/api/internal/deliver"])(
    "leaves %s to its own signature or secret: servers call it, not pages",
    async (path) => {
      const response = await send("POST", path, { headers: { "Content-Type": "text/plain" }, body: "{}" });
      expect(response.status).toBe(201);
      expect(handle).toHaveBeenCalledTimes(1);
    },
  );
});

describe("server mode's API answers are never cached (SEC-02)", () => {
  it("marks every answer no-store, an error too", async () => {
    handle.mockResolvedValueOnce(Response.json({ code: "not_found" }, { status: 404 }));
    const missing = await send("GET", "/api/orders/ord_x");
    expect(missing.headers.get("cache-control")).toBe("no-store");
    const created = await send("POST", "/api/orders", { headers: json, body: "{}" });
    expect(created.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps what a handler says itself", async () => {
    handle.mockResolvedValueOnce(
      new Response("{}", { status: 200, headers: { "Cache-Control": "public, max-age=60" } }),
    );
    const response = await send("GET", "/api/events");
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("marks the guard's own refusals no-store", async () => {
    const response = await send("POST", "/api/holds", { headers: { "Sec-Fetch-Site": "cross-site", ...json } });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
