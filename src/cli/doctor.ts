import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import pc from "picocolors";
import { run } from "../review/core/lib/proc.ts";
import { CLAUDE_MIN_VERSION } from "../review/claude-agent.ts";
import { MODEL_STAGES } from "../review/models.ts";
import { describeConfigFile } from "../review/opencode-user.ts";
import { INSTALL_HINTS, supportedOpenCode } from "../review/run-driver.ts";
import { artifactsDir, dataDir, runsDir, scratchDir } from "../review/run-store.ts";
import { loadReviewSettings, type ReviewSettings } from "../review/settings.ts";
import { describeModelSource, resolveRunSetup, zeroCostStages, type RunSetup } from "../review/setup.ts";
import { loadConfig } from "../services/config.ts";
import pkg from "../../package.json" with { type: "json" };

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface DoctorDeps {
  platform: NodeJS.Platform;
  bunVersion: string;
  which: (cmd: string) => string | null;
  /** Exit code and combined output of a command, or null when it could not start. */
  exec: (cmd: string, args: string[]) => Promise<{ code: number; output: string } | null>;
  setup: () => Promise<RunSetup>;
  dataSizes: () => Promise<Record<string, number>>;
}

const MIN_BUN = pkg.engines.bun.replace(/^>=\s*/, "");

/** True when dotted version `a` is at least `b`. */
export function versionAtLeast(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

function firstVersion(output: string): string | null {
  return /\d+\.\d+(?:\.\d+)?/.exec(output)?.[0] ?? null;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

async function toolCheck(
  deps: DoctorDeps,
  name: string,
  missing: CheckStatus,
  validate?: (version: string | null) => { status: CheckStatus; note?: string | undefined },
  /** An executable already found, instead of looking `name` up on PATH. */
  command?: string,
): Promise<Check> {
  if (!command && !deps.which(name)) {
    return { name, status: missing, detail: `not found on PATH. Install: ${INSTALL_HINTS[name] ?? name}` };
  }
  const res = await deps.exec(command ?? name, ["--version"]);
  const version = res && res.code === 0 ? firstVersion(res.output) : null;
  const verdict = validate?.(version) ?? { status: "ok" };
  const detail = [version ?? "version unknown", verdict.note].filter(Boolean).join(", ");
  return { name, status: verdict.status, detail };
}

export async function runDoctorChecks(deps: DoctorDeps): Promise<Check[]> {
  const checks: Check[] = [];
  if (deps.platform === "win32") {
    checks.push({
      name: "platform",
      status: "warn",
      detail:
        "native Windows is best-effort (WSL is better tested). Cancelling a review can leave behind programs an agent started through Git Bash.",
    });
  }
  checks.push({
    name: "bun",
    status: versionAtLeast(deps.bunVersion, MIN_BUN) ? "ok" : "fail",
    detail: versionAtLeast(deps.bunVersion, MIN_BUN) ? deps.bunVersion : `${deps.bunVersion}, needs ${MIN_BUN} or newer`,
  });
  checks.push(await toolCheck(deps, "git", "fail"));
  checks.push(
    await toolCheck(deps, "opencode", "fail", (v) =>
      supportedOpenCode(v)
        ? { status: "ok" }
        : { status: "fail", note: "needs OpenCode 2.x (https://opencode.ai/v2/docs/)" },
    ),
  );
  checks.push(await toolCheck(deps, "tilth", "fail"));

  const gh = await toolCheck(deps, "gh", "warn");
  if (gh.status === "warn") gh.detail += " (only needed to review pull requests)";
  else {
    const auth = await deps.exec("gh", ["auth", "status"]);
    if (!auth || auth.code !== 0) {
      gh.status = "warn";
      gh.detail += ", not logged in: run `gh auth login` to review pull requests";
    } else gh.detail += ", logged in";
  }
  checks.push(gh);

  let setup: RunSetup | undefined;
  try {
    setup = await deps.setup();
  } catch (err) {
    checks.push({ name: "models", status: "fail", detail: err instanceof Error ? err.message : String(err) });
  }
  if (setup) {
    const files = setup.openCodeUser.files ?? [];
    checks.push({
      name: "opencode config",
      status: "ok",
      detail: files.length
        ? files
            .map((f) => (f.kind === "system" ? `${describeConfigFile(f)}, also applies to reviewer runs` : describeConfigFile(f)))
            .join("; ")
        : "no config files found",
    });
    for (const stage of MODEL_STAGES) {
      const m = setup.models[stage];
      checks.push({
        name: `model: ${stage}`,
        status: "ok",
        detail: `${m.model} (${describeModelSource(m.source, setup.openCodeUser)})`,
      });
    }
    if (!setup.catalog) {
      checks.push({ name: "model catalog", status: "warn", detail: "could not ask OpenCode for its models; not checked" });
    } else {
      for (const e of setup.catalog.errors) checks.push({ name: "model catalog", status: "fail", detail: e });
    }
    if (setup.claude) {
      for (const e of setup.claude.errors) checks.push({ name: "claude-agent models", status: "fail", detail: e });
    }
    const claudePath = setup.claudePath;
    if (claudePath) {
      const claudeVersion = (v: string | null) =>
        v && versionAtLeast(v, CLAUDE_MIN_VERSION)
          ? { status: "ok" as const, note: claudePath }
          : { status: "fail" as const, note: `claude-agent needs Claude Code ${CLAUDE_MIN_VERSION} or newer` };
      checks.push(await toolCheck(deps, "claude", "fail", claudeVersion, claudePath));
    }
    const zeroCost = zeroCostStages(setup);
    if (zeroCost.length > 0) {
      const subscription = setup.claude?.zeroCost.length ? " (claude-agent on a Claude subscription reports $0)" : "";
      checks.push({
        name: "cost",
        status: "warn",
        detail: `no cost reported for ${zeroCost.join(", ")}${subscription}: --max-cost cannot count their spend`,
      });
    }
    for (const c of setup.credentials.coverage) {
      if (c.source === "none") continue;
      checks.push({ name: `credential: ${c.provider}`, status: "ok", detail: `${c.source}: ${c.detail}` });
    }
    for (const w of setup.credentials.warnings) checks.push({ name: "credentials", status: "warn", detail: w });
    for (const e of setup.credentials.errors) checks.push({ name: "credentials", status: "fail", detail: e });
  }

  const sizes = await deps.dataSizes();
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  checks.push({
    name: "data dir",
    status: "ok",
    detail: `${dataDir()}: ${formatBytes(total)} (${Object.entries(sizes)
      .map(([k, v]) => `${k} ${formatBytes(v)}`)
      .join(", ")}). \`diffloupe runs prune\` removes old runs`,
  });
  return checks;
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p);
    else if (e.isFile()) total += await stat(p).then((s) => s.size, () => 0);
  }
  return total;
}

async function exec(cmd: string, args: string[]): Promise<{ code: number; output: string } | null> {
  try {
    const r = await run(cmd, args, { allowFail: true, timeoutMs: 20_000 });
    return { code: r.code, output: `${r.stdout}\n${r.stderr}` };
  } catch {
    return null;
  }
}

/** True when doctor should exit 1: any failed check, or with `strict` any warning. */
export function doctorFails(checks: Pick<Check, "status">[], strict: boolean): boolean {
  return checks.some((c) => c.status === "fail" || (strict && c.status === "warn"));
}

const MARK: Record<CheckStatus, string> = { ok: pc.green("ok  "), warn: pc.yellow("warn"), fail: pc.red("FAIL") };

export function createDoctorCommand(): Command {
  return new Command("doctor")
    .description("Check tools, models, credentials and disk use")
    .option("--config <file>", "Per-repo review settings, as passed to review")
    .option(
      "--strict",
      "Exit 1 on warnings too, for CI (a model with no reported cost, such as claude-agent on a subscription, makes --max-cost unenforceable)",
    )
    .option("--json", "Print the checks as a JSON array instead of text")
    .action(async (options: { config?: string; strict?: boolean; json?: boolean }) => {
      const checks = await runDoctorChecks({
        platform: process.platform,
        bunVersion: Bun.version,
        which: (cmd) => Bun.which(cmd),
        exec,
        setup: async () => {
          const settings: ReviewSettings = options.config
            ? await loadReviewSettings(path.resolve(options.config))
            : {};
          return resolveRunSetup({ settings, userConfig: await loadConfig(), cwd: process.cwd() });
        },
        dataSizes: async () => ({
          runs: await dirSize(runsDir()),
          artifacts: await dirSize(artifactsDir()),
          scratch: await dirSize(scratchDir()),
        }),
      });
      if (options.json) console.log(JSON.stringify(checks, null, 2));
      else for (const c of checks) console.log(`${MARK[c.status]}  ${pc.bold(c.name)}: ${c.detail}`);
      if (doctorFails(checks, options.strict === true)) process.exit(1);
    });
}
