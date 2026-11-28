// @vitest-environment node
/** The CI workflow agrees with the code it checks. */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const workflows = readdirSync(".github/workflows")
  .filter((name) => name.endsWith(".yml"))
  .map((name) => ({ name, text: readFileSync(`.github/workflows/${name}`, "utf8") }));

const composites = readdirSync(".github/actions").map((name) => ({
  name,
  text: readFileSync(`.github/actions/${name}/action.yml`, "utf8"),
}));

/** Each `run:` command in a workflow or action, a block's lines included. */
function runCommands(text: string) {
  const lines = text.split("\n");
  return lines.flatMap((line, at) => {
    const run = /^(\s*)(?:- )?run:\s*(.*)$/.exec(line);
    if (!run) return [];
    const indent = run[1]?.length ?? 0;
    if (!/^[|>]/.test(run[2] ?? "")) return [run[2] ?? ""];
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((next) => next.trim() !== "" && next.search(/\S/) <= indent);
    return [(end === -1 ? rest : rest.slice(0, end)).join("\n")];
  });
}

/** Each `actions/checkout` step in a workflow, as its own lines: the `uses` line and what's indented under it. */
function checkoutSteps(text: string) {
  const lines = text.split("\n");
  return lines.flatMap((line, at) => {
    const step = /^(\s*)- uses: actions\/checkout@/.exec(line);
    if (!step) return [];
    const indent = step[1]?.length ?? 0;
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((next) => next.trim() !== "" && next.search(/\S/) <= indent);
    return [[line, ...(end === -1 ? rest : rest.slice(0, end))].join("\n")];
  });
}
const { version } = JSON.parse(readFileSync("node_modules/@playwright/test/package.json", "utf8")) as {
  version: string;
};

describe("the visual job", () => {
  // A bump to @playwright/test that left the image behind would compare screenshots
  // from one Chromium against baselines made by another.
  it("runs in the image of the installed Playwright", () => {
    expect(workflow).toContain(`image: mcr.microsoft.com/playwright:v${version}-noble`);
  });

  // A tag can be pushed again (v1.65.0-noble was, between 5 and 11 November 2026), and a
  // rebuilt image can render differently. The digest names one build for good.
  it("names its image by digest as well as tag", () => {
    expect(workflow).toMatch(
      new RegExp(
        `image: mcr\\.microsoft\\.com/playwright:v${version.replaceAll(".", "\\.")}-noble@sha256:[0-9a-f]{64}\\n`,
      ),
    );
  });

  it("shares that image with the local run, which reads it from this workflow", () => {
    expect(readFileSync("scripts/visual.sh", "utf8")).toContain(".github/workflows/ci.yml");
  });

  it("runs on arm64, where the baselines are made", () => {
    expect(workflow).toMatch(/visual:\n(?:.*\n)*?\s+runs-on: ubuntu-24\.04-arm\n/);
  });
});

describe("every workflow", () => {
  // checkout leaves the job's token in .git/config for later steps to push with. Nothing
  // here pushes, so no step after checkout (a dependency's script, say) gets to read it.
  it("checks out without keeping the token", () => {
    const steps = workflows.flatMap(({ name, text }) => checkoutSteps(text).map((step) => ({ name, step })));
    expect(steps.length).toBeGreaterThan(0);
    for (const { name, step } of steps) {
      expect(step, name).toMatch(/\n\s+persist-credentials: false\s*(\n|$)/);
    }
  });

  // An expression in a command is pasted into the script before the shell reads it, so a
  // value someone else controls (a branch name, a title) could become a command. Values
  // reach a command through env, where the shell only ever sees them as data.
  it("passes values to commands through env, never pasted into them", () => {
    const commands = [...workflows, ...composites].flatMap(({ name, text }) =>
      runCommands(text).map((command) => ({ name, command })),
    );
    expect(commands.length).toBeGreaterThan(0);
    for (const { name, command } of commands) {
      expect(command, name).not.toContain("${{");
    }
  });
});

describe("Dependabot", () => {
  // A hijacked release is usually caught and pulled within days. Waiting before proposing
  // a new version keeps one out of a pull request in that window; security updates don't
  // wait.
  const ecosystems = readFileSync(".github/dependabot.yml", "utf8")
    .split(/\n {2}- package-ecosystem: /)
    .slice(1);

  it("waits before proposing a new release, longer for a major or an action", () => {
    expect(ecosystems.map((block) => block.split("\n")[0])).toEqual(["npm", "github-actions"]);
    const [npm = "", actions = ""] = ecosystems;
    expect(npm).toMatch(/\n {4}cooldown:\n {6}default-days: 3\n {6}semver-major-days: 7\n/);
    expect(actions).toMatch(/\n {4}cooldown:\n {6}default-days: 7\n/);
  });
});

describe("the server tests", () => {
  // embedded-postgres registers an exit hook as it's imported, and the hook ends the
  // process with code 0, so a failed run would report success. Its binaries are run by
  // scripts/db.mjs, in a process of its own.
  it("never load embedded-postgres, whose exit hook would turn a failed run into a pass", () => {
    for (const file of ["src/backend/postgres/testing/global-setup.ts", "src/backend/postgres/testing/database.ts"]) {
      expect(readFileSync(file, "utf8")).not.toMatch(/from "embedded-postgres"|import\("embedded-postgres"\)/);
    }
  });
});
