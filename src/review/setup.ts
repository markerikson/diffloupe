/**
 * Models and credentials for a review, resolved before anything is written.
 * Shared by `prepareRun` and `diffloupe doctor`.
 */
import type { DiffLoupeConfig } from "../services/config.ts";
import type { ReviewRun } from "../types/review-run.ts";
import type { ReviewConfig } from "./core/config.ts";
import {
  exportSavedCredentials,
  needsSavedCredentials,
  planCredentials,
  type CredentialPlan,
  type SavedCredential,
} from "./credentials.ts";
import {
  CLAUDE_AGENT_PROVIDER,
  checkClaudeModels,
  findClaude,
  openCodeDatabasePath,
  readClaudeCatalog,
  type ClaudeCatalog,
  type ClaudeCatalogCheck,
} from "./claude-agent.ts";
import { checkModels, readModelCatalog, type CatalogCheck, type CatalogModel } from "./model-catalog.ts";
import {
  describeSource,
  MODEL_STAGES,
  STAGE_SETTING,
  providersInUse,
  resolveModels,
  resolveProvider,
  type ModelSource,
  type OpenCodeDefault,
  type ResolvedModels,
} from "./models.ts";
import { describeConfigFile, readOpenCodeUserConfig, type OpenCodeUserConfig } from "./opencode-user.ts";
import type { ReviewModelStage } from "./options.ts";
import type { ReviewSettings } from "./settings.ts";

export interface RunSetup {
  provider: string;
  models: ResolvedModels;
  openCodeUser: OpenCodeUserConfig;
  credentials: CredentialPlan;
  /** Undefined when the catalog could not be read. */
  catalog?: CatalogCheck;
  /** Set when a stage uses `claude-agent`. */
  claude?: ClaudeCatalogCheck;
  /** The `claude` executable, when a stage uses `claude-agent` and it was found. */
  claudePath?: string;
}

export interface RunSetupOptions {
  cli?: { models?: Partial<Record<ReviewModelStage, string>>; effort?: string };
  settings?: ReviewSettings;
  userConfig: DiffLoupeConfig;
  env?: NodeJS.ProcessEnv;
  /** The directory reviews run in; OpenCode's project config is read from here up. Default: the current directory. */
  cwd?: string;
  /** Replaces reading the user's OpenCode config. */
  openCodeUser?: OpenCodeUserConfig;
  /** Replaces looking for the `claude` executable. */
  findClaude?: () => string | undefined;
  /** Replaces reading the saved `claude-agent` model list. */
  readClaudeCatalog?: () => ClaudeCatalog | undefined;
  /** Replaces `opencode auth export`. */
  exportCredentials?: () => Promise<SavedCredential[] | undefined>;
  /** Replaces asking OpenCode for its model catalog; return undefined to skip the check. */
  readCatalog?: () => Promise<CatalogModel[] | undefined>;
  /** The stages that will run; credentials and the catalog are checked only for these. Default: all. */
  stages?: readonly ReviewModelStage[];
}

/** Where the OpenCode default model was set, and how to override it, for stages that use it. */
export function openCodeDefaultHint(
  models: ResolvedModels,
  stages: readonly ReviewModelStage[],
  openCodeUser: OpenCodeUserConfig,
): OpenCodeDefault | undefined {
  const using = stages.filter((s) => models[s].source === "opencode");
  const stage = using[0];
  if (!stage || !openCodeUser.modelFile) return undefined;
  return {
    stages: using,
    hint:
      `\`${openCodeUser.model}\` is OpenCode's default model, set in ${describeConfigFile(openCodeUser.modelFile)}. ` +
      `To review with another model, pass --model ${stage}=<provider/model>, set \`${STAGE_SETTING[stage]}\` in ` +
      `~/.config/diffloupe/config.json, or set \`opencode.useDefaultModel\` to false there.`,
  };
}

export async function resolveRunSetup(opts: RunSetupOptions): Promise<RunSetup> {
  const env = opts.env ?? process.env;
  const stages = opts.stages ?? MODEL_STAGES;
  const openCodeUser = opts.openCodeUser ?? readOpenCodeUserConfig({ env, ...(opts.cwd ? { cwd: opts.cwd } : {}) });
  const settings = opts.settings ?? {};
  const inputs = {
    env,
    ...(opts.cli ? { cli: opts.cli } : {}),
    settings,
    config: opts.userConfig,
    ...(openCodeUser.model ? { openCodeModel: openCodeUser.model } : {}),
  };
  const models = resolveModels(inputs);
  const openCodeDefault = openCodeDefaultHint(models, stages, openCodeUser);
  const providers = providersInUse(models, stages);
  const usesClaude = providers.has(CLAUDE_AGENT_PROVIDER);
  const claudePath = usesClaude ? (opts.findClaude ?? (() => findClaude(env)))() : undefined;
  const credentialInputs = {
    providers,
    env,
    ...(opts.userConfig.apiKeys ? { apiKeys: opts.userConfig.apiKeys } : {}),
    ...(openCodeUser.providers ? { userProviders: openCodeUser.providers } : {}),
    ...(claudePath ? { claudePath } : {}),
    ...(openCodeDefault ? { openCodeDefault } : {}),
  };
  const saved = needsSavedCredentials(credentialInputs)
    ? await (opts.exportCredentials ?? (() => exportSavedCredentials(env)))()
    : undefined;
  const credentials = planCredentials({ ...credentialInputs, ...(saved ? { saved } : {}) });
  const catalogModels = await (opts.readCatalog ?? (() => readModelCatalog()))();
  let claude: ClaudeCatalogCheck | undefined;
  if (usesClaude) {
    const dbPath = openCodeDatabasePath(env);
    const catalog = (opts.readClaudeCatalog ?? (() => readClaudeCatalog(dbPath)))();
    claude = checkClaudeModels(models, stages, catalog, dbPath, openCodeDefault);
  }
  return {
    provider: resolveProvider(inputs),
    models,
    openCodeUser,
    credentials,
    ...(catalogModels ? { catalog: checkModels(models, catalogModels, stages, openCodeDefault) } : {}),
    ...(claude ? { claude } : {}),
    ...(claudePath ? { claudePath } : {}),
  };
}

/** Errors that stop a review before it starts. */
export function setupErrors(setup: RunSetup): string[] {
  return [...setup.credentials.errors, ...(setup.catalog?.errors ?? []), ...(setup.claude?.errors ?? [])];
}

/** Stages whose model reports no cost, so `--max-cost` cannot count their spend. */
export function zeroCostStages(setup: RunSetup): ReviewModelStage[] {
  return [...new Set([...(setup.catalog?.zeroCost ?? []), ...(setup.claude?.zeroCost ?? [])])];
}

/** Where a stage's model came from, naming the OpenCode config file for OpenCode's default model. */
export function describeModelSource(source: ModelSource, openCodeUser: OpenCodeUserConfig): string {
  const label = describeSource(source);
  return source === "opencode" && openCodeUser.modelFile ? `${label}, from ${describeConfigFile(openCodeUser.modelFile)}` : label;
}

/** The `--max-cost` line for a run. Stages whose models report no cost count as $0 against the limit. */
export function costLimitNote(
  maxCostUsd: number,
  stages: readonly ReviewModelStage[],
  zeroCost: readonly ReviewModelStage[],
): string {
  const limit = `cost limit $${maxCostUsd.toFixed(2)}`;
  const free = stages.filter((s) => zeroCost.includes(s));
  if (!free.length) return limit;
  if (free.length === stages.length) {
    return `${limit} not enforced: the models report no cost (a Claude subscription or free model)`;
  }
  return `${limit} counts only ${stages.filter((s) => !free.includes(s)).join(", ")}; ${free.join(", ")} report no cost`;
}

/** Review-core config for a resolved setup. Effort is already in each model's `#variant`. */
export function setupConfig(setup: RunSetup): Partial<ReviewConfig> {
  return {
    provider: setup.provider,
    model: setup.models.review.model,
    modelMerge: setup.models.coordinator.model,
    modelWalk: setup.models.walkthrough.model,
    modelIntent: setup.models.intent.model,
    effort: "",
    effortAux: "",
    providers: setup.openCodeUser.providers ?? {},
    childEnv: setup.credentials.childEnv,
    authImport: setup.credentials.imports.length ? JSON.stringify(setup.credentials.imports) : "",
    pluginStorage: setup.claude?.seed.length ? JSON.stringify(setup.claude.seed) : "",
  };
}

export function runModels(
  setup: RunSetup,
  stages: readonly ReviewModelStage[] = MODEL_STAGES,
): NonNullable<ReviewRun["meta"]["models"]> {
  const out: NonNullable<ReviewRun["meta"]["models"]> = {};
  for (const stage of stages) {
    out[stage] = { model: setup.models[stage].model, source: setup.models[stage].source };
  }
  return out;
}
