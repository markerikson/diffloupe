import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CLAUDE_MODELS_KEY,
  checkClaudeModels,
  openCodeDatabasePath,
  parseClaudeCatalog,
  pluginStorageKey,
  readClaudeCatalog,
  seedPluginStorage,
} from "./claude-agent.ts";
import { resolveModels } from "./models.ts";

const value = JSON.stringify({
  models: [
    { id: "opus", name: "Opus", efforts: ["low", "high", "max"] },
    { id: "haiku", name: "Haiku", efforts: [] },
  ],
});
const row = { key: CLAUDE_MODELS_KEY, value };
const catalog = parseClaudeCatalog(row)!;
const claudeModels = (cli: Record<string, string>) => resolveModels({ cli: { models: cli } });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "diffloupe-claude-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function makeDb(file: string): void {
  const db = new Database(file);
  db.run("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL)");
  db.close();
}

describe("claude-agent plugin storage", () => {
  test("keys match OpenCode's encoding of the plugin ID", () => {
    expect(pluginStorageKey("ab", "models")).toBe("plugin:00610062:models");
    expect(CLAUDE_MODELS_KEY).toStartWith("plugin:006f00700065006e0063006f00640065002e");
  });

  test("the database path honours XDG_DATA_HOME and OPENCODE_DB", () => {
    expect(openCodeDatabasePath({}, "/home/u")).toBe(path.resolve("/home/u/.local/share/opencode/opencode.db"));
    expect(openCodeDatabasePath({ XDG_DATA_HOME: "/data", OPENCODE_DB: "other.db" }, "/home/u")).toBe(
      path.resolve("/data/opencode/other.db"),
    );
  });

  test("seeds rows into a call's database and reads them back", () => {
    const file = path.join(dir, "opencode.db");
    makeDb(file);
    seedPluginStorage(file, [row], 1000);
    seedPluginStorage(file, [row], 2000);
    expect(readClaudeCatalog(file)?.models.map((m) => m.id)).toEqual(["opus", "haiku"]);
    const db = new Database(file, { readonly: true });
    expect(db.query("SELECT time_created, time_updated FROM kv").all()).toEqual([
      { time_created: 1000, time_updated: 2000 },
    ]);
    db.close();
  });

  test("seeding fails clearly when the schema is not what it expects", () => {
    const file = path.join(dir, "opencode.db");
    const db = new Database(file);
    db.run("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)");
    db.close();
    expect(() => seedPluginStorage(file, [row])).toThrow(/no kv.time_created column/);
  });

  test("a missing database or row reads as no list", () => {
    expect(readClaudeCatalog(path.join(dir, "none.db"))).toBeUndefined();
    const file = path.join(dir, "opencode.db");
    makeDb(file);
    expect(readClaudeCatalog(file)).toBeUndefined();
  });
});

describe("checkClaudeModels", () => {
  test("known models pass, are seeded, and report no cost on a subscription", () => {
    const models = claudeModels({ review: "claude-agent/opus#high", walkthrough: "claude-agent/haiku" });
    const out = checkClaudeModels(models, ["review", "walkthrough"], catalog, "db");
    expect(out).toEqual({ errors: [], zeroCost: ["review", "walkthrough"], seed: [row] });
  });

  test("a priced list is not zero-cost", () => {
    const priced = parseClaudeCatalog({ key: CLAUDE_MODELS_KEY, value: JSON.stringify({ priceSource: "anthropic", models: [{ id: "opus" }] }) });
    expect(checkClaudeModels(claudeModels({ review: "claude-agent/opus" }), ["review"], priced, "db").zeroCost).toEqual([]);
  });

  test("unknown models and efforts fail", () => {
    const models = claudeModels({ review: "claude-agent/nope", coordinator: "claude-agent/opus#xhigh" });
    const out = checkClaudeModels(models, ["review", "coordinator"], catalog, "db");
    expect(out.errors).toEqual([
      "Model `claude-agent/nope` is not in Claude Code's model list (opus, haiku). Set `models.review` in ~/.config/diffloupe/config.json or pass --model review=<provider/model>.",
      "Model `claude-agent/opus#xhigh` has no effort `xhigh` (efforts: low, high, max). Set `models.coordinator` in ~/.config/diffloupe/config.json or pass --model coordinator=<provider/model>.",
    ]);
  });

  test("no saved list fails with the OpenCode default hint", () => {
    const out = checkClaudeModels(claudeModels({ review: "claude-agent/opus" }), ["review"], undefined, "db", {
      stages: ["review"],
      hint: "HINT",
    });
    expect(out.errors).toEqual([
      "OpenCode has no saved model list for `claude-agent` in db. Start OpenCode once and pick a claude-agent model so it lists Claude Code's models, then run DiffLoupe again. HINT",
    ]);
  });

  test("stages on other providers are ignored", () => {
    expect(checkClaudeModels(resolveModels({}), ["review"], undefined, "db")).toEqual({ errors: [], zeroCost: [], seed: [] });
  });
});
