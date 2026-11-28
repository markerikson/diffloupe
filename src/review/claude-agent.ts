/**
 * OpenCode's built-in `claude-agent` provider runs models through the user's
 * Claude Code login. Two things a review has to supply for it:
 *
 * - The login. It is an "external" credential with no secret, so it is
 *   imported into each call's data directory like an API key.
 * - The model list. The provider keeps it in its plugin storage in the data
 *   directory's database and refreshes it in the background. A fresh data
 *   directory starts with no list, so the first `opencode run` fails with
 *   "Model unavailable". DiffLoupe copies the user's saved list into each
 *   call's database before OpenCode starts.
 */
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReviewModelStage } from "./options.ts";
import { STAGE_SETTING, withDefaultHint, type OpenCodeDefault, type ResolvedModels } from "./models.ts";

export const CLAUDE_AGENT_PROVIDER = "claude-agent";
export const CLAUDE_AGENT_PLUGIN = "opencode.provider.claude-agent";
export const CLAUDE_LOGIN_METHOD = "claude-login";
/** Oldest Claude Code the provider accepts. */
export const CLAUDE_MIN_VERSION = "2.1.248";

/** A row for OpenCode's `kv` table. `value` is the JSON text stored there. */
export interface PluginStorageRow {
  key: string;
  value: string;
}

export interface ClaudeCatalogModel {
  id: string;
  name?: string;
  efforts?: string[];
}

export interface ClaudeCatalog {
  /** The provider whose prices apply. Absent for subscription logins, which report no cost. */
  priceSource?: string;
  models: ClaudeCatalogModel[];
  /** The stored row, unchanged, for seeding. */
  row: PluginStorageRow;
}

/** The key OpenCode's plugin host stores `key` under for `pluginID`. */
export function pluginStorageKey(pluginID: string, key: string): string {
  const encoded = Array.from(pluginID, (c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  return `plugin:${encoded}:${key}`;
}

export const CLAUDE_MODELS_KEY = pluginStorageKey(CLAUDE_AGENT_PLUGIN, "models");

/** The user's OpenCode database: `OPENCODE_DB`, else `opencode.db` in the OpenCode data directory. */
export function openCodeDatabasePath(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const base = env.XDG_DATA_HOME ? env.XDG_DATA_HOME : path.join(home, ".local", "share");
  const data = path.join(base, "opencode");
  return path.resolve(data, env.OPENCODE_DB || "opencode.db");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Parses the stored model list. Undefined when the value is not one. */
export function parseClaudeCatalog(row: PluginStorageRow): ClaudeCatalog | undefined {
  let json: unknown;
  try {
    json = JSON.parse(row.value);
  } catch {
    return undefined;
  }
  if (!isRecord(json) || !Array.isArray(json.models)) return undefined;
  const models: ClaudeCatalogModel[] = [];
  for (const m of json.models) {
    if (!isRecord(m) || typeof m.id !== "string") continue;
    models.push({
      id: m.id,
      ...(typeof m.name === "string" ? { name: m.name } : {}),
      ...(Array.isArray(m.efforts) ? { efforts: m.efforts.filter((e) => typeof e === "string") } : {}),
    });
  }
  return {
    ...(typeof json.priceSource === "string" ? { priceSource: json.priceSource } : {}),
    models,
    row,
  };
}

/**
 * The model list Claude Code's provider saved in the user's OpenCode database.
 * Undefined when the database or the row does not exist.
 */
export function readClaudeCatalog(dbPath: string = openCodeDatabasePath()): ClaudeCatalog | undefined {
  if (!existsSync(dbPath)) return undefined;
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readonly: true });
    const row = db.query("SELECT key, value FROM kv WHERE key = ?").get(CLAUDE_MODELS_KEY) as PluginStorageRow | null;
    return row ? parseClaudeCatalog({ key: row.key, value: String(row.value) }) : undefined;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

export interface ClaudeCatalogCheck {
  errors: string[];
  /** Stages using a claude-agent model that reports no cost. */
  zeroCost: ReviewModelStage[];
  /** Rows to copy into each call's database. */
  seed: PluginStorageRow[];
}

/** Checks the claude-agent models a review uses against the saved list. */
export function checkClaudeModels(
  models: ResolvedModels,
  stages: readonly ReviewModelStage[],
  catalog: ClaudeCatalog | undefined,
  dbPath: string,
  openCodeDefault?: OpenCodeDefault,
): ClaudeCatalogCheck {
  const out: ClaudeCatalogCheck = { errors: [], zeroCost: [], seed: [] };
  const used = stages.filter((s) => models[s].provider === CLAUDE_AGENT_PROVIDER);
  if (!used.length) return out;
  const fail = (message: string, failed: ReviewModelStage[]) =>
    out.errors.push(withDefaultHint(message, failed, openCodeDefault));
  if (!catalog) {
    fail(
      `OpenCode has no saved model list for \`${CLAUDE_AGENT_PROVIDER}\` in ${dbPath}. ` +
        `Start OpenCode once and pick a ${CLAUDE_AGENT_PROVIDER} model so it lists Claude Code's models, then run DiffLoupe again.`,
      used,
    );
    return out;
  }
  out.seed.push(catalog.row);
  for (const stage of used) {
    const m = models[stage];
    const entry = catalog.models.find((c) => c.id === m.id);
    const fix = `Set \`${STAGE_SETTING[stage]}\` in ~/.config/diffloupe/config.json or pass --model ${stage}=<provider/model>.`;
    if (!entry) {
      fail(
        `Model \`${m.model}\` is not in Claude Code's model list (${catalog.models.map((c) => c.id).join(", ")}). ${fix}`,
        [stage],
      );
      continue;
    }
    if (m.variant && entry.efforts && !entry.efforts.includes(m.variant)) {
      fail(
        `Model \`${m.model}\` has no effort \`${m.variant}\` (efforts: ${entry.efforts.join(", ") || "none"}). ${fix}`,
        [stage],
      );
    }
    if (!catalog.priceSource) out.zeroCost.push(stage);
  }
  return out;
}

/** The `claude` executable the provider will run: `OPENCODE_CLAUDE_PATH`, else `claude` on PATH. */
export function findClaude(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.OPENCODE_CLAUDE_PATH) return env.OPENCODE_CLAUDE_PATH;
  return Bun.which("claude", env.PATH ? { PATH: env.PATH } : undefined) ?? undefined;
}

/**
 * Writes rows into OpenCode's `kv` table in a call's database. The database
 * must already exist with OpenCode's schema; `opencode auth import` creates it.
 */
export function seedPluginStorage(dbPath: string, rows: PluginStorageRow[], now: number = Date.now()): void {
  if (!rows.length) return;
  const db = new Database(dbPath);
  try {
    const columns = db.query("PRAGMA table_info(kv)").all() as { name: string }[];
    const names = new Set(columns.map((c) => c.name));
    for (const need of ["key", "value", "time_created", "time_updated"]) {
      if (!names.has(need)) {
        throw new Error(
          `OpenCode's database at ${dbPath} has no kv.${need} column; this OpenCode version stores plugin data differently than DiffLoupe expects.`,
        );
      }
    }
    const insert = db.query(
      "INSERT INTO kv (key, value, time_created, time_updated) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value, time_updated = excluded.time_updated",
    );
    db.transaction(() => {
      for (const row of rows) insert.run(row.key, row.value, now, now);
    })();
  } finally {
    db.close();
  }
}
