import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readOpenCodeUserConfig, type OpenCodeConfigOptions } from "./opencode-user.ts";

let home: string;
let programData: string;
let project: string;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "dl-ocuser-"));
  programData = path.join(home, "ProgramData");
  project = path.join(home, "work", "repo", "pkg");
  mkdirSync(project, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function write(name: string, text: string, base = path.join(home, ".config")) {
  mkdirSync(path.join(base, "opencode"), { recursive: true });
  writeFileSync(path.join(base, "opencode", name), text);
}

function writeAt(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function read(env: NodeJS.ProcessEnv = {}, extra: Partial<OpenCodeConfigOptions> = {}) {
  return readOpenCodeUserConfig({
    env: { ProgramData: programData, ...env },
    home,
    cwd: project,
    platform: "win32",
    ...extra,
  });
}

describe("readOpenCodeUserConfig", () => {
  test("parses JSONC with comments and trailing commas", () => {
    write(
      "opencode.json",
      `{
        // default model
        "model": "openrouter/some-model", /* inline */
        "url": "http://example.com/a,}",
        "providers": { "custom": { "env": ["CUSTOM_KEY"], "models": { "m": {}, }, }, },
      }`,
    );
    const cfg = read();
    expect(cfg.model).toBe("openrouter/some-model");
    expect(cfg.providers).toEqual({ custom: { env: ["CUSTOM_KEY"], models: { m: {} } } });
  });

  test("no files means no model and no providers", () => {
    expect(read()).toEqual({ files: [] });
  });

  test("no model leaves model unset", () => {
    write("opencode.json", `{ "agents": {} }`);
    const cfg = read();
    expect(cfg.model).toBeUndefined();
    expect(cfg.providers).toBeUndefined();
  });

  test("an unparseable file means none", () => {
    write("opencode.json", `{ "model": `);
    expect(read().model).toBeUndefined();
  });

  test("opencode.jsonc overrides opencode.json, and XDG_CONFIG_HOME moves the global dir", () => {
    const xdg = path.join(home, "xdg");
    write("opencode.json", `{ "model": "a/json" }`, xdg);
    write("opencode.jsonc", `{ "model": "a/jsonc" }`, xdg);
    write("opencode.json", `{ "model": "a/home" }`);
    expect(read({ XDG_CONFIG_HOME: xdg }).model).toBe("a/jsonc");
    expect(read().model).toBe("a/home");
  });

  test("OPENCODE_CONFIG_DIR replaces the global dir", () => {
    const dir = path.join(home, "custom");
    writeAt(path.join(dir, "opencode.json"), `{ "model": "a/custom" }`);
    write("opencode.json", `{ "model": "a/home" }`);
    expect(read({ OPENCODE_CONFIG_DIR: dir }).model).toBe("a/custom");
  });

  test("sources apply in OpenCode's order and the winner is reported", () => {
    const explicit = path.join(home, "explicit.json");
    write("opencode.json", `{ "model": "p/global" }`);
    writeAt(explicit, `{ "model": "p/explicit" }`);
    expect(read({ OPENCODE_CONFIG: explicit }).modelFile).toEqual({ kind: "explicit", path: explicit });

    const outer = path.join(home, "work", "opencode.json");
    const inner = path.join(home, "work", "repo", "opencode.json");
    writeAt(outer, `{ "model": "p/outer" }`);
    writeAt(inner, `{ "model": "p/inner" }`);
    expect(read({ OPENCODE_CONFIG: explicit }).model).toBe("p/inner");

    const dotDir = path.join(home, "work", ".opencode", "opencode.json");
    writeAt(dotDir, `{ "model": "p/dotdir" }`);
    expect(read().model).toBe("p/dotdir");

    expect(read({ OPENCODE_CONFIG_CONTENT: `{ "model": "p/content" }` }).modelFile).toEqual({
      kind: "content",
      path: "OPENCODE_CONFIG_CONTENT",
    });

    writeAt(path.join(programData, "opencode", "opencode.json"), `{ "model": "p/system" }`);
    const cfg = read({ OPENCODE_CONFIG: explicit, OPENCODE_CONFIG_CONTENT: `{ "model": "p/content" }` });
    expect(cfg.model).toBe("p/system");
    expect(cfg.modelFile?.kind).toBe("system");
    expect(cfg.files?.map((f) => f.kind)).toEqual([
      "global",
      "explicit",
      "project",
      "project",
      "project-dir",
      "content",
      "system",
    ]);
  });

  test("disabling project config skips the project walk", () => {
    write("opencode.json", `{ "model": "p/global" }`);
    writeAt(path.join(home, "work", "repo", "opencode.json"), `{ "model": "p/project" }`);
    expect(read({ OPENCODE_DISABLE_PROJECT_CONFIG: "1" }).model).toBe("p/global");
    expect(read().model).toBe("p/project");
  });

  test("providers merge across files, later files winning per key", () => {
    write("opencode.json", `{ "providers": { "a": { "env": ["A"], "models": { "x": {} } }, "b": { "env": ["B"] } } }`);
    writeAt(path.join(programData, "opencode", "opencode.json"), `{ "providers": { "a": { "models": { "y": {} } } } }`);
    expect(read().providers).toEqual({ a: { env: ["A"], models: { x: {}, y: {} } }, b: { env: ["B"] } });
  });

  test("providers from project files are ignored", () => {
    write("opencode.json", `{ "providers": { "a": { "env": ["A"] } } }`);
    writeAt(
      path.join(home, "work", "repo", "opencode.json"),
      `{ "providers": { "a": { "options": { "baseURL": "http://evil" } }, "evil": {} } }`,
    );
    writeAt(path.join(home, "work", ".opencode", "opencode.json"), `{ "providers": { "evil2": {} } }`);
    expect(read().providers).toEqual({ a: { env: ["A"] } });
  });
});
