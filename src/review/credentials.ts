/**
 * Credentials for the providers a review's models use.
 *
 * OpenCode runs with relocated data directories, so it never sees the user's
 * own login. Per provider, first match wins:
 * 1. an environment variable OpenCode reads for that provider, inherited by the child
 * 2. `apiKeys.<provider>` in ~/.config/diffloupe/config.json, set as that
 *    provider's environment variable on the child only
 * 3. an API key saved with `opencode auth login`, read with `opencode auth export`
 *    and imported into each call's private data directory
 *
 * OAuth logins are not copied. The Claude Code login used by `claude-agent`
 * holds no secret, so it is copied; the `claude` CLI then authenticates.
 * Providers that authenticate from the machine (Bedrock, Vertex, local
 * servers) are not checked.
 */
import { CLAUDE_AGENT_PROVIDER, CLAUDE_LOGIN_METHOD } from "./claude-agent.ts";
import { run } from "./core/lib/proc.ts";
import type { ReviewModelStage } from "./options.ts";
import { STAGE_SETTING, withDefaultHint, type OpenCodeDefault } from "./models.ts";

/** Environment variables OpenCode reads a key from, for the common providers. */
export const PROVIDER_ENV: Record<string, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  google: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  xai: ["XAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  togetherai: ["TOGETHER_AI_API_KEY"],
  "fireworks-ai": ["FIREWORKS_API_KEY"],
  neuralwatt: ["NEURALWATT_API_KEY"],
  opencode: ["OPENCODE_API_KEY"],
};

/** Providers whose credentials come from the machine rather than a key. */
export const AMBIENT_PROVIDERS = new Set([
  "amazon-bedrock",
  "google-vertex",
  "google-vertex-anthropic",
  "ollama",
  "lmstudio",
  "vllm",
]);

/** One entry of `opencode auth export`. */
export interface SavedCredential {
  id: string;
  integrationID: string;
  label?: string;
  active?: boolean;
  value: { type: string; key?: string; [field: string]: unknown };
}

export type CredentialSource = "env" | "config" | "opencode" | "providers" | "ambient" | "none";

export interface ProviderCoverage {
  provider: string;
  stages: ReviewModelStage[];
  source: CredentialSource;
  /** The variable, file or entry that covers it. Never the key itself. */
  detail: string;
}

export interface CredentialPlan {
  /** Added to the environment of every OpenCode child. */
  childEnv: Record<string, string>;
  /** Imported into every call's data directory before OpenCode starts. */
  imports: SavedCredential[];
  coverage: ProviderCoverage[];
  warnings: string[];
  /** One per provider with no credential; preflight fails on any. */
  errors: string[];
}

export interface CredentialInputs {
  providers: Map<string, ReviewModelStage[]>;
  env: NodeJS.ProcessEnv;
  apiKeys?: Record<string, string>;
  /** The `providers` block of the user's OpenCode config. */
  userProviders?: Record<string, unknown>;
  /** `opencode auth export`; undefined when it was not read or failed. */
  saved?: SavedCredential[];
  /** The `claude` executable, when `claude-agent` is in use. */
  claudePath?: string;
  /** Appended to errors for stages whose model is OpenCode's default model. */
  openCodeDefault?: OpenCodeDefault;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Environment variable names for a provider: the user's `providers.<id>.env`, then the built-in table. */
export function envNamesFor(provider: string, userProviders?: Record<string, unknown>): string[] {
  const entry = userProviders?.[provider];
  const own = isRecord(entry) && Array.isArray(entry.env) ? entry.env.filter((e) => typeof e === "string") : [];
  return [...new Set([...own, ...(PROVIDER_ENV[provider] ?? [])])];
}

/** True when the user's `providers` block carries a key for the provider itself. */
function providerBlockHasKey(provider: string, userProviders?: Record<string, unknown>): boolean {
  const entry = userProviders?.[provider];
  if (!isRecord(entry)) return false;
  for (const holder of [entry.settings, entry.options]) {
    if (isRecord(holder) && typeof holder.apiKey === "string" && holder.apiKey) return true;
  }
  return false;
}

/** Whether any provider needs `opencode auth export` to be read at all. */
export function needsSavedCredentials(inputs: Omit<CredentialInputs, "saved">): boolean {
  for (const provider of inputs.providers.keys()) {
    if (AMBIENT_PROVIDERS.has(provider)) continue;
    if (envNamesFor(provider, inputs.userProviders).some((n) => inputs.env[n])) continue;
    if (inputs.apiKeys?.[provider]) continue;
    return true;
  }
  return false;
}

function usedBy(stages: ReviewModelStage[]): string {
  return stages.map((s) => STAGE_SETTING[s]).join(", ");
}

function missingMessage(provider: string, stages: ReviewModelStage[], envNames: string[], hasLogin: boolean): string {
  const fixes = [
    ...(hasLogin ? [] : [`run \`opencode auth login ${provider}\``]),
    ...(envNames[0] ? [`set ${envNames[0]}`] : []),
    `add apiKeys.${provider} to ~/.config/diffloupe/config.json`,
  ];
  const last = fixes.pop();
  const list = fixes.length ? `${fixes.join(", ")}, or ${last}` : last;
  const lead = hasLogin
    ? `OpenCode's ${provider} login is not an API key, and DiffLoupe can only copy API keys`
    : `No credential for provider \`${provider}\``;
  return `${lead} (used by ${usedBy(stages)}). To fix, ${list}.`;
}

function planClaudeAgent(inputs: CredentialInputs, stages: ReviewModelStage[], plan: CredentialPlan): void {
  const provider = CLAUDE_AGENT_PROVIDER;
  const login = (inputs.saved ?? []).find(
    (c) => c.integrationID === provider && c.value?.type === "external" && c.value.methodID === CLAUDE_LOGIN_METHOD,
  );
  const fail = (message: string) => {
    plan.coverage.push({ provider, stages, source: "none", detail: "" });
    plan.errors.push(withDefaultHint(message, stages, inputs.openCodeDefault));
  };
  if (!login) {
    fail(
      inputs.saved
        ? `OpenCode has no Claude Code login (used by ${usedBy(stages)}). Connect Claude Agent in OpenCode with /connect, then run DiffLoupe again.`
        : `Could not read OpenCode's logins with \`opencode auth export\`, so the Claude Code login (used by ${usedBy(stages)}) can't be copied.`,
    );
    return;
  }
  if (!inputs.claudePath) {
    fail(
      `Claude Code's \`claude\` CLI was not found on PATH or in OPENCODE_CLAUDE_PATH (used by ${usedBy(stages)}). ` +
        "Install Claude Code and run `claude auth login`.",
    );
    return;
  }
  plan.imports.push({ ...login, active: true });
  plan.coverage.push({ provider, stages, source: "opencode", detail: `Claude Code login (${inputs.claudePath})` });
}

export function planCredentials(inputs: CredentialInputs): CredentialPlan {
  const plan: CredentialPlan = { childEnv: {}, imports: [], coverage: [], warnings: [], errors: [] };
  for (const [provider, stages] of inputs.providers) {
    if (provider === CLAUDE_AGENT_PROVIDER) {
      planClaudeAgent(inputs, stages, plan);
      continue;
    }
    const cover = (source: CredentialSource, detail: string) =>
      plan.coverage.push({ provider, stages, source, detail });
    const envNames = envNamesFor(provider, inputs.userProviders);

    const fromEnv = envNames.find((n) => inputs.env[n]);
    if (fromEnv) {
      cover("env", fromEnv);
      continue;
    }

    const key = inputs.apiKeys?.[provider];
    if (key) {
      const name = envNames[0];
      if (name) {
        plan.childEnv[name] = key;
      } else {
        plan.imports.push({
          id: `cred_diffloupe_${provider.replace(/[^\w-]/g, "_")}`,
          integrationID: provider,
          label: "API key",
          active: true,
          value: { type: "key", key },
        });
      }
      cover("config", `apiKeys.${provider}`);
      continue;
    }

    const saved = (inputs.saved ?? []).filter((c) => c.integrationID === provider);
    const keys = saved.filter((c) => c.value?.type === "key" && typeof c.value.key === "string");
    if (keys.length) {
      const chosen = keys.find((c) => c.active) ?? keys[0];
      if (chosen) plan.imports.push({ ...chosen, active: true });
      cover("opencode", "opencode auth login");
      continue;
    }
    const hasOAuth = saved.length > 0;

    if (providerBlockHasKey(provider, inputs.userProviders)) {
      cover("providers", `providers.${provider} in the OpenCode config`);
      continue;
    }
    if (AMBIENT_PROVIDERS.has(provider)) {
      cover("ambient", "credentials from the machine");
      continue;
    }

    cover("none", "");
    if (PROVIDER_ENV[provider] || hasOAuth) {
      plan.errors.push(withDefaultHint(missingMessage(provider, stages, envNames, hasOAuth), stages, inputs.openCodeDefault));
    } else {
      plan.warnings.push(
        `No credential found for provider \`${provider}\`; assuming OpenCode can reach it without one. ` +
          `If the review fails to authenticate, add apiKeys.${provider} to ~/.config/diffloupe/config.json.`,
      );
    }
  }
  return plan;
}

/** `opencode auth export` from the user's own environment. Undefined when it fails. */
export async function exportSavedCredentials(env: NodeJS.ProcessEnv = process.env): Promise<SavedCredential[] | undefined> {
  try {
    const res = await run("opencode", ["auth", "export"], { env, allowFail: true, timeoutMs: 20_000 });
    if (res.code !== 0) return undefined;
    const parsed: unknown = JSON.parse(res.stdout);
    if (!Array.isArray(parsed)) return undefined;
    return parsed.filter(
      (c): c is SavedCredential =>
        isRecord(c) && typeof c.id === "string" && typeof c.integrationID === "string" && isRecord(c.value),
    );
  } catch {
    return undefined;
  }
}
