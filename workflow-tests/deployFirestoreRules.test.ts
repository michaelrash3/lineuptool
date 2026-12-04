import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";

// The rules deploy decides, unattended, whether production gets the rules
// that are on main. It used to ask "did main's LAST commit touch the rules?",
// which skipped a merged rules change whenever another PR landed on top of it
// in the same auto-merge sweep. These tests run the workflow's REAL shell
// steps (extracted from the YAML, like autoMerge.test.ts does for its script)
// against a throwaway git repository shaped like that sweep.

const WORKFLOW = resolve(
  __dirname,
  "..",
  ".github",
  "workflows",
  "deploy-firestore-rules.yml",
);

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "continue-on-error"?: boolean;
};

const workflow = parse(readFileSync(WORKFLOW, "utf8"));
const steps: Step[] = workflow.jobs["validate-and-deploy"].steps;
const stepById = (id: string): Step => {
  const step = steps.find((s) => s.id === id);
  if (!step) throw new Error(`step '${id}' not found`);
  return step;
};
const indexOfStep = (pred: (s: Step) => boolean) => steps.findIndex(pred);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// A main branch: rules as first committed, then whatever the test adds.
const makeRepo = () => {
  const dir = mkdtempSync(join(tmpdir(), "rules-deploy-"));
  dirs.push(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
      },
    }).trim();
  const commit = (file: string, content: string, message: string) => {
    writeFileSync(join(dir, file), content);
    git("add", file);
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  commit("firebase.json", "{}", "firebase.json");
  commit("firestore.rules", "v1", "rules v1");
  commit("app.ts", "1", "app change");
  return { dir, git, commit };
};

// Runs one `run:` step the way the runner does (bash -e, GITHUB_OUTPUT file)
// and returns the outputs it wrote. `${{ … }}` only ever appears in `env:` on
// these steps — asserted below — so the script itself needs no templating.
const runStep = (
  id: string,
  cwd: string,
  env: Record<string, string> = {},
): Record<string, string> => {
  const step = stepById(id);
  if (!step.run) throw new Error(`step '${id}' has no run script`);
  const outFile = join(cwd, `.github-output-${id}`);
  writeFileSync(outFile, "");
  execFileSync("bash", ["-e", "-o", "pipefail", "-c", step.run], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH || "",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GITHUB_OUTPUT: outFile,
      ...env,
    },
  });
  const outputs = Object.fromEntries(
    readFileSync(outFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i), line.slice(i + 1)];
      }),
  );
  rmSync(outFile);
  return outputs;
};

const decide = (
  dir: string,
  eventName: string,
  alreadyDeployed: string,
  sha: string,
) =>
  runStep("detect", dir, {
    EVENT_NAME: eventName,
    ALREADY_DEPLOYED: alreadyDeployed,
    RULES_SHA: sha,
  }).should_deploy;

describe("deploy-firestore-rules: which commit counts", () => {
  it("finds a rules change that is NOT the newest commit (several PRs merged in one sweep)", () => {
    const { dir, commit, git } = makeRepo();
    // One auto-merge sweep squash-merges three PRs; the rules one is first.
    const rulesCommit = commit("firestore.rules", "v2", "PR 1: tighten rules");
    commit("app.ts", "2", "PR 2: unrelated");
    const head = commit("readme.md", "x", "PR 3: unrelated");

    // The old check, for the record: HEAD~1..HEAD sees no rules change here.
    expect(git("diff", "--name-only", "HEAD~1", "HEAD")).toBe("readme.md");

    const { sha } = runStep("rules", dir);
    expect(sha).toBe(rulesCommit);
    expect(sha).not.toBe(head);
    // No marker for that commit yet → the auto-merge trigger deploys.
    expect(decide(dir, "workflow_run", "", sha)).toBe("true");
    expect(decide(dir, "workflow_run", "false", sha)).toBe("true");
  });

  it("skips once that commit's marker exists — the 15-minute sweep costs nothing", () => {
    const { dir, commit } = makeRepo();
    commit("firestore.rules", "v2", "rules v2");
    commit("app.ts", "2", "unrelated");
    const { sha } = runStep("rules", dir);
    expect(decide(dir, "workflow_run", "true", sha)).toBe("false");
  });

  it("a later commit that doesn't touch the rules leaves the answer alone", () => {
    const { dir, commit } = makeRepo();
    const rulesCommit = commit("firestore.rules", "v2", "rules v2");
    const before = runStep("rules", dir).sha;
    commit("app.ts", "2", "unrelated");
    commit("app.ts", "3", "unrelated again");
    expect(runStep("rules", dir).sha).toBe(before);
    expect(before).toBe(rulesCommit);
  });

  it("treats a REVERT to an earlier rules file as a new thing to deploy", () => {
    // Keying the marker on the file's contents would call this "already
    // deployed" and leave the reverted-away rules live.
    const { dir, commit } = makeRepo();
    const v1Again = runStep("rules", dir).sha;
    const v2 = commit("firestore.rules", "v2", "rules v2");
    const revert = commit("firestore.rules", "v1", "revert to v1");
    const { sha } = runStep("rules", dir);
    expect(sha).toBe(revert);
    expect(sha).not.toBe(v2);
    expect(sha).not.toBe(v1Again);
  });

  it("counts firebase.json too (it names the rules file)", () => {
    const { dir, commit } = makeRepo();
    commit("firestore.rules", "v2", "rules v2");
    const cfg = commit("firebase.json", '{"a":1}', "config");
    commit("app.ts", "2", "unrelated");
    expect(runStep("rules", dir).sha).toBe(cfg);
  });

  it("push and manual runs always deploy, marker or not", () => {
    const { dir } = makeRepo();
    const { sha } = runStep("rules", dir);
    for (const event of ["push", "workflow_dispatch"]) {
      expect(decide(dir, event, "true", sha)).toBe("true");
      expect(decide(dir, event, "", sha)).toBe("true");
    }
  });

  it("leaves nothing behind in the checkout", () => {
    const { dir, git } = makeRepo();
    const { sha } = runStep("rules", dir);
    decide(dir, "workflow_run", "", sha);
    expect(git("status", "--porcelain")).toBe("");
    expect(existsSync(join(dir, ".rules-deployed"))).toBe(false);
  });
});

describe("deploy-firestore-rules: workflow wiring", () => {
  const raw = readFileSync(WORKFLOW, "utf8");
  const key = "firestore-rules-deployed-${{ steps.rules.outputs.sha }}";

  it("no longer compares only main's last commit", () => {
    for (const step of steps) expect(step.run || "").not.toContain("HEAD~1");
    // …and has the history to look further back than that.
    const checkout = steps.find((s) => s.uses?.startsWith("actions/checkout"));
    expect(checkout?.with?.ref).toBe("main");
    expect(checkout?.with?.["fetch-depth"]).toBe(0);
  });

  it("keeps all three triggers, manual dispatch included", () => {
    expect(Object.keys(workflow.on).sort()).toEqual([
      "push",
      "workflow_dispatch",
      "workflow_run",
    ]);
    expect(workflow.on.workflow_run.workflows).toEqual([
      "Auto-merge Claude PRs",
    ]);
    expect(workflow.on.push.paths).toContain("firestore.rules");
  });

  it("looks the marker up and saves it under the same key, for the rules commit", () => {
    const lookup = stepById("marker");
    expect(lookup.uses).toMatch(/^actions\/cache\/restore@/);
    expect(lookup.with?.key).toBe(key);
    expect(lookup.with?.["lookup-only"]).toBe(true);
    const save = steps.find((s) => s.uses?.startsWith("actions/cache/save@"));
    expect(save?.with?.key).toBe(key);
    expect(save?.with?.path).toBe(lookup.with?.path);
    // Neither may fail the run: a lookup error must read as "deploy", and a
    // save error must not turn a good deploy red.
    expect(lookup["continue-on-error"]).toBe(true);
    expect(save?.["continue-on-error"]).toBe(true);
    expect(stepById("detect").env?.ALREADY_DEPLOYED).toBe(
      "${{ steps.marker.outputs.cache-hit }}",
    );
  });

  it("saves the marker only AFTER the deploy, and only when it ran", () => {
    const deploy = indexOfStep((s) =>
      (s.run || "").includes("firebase deploy"),
    );
    const save = indexOfStep(
      (s) => !!s.uses?.startsWith("actions/cache/save@"),
    );
    const detect = indexOfStep((s) => s.id === "detect");
    expect(deploy).toBeGreaterThan(detect);
    expect(save).toBeGreaterThan(deploy);
    // A failed deploy stops the job before the save (no `if: always()`), so
    // the next trigger retries it.
    for (const step of steps.slice(detect + 1)) {
      expect(step.if).toBe("steps.detect.outputs.should_deploy == 'true'");
    }
  });

  it("serializes deploys without cancelling one mid-flight", () => {
    expect(workflow.concurrency).toEqual({
      group: "deploy-firestore-rules",
      "cancel-in-progress": false,
    });
  });

  it("passes event data to its scripts through env, never by pasting it into the shell", () => {
    for (const step of steps) expect(step.run || "").not.toContain("${{");
    expect(raw).toContain("EVENT_NAME: ${{ github.event_name }}");
  });
});
