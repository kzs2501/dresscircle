// @vitest-environment node
/**
 * The files that hold secrets, or talk to a provider with them, are marked
 * `import "server-only"`: a build fails if any client file ever imports one, rather than
 * shipping its code (and a secret's name, or worse) to every browser. Next.js enforces the
 * mark; this keeps the mark from being dropped. Under Vitest it's an empty module.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("server-only files", () => {
  it.each([
    "src/backend/server.ts",
    "src/backend/server-config.ts",
    "src/backend/razorpay/client.ts",
    "src/app/ai/plan/groq.ts",
  ])("%s is marked server-only", (file) => {
    expect(readFileSync(file, "utf8")).toMatch(/^import "server-only";$/m);
  });
});
