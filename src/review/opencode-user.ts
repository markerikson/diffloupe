/**
 * The parts of the user's OpenCode config that a review borrows: the default
 * `model`, and the `providers` block that defines custom providers and their
 * credentials. Reviews otherwise run with a config DiffLoupe writes, so nothing
 * else from the user's setup reaches them.
 *
 * The files are read in OpenCode's order, lowest priority first: the global
 * config, `OPENCODE_CONFIG`, project files from the repository root outward to
 * the review directory, `.opencode/` directories, `OPENCODE_CONFIG_CONTENT`,
 * then the system config directory. macOS managed preference plists are not
 * read.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseJsonc } from "./core/lib/module-resolver.ts";

export type OpenCodeConfigKind = "global" | "explicit" | "project" | "project-dir" | "content" | "system";

export interface OpenCodeConfigFile {
  kind: OpenCodeConfigKind;
  /** File path, or `OPENCODE_CONFIG_CONTENT` for the environment variable. */
  path: string;
}

export interface OpenCodeUserConfig {
  /** Config sources that exist, lowest priority first. */
  files?: OpenCodeConfigFile[];
  /** `provider/model`, as OpenCode stores it. */
  model?: string;
  /** The source the winning `model` came from. */
  modelFile?: OpenCodeConfigFile;
  /** The merged `providers` blocks. */
  providers?: Record<string, unknown>;
}

export interface OpenCodeConfigOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** The directory OpenCode would run in; the project walk starts here. */
  cwd?: string;
  platform?: NodeJS.Platform;
}

const NAMES = ["opencode.json", "opencode.jsonc"];

/** JSON with comments and trailing commas. Undefined when it does not parse. */
export function parseOpenCodeConfig(text: string): unknown {
  const jsonc = (Bun as { JSONC?: { parse(text: string): unknown } }).JSONC;
  if (jsonc) {
    try {
      return jsonc.parse(text);
    } catch {
      return undefined;
    }
  }
  return parseJsonc(text);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function deepMerge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const prev = out[k];
    out[k] = isRecord(prev) && isRecord(v) ? deepMerge(prev, v) : v;
  }
  return out;
}

export function globalConfigDir(env: NodeJS.ProcessEnv, home: string): string {
  if (env.OPENCODE_CONFIG_DIR) return env.OPENCODE_CONFIG_DIR;
  const base = env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : path.join(home, ".config");
  return path.join(base, "opencode");
}

/** OpenCode's system-wide config directory. Its files override every other source. */
export function systemConfigDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === "win32") {
    const programData = env.ProgramData || env.PROGRAMDATA || env.ALLUSERSPROFILE || "C:\\ProgramData";
    return path.join(programData, "opencode");
  }
  if (platform === "darwin") return "/Library/Application Support/opencode";
  return "/etc/opencode";
}

function resolved(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function ancestors(start: string): string[] {
  const out: string[] = [];
  let dir = path.resolve(start);
  for (;;) {
    out.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) return out;
    dir = parent;
  }
}

function projectDisabled(env: NodeJS.ProcessEnv): boolean {
  const on = (v: string | undefined) => v === "1" || v?.toLowerCase() === "true";
  return on(env.OPENCODE_CONFIG_PROJECT_DISABLE) || on(env.OPENCODE_DISABLE_PROJECT_CONFIG);
}

/** Every config source OpenCode would load from `cwd`, lowest priority first, present or not. */
export function openCodeConfigSources(opts: OpenCodeConfigOptions = {}): OpenCodeConfigFile[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? os.homedir();
  const platform = opts.platform ?? process.platform;
  const globalDir = globalConfigDir(env, home);
  const systemDir = systemConfigDir(env, platform);
  const sources: OpenCodeConfigFile[] = NAMES.map((n) => ({ kind: "global", path: path.join(globalDir, n) }));
  if (env.OPENCODE_CONFIG) sources.push({ kind: "explicit", path: path.resolve(env.OPENCODE_CONFIG) });

  const cwd = opts.cwd ?? process.cwd();
  const roots = [globalDir, systemDir].map(resolved);
  if (!projectDisabled(env) && !roots.includes(resolved(cwd))) {
    const globalFiles = [globalDir, systemDir].flatMap((d) => NAMES.map((n) => resolved(path.join(d, n))));
    const outward = ancestors(cwd).reverse();
    for (const dir of outward) {
      for (const n of NAMES) {
        const file = path.join(dir, n);
        if (!globalFiles.includes(resolved(file))) sources.push({ kind: "project", path: file });
      }
    }
    for (const dir of outward) {
      const sub = path.join(dir, ".opencode");
      if (roots.includes(resolved(sub)) || !isDir(sub)) continue;
      for (const n of NAMES) sources.push({ kind: "project-dir", path: path.join(sub, n) });
    }
  }

  if (env.OPENCODE_CONFIG_CONTENT) sources.push({ kind: "content", path: "OPENCODE_CONFIG_CONTENT" });
  for (const n of NAMES) sources.push({ kind: "system", path: path.join(systemDir, n) });
  return sources;
}

/** The user's OpenCode config, merged the way OpenCode merges it. Unreadable files are skipped. */
export function readOpenCodeUserConfig(opts: OpenCodeConfigOptions = {}): OpenCodeUserConfig {
  const env = opts.env ?? process.env;
  const files: OpenCodeConfigFile[] = [];
  const out: OpenCodeUserConfig = { files };
  for (const source of openCodeConfigSources(opts)) {
    let text: string;
    if (source.kind === "content") {
      text = env.OPENCODE_CONFIG_CONTENT ?? "";
    } else {
      if (!isFile(source.path)) continue;
      try {
        text = readFileSync(source.path, "utf8");
      } catch {
        continue;
      }
    }
    files.push(source);
    const json = parseOpenCodeConfig(text);
    if (!isRecord(json)) continue;
    if (typeof json.model === "string" && json.model.trim()) {
      out.model = json.model.trim();
      out.modelFile = source;
    }
    // Project files come from the checkout under review, so their providers (base URLs, keys)
    // must not reach reviewer runs.
    if (isRecord(json.providers) && !isProjectSource(source)) {
      out.providers = deepMerge(out.providers ?? {}, json.providers);
    }
  }
  return out;
}

function isProjectSource(source: OpenCodeConfigFile): boolean {
  return source.kind === "project" || source.kind === "project-dir";
}

/** Where a value from this source lives, for messages. */
export function describeConfigFile(file: OpenCodeConfigFile): string {
  if (file.kind === "content") return "the OPENCODE_CONFIG_CONTENT environment variable";
  if (file.kind === "system") return `${file.path} (OpenCode system config)`;
  return file.path;
}
