// @vitest-environment node
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { secureRandom, seededRandom } from "./random";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("seededRandom", () => {
  it("gives the same numbers for the same seed", () => {
    const first = seededRandom(7);
    const second = seededRandom(7);
    expect([first(), first(), first()]).toEqual([second(), second(), second()]);
  });
});

describe("secureRandom", () => {
  it("draws from the platform's cryptographic generator", () => {
    const draw = vi.spyOn(crypto, "getRandomValues");
    secureRandom();
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("gives numbers in [0, 1), the range Math.random has", () => {
    // The largest number the generator can give is the edge of the range.
    vi.spyOn(crypto, "getRandomValues").mockImplementationOnce((array) => {
      if (array instanceof Uint32Array) array[0] = 0xffff_ffff;
      return array;
    });
    expect(secureRandom()).toBeLessThan(1);
    for (let draw = 0; draw < 1_000; draw++) {
      const value = secureRandom();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe("the backend's runtimes", () => {
  // A ticket's code is its proof of entry. Math.random's next numbers can be worked out
  // from a few it gave before, so codes could be guessed from tickets someone already has.
  it.each(["src/backend/runtime/sandbox.ts", "src/backend/server.ts"])(
    "%s draws ticket codes from secureRandom, not Math.random",
    (file) => {
      const source = readFileSync(file, "utf8");
      expect(source).toMatch(/\brandom: secureRandom\b/);
      expect(source).not.toMatch(/\brandom: Math\.random\b/);
    },
  );
});
