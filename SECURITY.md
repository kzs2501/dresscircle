# Security

## Reporting a vulnerability

Please report it privately: on GitHub, open this repository's **Security** tab and
choose **Report a vulnerability**. Please don't open a public issue. You'll hear back
within a week. Both sites say the same in `/.well-known/security.txt` (RFC 9116).

## What's in scope

Dress Circle is a demo with no real payments or accounts. Its public build runs its
backend in the visitor's own browser; built in server mode, it runs the same API on a
server, over Postgres ([ADR 018](docs/decisions/018-server-mode.md)). The reports that
matter most are anything that runs script in another visitor's page, lets one client
harm a sale or another buyer in server mode, weakens the security headers
([ADR 009](docs/decisions/009-security-headers.md)), or exposes the CI pipeline.

## Threat model

What an attacker could want here, and what stands in the way. Reviewed on 2026-10-24;
the review's findings and fixes are in the commits from `fix(deps): next 16.4.3` to
`docs(security)`.

**What's worth protecting**

- **The sale:** tickets and seats can't be oversold, held hostage or bought without
  paying.
- **Buyers' data:** names, emails and the last four digits of a card. Full card numbers
  and CVCs are never stored, logged or hashed without a key.
- **Tickets:** a ticket can't be forged or changed, and a refunded one stops working at
  the door.
- **The pipeline:** CI and its dependencies can't be used to ship something else.

**Two ways it runs.** In the sandbox, the backend runs in the visitor's own browser, so
the only person a server-side flaw could harm is the visitor themselves. In server
mode, `/api/*` is a real server on Postgres, and everything below applies.

**What stands in the way**

| Threat                                              | Defence                                                                                                                                                                                                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overselling under concurrency                       | Conditional updates and a unique index in Postgres ([ADR 018](docs/decisions/018-server-mode.md))                                                                                                                                                                               |
| Holding every ticket (scalping)                     | A per-client rate limit on reserving, in Postgres, keyed by the IP a trusted proxy reports                                                                                                                                                                                      |
| Paying twice, or replaying a payment                | Idempotency-Keys, claimed before the work and owned by their claim; the request compared by an HMAC without the CVC                                                                                                                                                             |
| Card data on this server                            | None: with Razorpay, cards are typed into Razorpay's own frame; the simulated provider's card form is the sandbox's and the simulated server's                                                                                                                                  |
| Forged or replayed Razorpay payments                | Checkout's result is checked against its signature, then against Razorpay itself; a webhook is checked over its raw body, and acted on once by its event id                                                                                                                     |
| Keeping money that can't become tickets             | Every capture that can't is refunded through Razorpay's API, from an outbox that retries and never refunds twice                                                                                                                                                                |
| Forged or replayed webhooks                         | HMAC-SHA256 over the raw body, a five-minute tolerance, a constant-time compare, and each event acted on once                                                                                                                                                                   |
| Changing the price                                  | Prices are worked out on the server from the catalogue; quantities, attendees and add-ons are checked against the hold                                                                                                                                                          |
| Forged tickets                                      | Ed25519 signatures, checked at the door with public keys only; a production door never trusts the demo key; ticket codes from the cryptographic generator                                                                                                                       |
| Refunded tickets                                    | Voided where they're refunded (the organisers' dashboard, sandbox only for now), and refused at doors that have synced the event's list                                                                                                                                         |
| Script in someone else's page                       | React escapes text, and nothing renders HTML from data; the CSP loads scripts from this site only (inline ones are allowed, as below), and what it blocks is reported to `/csp-report` and logged                                                                               |
| Clickjacking, sniffing, leaky referrers             | `frame-ancestors 'none'`, `nosniff`, `strict-origin-when-cross-origin`, HSTS; `Cross-Origin-Resource-Policy: same-origin`, so another site's page can't load these files into itself                                                                                            |
| Exhausting the server                               | 64 KB bodies, cut off as they arrive; bounded lengths and counts; Next's image optimiser off (on Vercel, the platform's own resizer answers instead, for this site's images only: no SVGs, no other sites)                                                                      |
| Leaking data through errors                         | Problems say what went wrong in general; logs name the query that failed, never its values                                                                                                                                                                                      |
| A poisoned offline cache                            | The service worker caches only this site's content-hashed files, and only successful answers                                                                                                                                                                                    |
| The supply chain                                    | Locked dependencies, a production audit in CI, actions pinned by commit and Playwright's image by digest, workflows with least privilege that keep no token after checkout and pass values to commands only through `env`, Dependabot waiting days before a new release, CodeQL |
| A secret's code bundled for the browser             | The files that hold secrets start with `import "server-only"`, and a build that bundles one for a client fails                                                                                                                                                                  |
| Another site's pages writing through their visitors | Writes to `/api` come only from this site's own pages: JSON, and `Sec-Fetch-Site` and `Origin` this site's (403 otherwise); webhooks and the scheduled delivery keep their own signatures                                                                                       |
| Buyers' data kept by a cache                        | Every API answer is `Cache-Control: no-store`                                                                                                                                                                                                                                   |

**Accepted, on purpose**

- **Inline scripts are allowed** (`'unsafe-inline'`): nonces would make every page render
  on demand ([ADR 009](docs/decisions/009-security-headers.md)). It matters only if
  something injects HTML, and nothing renders HTML from data.
- **An order's id is its key:** whoever has an order's link can see it, as with most
  ticket links. Ids carry 60 random bits.
- **The simulated 3-D Secure check** can be approved by whoever holds the payment's id.
  It stands in for the bank's page, in the sandbox; with Razorpay, the check runs at the
  card's issuer.
- **A Razorpay build lets Razorpay's origins in** to its content security policy, on every
  page, since the checkout is reached without a document load. They serve only
  Razorpay's code, which loads when a buyer presses Pay ([ADR 020](docs/decisions/020-razorpay-test-mode.md)).
- **Razorpay's webhooks carry no timestamp,** so a replay can't be refused for its age; it
  finds its event recorded, or its payment settled, and changes nothing.
- **The sandbox's organiser sign-in** keeps its token where scripts can read it, and is a
  demo account in the visitor's own browser.
- **The demo ticket key is public,** so anyone can sign tickets the sandbox's door accepts.
  That's the honest limit of a backend in the browser; a server signs with its own key.
- **Without a trusted proxy,** the server can't tell clients apart and doesn't rate-limit
  reserving; it says so when it starts.
- **AI search's rate limit is per server instance** (`/ai/plan`, [ADR 025](docs/decisions/025-the-ai-fills-in-a-form.md)):
  instances count separately, and the real ceiling is the free tier's daily quota.
  Draining it costs nothing; visitors get the search read by rules until it resets. Only
  the site's own pages may ask (a JSON body from this origin), so another site can't make
  its visitors' browsers spend it. The route can't be used as a model of one's own: it builds its task on the server, takes
  only a request's text, and answers only with choices from the catalogue's lists, so a
  request with instructions in it can't do anything.
- **`/csp-report` takes a report from anyone,** as a report endpoint must. A report shows
  no more than a page, a directive and what was blocked; the route logs that in one line
  and keeps nothing, takes 8 KB a request and 30 requests a minute a client (per
  instance), drops reports about any other site, and drops one written in a shape no
  browser writes, so it can't forge a log line. The policy names `report-uri` alone:
  a browser that also sees `report-to` ignores `report-uri`, and headless Chromium was
  never seen to deliver a `report-to` report, so that path couldn't be checked.
- **The assistant can't refund** ([ADR 027](docs/decisions/027-actions-the-organiser-confirms.md)): a
  request to refund only fills in a form. An owner reviews the exact orders and confirms,
  and each refund goes through the single refund's endpoint, with its permission check
  and idempotency key, so the confirmation is the boundary in the page and the API's
  checks are unchanged.

## Dependencies

- **What ships has no known vulnerabilities.** CI audits the production dependencies on
  every change (`scripts/audit-production.mjs`) and fails on any high or critical
  advisory, and Dependabot proposes updates weekly. An advisory that can't apply here,
  and has no fix yet, is listed in the script with the reason and when to remove it:
  none today.
- **Development tools are patched where a fix exists.** `overrides` in `package.json`
  pins patched versions deep in the Lighthouse CI chain (`basic-ftp`, `tmp`, `uuid`), a
  current `esbuild` under `drizzle-kit`'s config loader, and glob 14 under Storybook's
  docgen plugin, where the tools that use them haven't caught up yet.
- **A new release waits before Dependabot proposes it:** three days, a week for a major or
  an action. A hijacked release is usually pulled within days; security updates don't
  wait.
- **No advisory is open** (28 November 2026): `npm audit` reports nothing, development
  tools included.
