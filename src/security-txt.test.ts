// @vitest-environment node
/**
 * `/.well-known/security.txt` (RFC 9116) tells a researcher where to report a problem. A
 * file past its Expires date is to be ignored, so this fails a month before it lapses:
 * time to set a new date.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DAY_MS = 24 * 60 * 60 * 1000;
const text = readFileSync("public/.well-known/security.txt", "utf8");
const fields = text
  .split("\n")
  .filter((line) => line.trim() !== "" && !line.startsWith("#"))
  .map((line) => {
    const at = line.indexOf(": ");
    return { name: line.slice(0, at), value: line.slice(at + 2) };
  });
const all = (name: string) => fields.filter((field) => field.name === name).map((field) => field.value);

describe("security.txt", () => {
  it("has only fields RFC 9116 defines, each written as `Name: value`", () => {
    for (const { name } of fields) {
      expect(["Contact", "Expires", "Preferred-Languages", "Canonical", "Policy"]).toContain(name);
    }
  });

  it("points reports to the repository's private advisory form", () => {
    expect(all("Contact")).toEqual(["https://github.com/kzs2501/dresscircle/security/advisories/new"]);
    expect(all("Policy")).toEqual(["https://github.com/kzs2501/dresscircle/blob/main/SECURITY.md"]);
    expect(all("Preferred-Languages")).toEqual(["en"]);
  });

  it("names where it's served, on both sites", () => {
    expect(all("Canonical")).toEqual([
      "https://dresscircle.vercel.app/.well-known/security.txt",
      "https://dresscircle-server.vercel.app/.well-known/security.txt",
    ]);
  });

  it("expires within a year, and not within the next month", () => {
    const [expires = ""] = all("Expires");
    expect(all("Expires")).toHaveLength(1);
    expect(expires).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    const left = Date.parse(expires) - Date.now();
    expect(left, "renew security.txt: set Expires about a year ahead").toBeGreaterThan(30 * DAY_MS);
    expect(left).toBeLessThan(366 * DAY_MS);
  });
});
