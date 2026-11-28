/**
 * The security headers are served, the Content Security Policy is enforced, and
 * nothing a buyer does trips it.
 */
import type { Page } from "@playwright/test";
import { STUDIO, withoutNativeDetector } from "./door";
import { expect, test } from "./fixtures";

declare global {
  interface Window {
    reportCspViolation?: (violation: string) => Promise<void>;
  }
}

/**
 * Every policy violation on any page this test opens. Listens for the browser's
 * `securitypolicyviolation` events rather than console errors: a blocked call that the
 * page catches (a library probing for eval, say) is still a violation, but logs nothing.
 */
async function collectViolations(page: Page) {
  const violations: string[] = [];
  await page.exposeFunction("reportCspViolation", (violation: string) => {
    violations.push(violation);
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      void window.reportCspViolation?.(
        `${event.effectiveDirective} blocked ${event.blockedURI} in ${event.sourceFile}`,
      );
    });
  });
  return violations;
}

test(
  "security headers are served, and a whole purchase stays within the content security policy",
  { tag: "@both" },
  async ({ page, buyer }) => {
    const violations = await collectViolations(page);

    const response = await page.goto("/");
    const headers = response?.headers() ?? {};
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    // No third party is let in unless Razorpay is the provider (e2e/razorpay.spec.ts).
    expect(headers["content-security-policy"]).not.toContain("razorpay");
    expect(headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(headers["cross-origin-resource-policy"]).toBe("same-origin");
    // What the policy blocks is reported to the site's own /csp-report (SEC-03).
    expect(headers["content-security-policy"]).toContain("report-uri /csp-report");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains");
    expect(headers).not.toHaveProperty("x-powered-by");

    await buyer.goToPayment();
    await buyer.pay();
    await expect(buyer.ticketsHeading).toBeVisible({ timeout: 10_000 });
    await page.goto("/problems/sold-out");
    await expect(page.getByRole("heading", { name: "Not enough tickets left" })).toBeVisible();
    expect(violations).toEqual([]);

    // Enforced, not just declared: the browser itself refuses a connection to another
    // origin. (A failed fetch alone proves nothing — CORS or no network would fail it too.)
    const violatedDirective = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener(
            "securitypolicyviolation",
            (event) => {
              resolve(event.effectiveDirective);
            },
            { once: true },
          );
          void fetch("https://example.com", { mode: "no-cors" }).catch(() => undefined);
        }),
    );
    expect(violatedDirective).toBe("connect-src");
  },
);

test("the wallet, the door and the dashboard stay within their policies too", async ({ page, buyer, organiser }) => {
  // The door reads with its WebAssembly reader, as in Safari and Firefox: the one thing
  // only its own, looser policy allows.
  await withoutNativeDetector(page);
  const violations = await collectViolations(page);
  await page.goto("/");
  await buyer.goToPayment(1);
  await buyer.pay();
  await expect(buyer.ticketsHeading).toBeVisible({ timeout: 10_000 });

  await page.goto("/tickets");
  const code = page.getByRole("img", { name: "Code to scan at the door, for Guest 1" });
  const photo = { name: "ticket.png", mimeType: "image/png", buffer: await code.screenshot() };

  await page.goto("/scan");
  await page.getByLabel("Event at this door").selectOption({ label: STUDIO.name });
  const photoInput = page.getByLabel("Or scan a photo of a ticket");
  await expect(photoInput).toBeEnabled();
  await photoInput.setInputFiles(photo);
  await expect(page.getByRole("status", { name: "Last scan" })).toContainText("Admitted");

  // The dashboard: its live stream, its charts and the virtualised table.
  await organiser.signInAs(/Nandini Rao/);
  await expect(organiser.liveStatus).toHaveText("Live");
  await organiser.openOrders();
  await expect(page.getByRole("table")).toBeVisible();
  expect(violations).toEqual([]);
});

test(
  "the image optimiser is off: nothing uses it, so it isn't there to attack",
  { tag: "@both" },
  async ({ request }) => {
    expect((await request.get("/icons/icon-192.png")).status()).toBe(200);
    // GHSA-2464-fhr4-w9xw was in this endpoint. The app has no use for it.
    expect((await request.get("/_next/image?url=%2Ficons%2Ficon-192.png&w=64&q=75")).status()).toBe(404);
  },
);

test(
  "every kind of file says only this site's pages may load it (SEC-11)",
  { tag: "@both" },
  async ({ page, request }) => {
    // Cross-Origin-Resource-Policy: another site's page can't load these into itself (as an
    // image or a script, say), so their bytes never reach its process. The browser enforces
    // it; what's checked here is that each kind of response carries it. (A browser test of
    // the refusal can't run locally: Chromium's local-network rules refuse such a load to
    // localhost before the header is read.)
    await page.goto("/");
    const script = await page.locator('script[src^="/_next/static/"]').first().getAttribute("src");
    expect(script).not.toBeNull();
    for (const path of ["/", "/icons/icon-192.png", script ?? "", "/.well-known/security.txt"]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      expect(response.headers()["cross-origin-resource-policy"], path).toBe("same-origin");
    }
  },
);

test("security.txt says where to report a problem (SEC-04)", { tag: "@both" }, async ({ request }) => {
  const response = await request.get("/.well-known/security.txt");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
  expect(await response.text()).toContain("Contact: https://github.com/kzs2501/dresscircle/security/advisories/new");
});

test(
  "server mode's API takes writes only from the site's own pages, and nothing it answers is cached (SEC-01, SEC-02)",
  { tag: "@both" },
  async ({ request, databaseUrl }) => {
    test.skip(databaseUrl === null, "the sandbox's API runs in the browser, not here");
    const hold = { eventSlug: "lakeside-lights", items: [{ tierId: "llf-day", quantity: 1 }] };
    const crossSite = await request.post("/api/holds", {
      headers: { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" },
      data: hold,
    });
    expect(crossSite.status()).toBe(403);
    const asText = await request.post("/api/holds", {
      headers: { "Content-Type": "text/plain" },
      data: JSON.stringify(hold),
    });
    expect(asText.status()).toBe(422);
    const order = await request.get("/api/orders/ord_0000000000000000");
    expect(order.status()).toBe(404);
    expect(order.headers()["cache-control"]).toBe("no-store");
  },
);
