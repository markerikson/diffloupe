import { describe, expect, test } from "bun:test";
import { needsSavedCredentials, planCredentials, type SavedCredential } from "./credentials.ts";
import type { ReviewModelStage } from "./options.ts";

const saved: SavedCredential[] = [
  { id: "cred_1", integrationID: "anthropic", label: "API key", active: true, value: { type: "key", key: "sk-ant" } },
  { id: "cred_2", integrationID: "openai", label: "ChatGPT", active: true, value: { type: "oauth", access: "x" } },
  { id: "cred_3", integrationID: "groq", label: "API key", active: true, value: { type: "key", key: "gsk" } },
];

function providers(entries: [string, ReviewModelStage[]][]) {
  return new Map(entries);
}

describe("planCredentials", () => {
  test("an environment variable covers the provider", () => {
    const plan = planCredentials({ providers: providers([["anthropic", ["review"]]]), env: { ANTHROPIC_API_KEY: "k" } });
    expect(plan.coverage[0]).toMatchObject({ source: "env", detail: "ANTHROPIC_API_KEY" });
    expect(plan.childEnv).toEqual({});
    expect(plan.imports).toEqual([]);
    expect(plan.errors).toEqual([]);
  });

  test("apiKeys become the provider's env var on the child", () => {
    const plan = planCredentials({
      providers: providers([["openai", ["review"]]]),
      env: {},
      apiKeys: { openai: "sk-o", anthropic: "unused" },
    });
    expect(plan.childEnv).toEqual({ OPENAI_API_KEY: "sk-o" });
    expect(plan.coverage[0]?.source).toBe("config");
  });

  test("Fireworks and NeuralWatt use their OpenCode provider ids", () => {
    const plan = planCredentials({
      providers: providers([
        ["fireworks-ai", ["review"]],
        ["neuralwatt", ["coordinator"]],
      ]),
      env: {},
      apiKeys: { "fireworks-ai": "fw", neuralwatt: "nw" },
    });
    expect(plan.childEnv).toEqual({ FIREWORKS_API_KEY: "fw", NEURALWATT_API_KEY: "nw" });
  });

  test("apiKeys for a provider with no known env var are imported", () => {
    const plan = planCredentials({ providers: providers([["acme", ["review"]]]), env: {}, apiKeys: { acme: "k" } });
    expect(plan.childEnv).toEqual({});
    expect(plan.imports).toEqual([
      { id: "cred_diffloupe_acme", integrationID: "acme", label: "API key", active: true, value: { type: "key", key: "k" } },
    ]);
  });

  test("a providers block env list names the variable", () => {
    const plan = planCredentials({
      providers: providers([["acme", ["review"]]]),
      env: {},
      apiKeys: { acme: "k" },
      userProviders: { acme: { env: ["ACME_KEY"] } },
    });
    expect(plan.childEnv).toEqual({ ACME_KEY: "k" });
  });

  test("saved API keys are imported only for providers in use", () => {
    const plan = planCredentials({ providers: providers([["anthropic", ["review", "coordinator"]]]), env: {}, saved });
    expect(plan.imports.map((c) => c.id)).toEqual(["cred_1"]);
    expect(plan.coverage[0]?.source).toBe("opencode");
  });

  test("OAuth logins are not copied and fail preflight without suggesting another login", () => {
    const plan = planCredentials({ providers: providers([["openai", ["walkthrough"]]]), env: {}, saved });
    expect(plan.imports).toEqual([]);
    expect(plan.errors).toEqual([
      "OpenCode's openai login is not an API key, and DiffLoupe can only copy API keys (used by models.walkthrough). To fix, set OPENAI_API_KEY, or add apiKeys.openai to ~/.config/diffloupe/config.json.",
    ]);
  });

  test("a missing credential for a known provider names it", () => {
    const plan = planCredentials({ providers: providers([["openrouter", ["review", "coordinator"]]]), env: {}, saved: [] });
    expect(plan.errors).toEqual([
      "No credential for provider `openrouter` (used by models.review, models.coordinator). To fix, run `opencode auth login openrouter`, set OPENROUTER_API_KEY, or add apiKeys.openrouter to ~/.config/diffloupe/config.json.",
    ]);
  });

  test("errors for OpenCode's default model say where it came from", () => {
    const plan = planCredentials({
      providers: providers([["openrouter", ["review", "coordinator"]]]),
      env: {},
      saved: [],
      openCodeDefault: { stages: ["review"], hint: "HINT" },
    });
    expect(plan.errors[0]).toEndWith(" HINT");
  });
});

describe("planCredentials for claude-agent", () => {
  const login: SavedCredential = {
    id: "cred_claude",
    integrationID: "claude-agent",
    active: true,
    value: { type: "external", methodID: "claude-login" },
  };

  test("imports the Claude Code login when claude is installed", () => {
    const plan = planCredentials({
      providers: providers([["claude-agent", ["review"]]]),
      env: {},
      saved: [...saved, login],
      claudePath: "/bin/claude",
    });
    expect(plan.errors).toEqual([]);
    expect(plan.imports).toEqual([login]);
    expect(plan.coverage[0]).toMatchObject({ source: "opencode", detail: "Claude Code login (/bin/claude)" });
  });

  test("fails when claude is not installed", () => {
    const plan = planCredentials({ providers: providers([["claude-agent", ["review"]]]), env: {}, saved: [login] });
    expect(plan.imports).toEqual([]);
    expect(plan.errors[0]).toMatch(/`claude` CLI was not found/);
  });

  test("fails without a login, with the default-model hint", () => {
    const plan = planCredentials({
      providers: providers([["claude-agent", ["review"]]]),
      env: {},
      saved,
      claudePath: "/bin/claude",
      openCodeDefault: { stages: ["review"], hint: "HINT" },
    });
    expect(plan.errors).toEqual([
      "OpenCode has no Claude Code login (used by models.review). Connect Claude Agent in OpenCode with /connect, then run DiffLoupe again. HINT",
    ]);
  });

  test("ambient providers and unknown providers do not fail", () => {
    const plan = planCredentials({
      providers: providers([
        ["amazon-bedrock", ["review"]],
        ["acme", ["walkthrough"]],
      ]),
      env: {},
    });
    expect(plan.errors).toEqual([]);
    expect(plan.coverage.map((c) => c.source)).toEqual(["ambient", "none"]);
    expect(plan.warnings[0]).toMatch(/acme/);
  });

  test("a providers block carrying its own apiKey covers the provider", () => {
    const plan = planCredentials({
      providers: providers([["openai", ["review"]]]),
      env: {},
      userProviders: { openai: { settings: { apiKey: "{env:WORK_OPENAI}" } } },
    });
    expect(plan.errors).toEqual([]);
    expect(plan.coverage[0]?.source).toBe("providers");
  });
});

describe("needsSavedCredentials", () => {
  test("false when env and apiKeys cover every provider", () => {
    expect(
      needsSavedCredentials({
        providers: providers([
          ["anthropic", ["review"]],
          ["openai", ["walkthrough"]],
          ["amazon-bedrock", ["coordinator"]],
        ]),
        env: { ANTHROPIC_API_KEY: "k" },
        apiKeys: { openai: "k" },
      }),
    ).toBe(false);
  });

  test("true when a provider is uncovered", () => {
    expect(needsSavedCredentials({ providers: providers([["anthropic", ["review"]]]), env: {} })).toBe(true);
  });
});
