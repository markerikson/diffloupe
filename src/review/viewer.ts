/**
 * Writes the single-file review viewer: the prebuilt `viewer.html` shell
 * filled with one run, its patch, and the Shiki grammars its files need.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getFiletypeFromFileName } from "@pierre/diffs";
import type { ReviewRun } from "../types/review-run.ts";
import { VIEWER_DATA_PLACEHOLDER, VIEWER_LANGS_PLACEHOLDER, type ViewerData } from "../types/viewer.ts";
import { VERSION } from "../version.ts";
import { loadRun, loadState, runDir } from "./run-store.ts";

export type { ViewerData };

export function viewerFileName(runId: string): string {
  return `${runId}.html`;
}

/** Grammar names each language or alias needs, from `viewer-langs/index.json`. */
export type GrammarIndex = Record<string, string[]>;

/** JSON that is safe inside a `<script>` element: no `<` survives, so no `</script>` or `<!--`. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function fillOnce(html: string, placeholder: string, value: string): string {
  const parts = html.split(placeholder);
  if (parts.length !== 2) {
    throw new Error(`viewer shell must contain ${placeholder} exactly once, found ${parts.length - 1}`);
  }
  return parts.join(value);
}

/**
 * Fills the shell's data and grammar placeholders. The escaped data has no
 * `<`, so it can't contain the grammar placeholder filled after it.
 */
export function fillViewer(shell: string, data: ViewerData, langBlocks: string): string {
  return fillOnce(fillOnce(shell, VIEWER_DATA_PLACEHOLDER, scriptJson(data)), VIEWER_LANGS_PLACEHOLDER, langBlocks);
}

/** The highlighter language for each file path in the run, as the viewer resolves it. */
export function runLanguages(run: Pick<ReviewRun, "files">): Set<string> {
  const langs = new Set<string>();
  for (const file of run.files) {
    for (const p of [file.path, file.previousPath]) {
      if (p) langs.add(getFiletypeFromFileName(p));
    }
  }
  return langs;
}

/**
 * The `<script>` blocks for the run's languages: one `data-lang` block per
 * language naming its grammars, then each needed grammar once.
 * Languages with no bundled grammar get nothing and show as plain text.
 */
export function langBlocks(langs: Iterable<string>, index: GrammarIndex, readGrammar: (name: string) => string): string {
  const blocks: string[] = [];
  const needed: string[] = [];
  for (const lang of [...langs].sort()) {
    const names = Object.hasOwn(index, lang) ? index[lang] : undefined;
    if (!names?.length) continue;
    blocks.push(`<script type="application/json" data-lang="${lang}" data-grammars="${names.join(",")}"></script>`);
    for (const name of names) if (!needed.includes(name)) needed.push(name);
  }
  for (const name of needed) {
    const json = scriptJson(JSON.parse(readGrammar(name)));
    blocks.push(`<script type="application/json" data-grammar="${name}">${json}</script>`);
  }
  return blocks.join("\n");
}

/**
 * Where `viewer.html` and `viewer-langs/` live: `DIFFLOUPE_VIEWER_DIR`, else
 * beside the bundled CLI, else `dist/` from a source checkout. Null when the
 * viewer was not built.
 */
export function findViewerDir(moduleDir: string = import.meta.dir): string | null {
  const fromEnv = process.env.DIFFLOUPE_VIEWER_DIR;
  const candidates = fromEnv ? [fromEnv] : [moduleDir, path.resolve(moduleDir, "../../dist")];
  return candidates.find((d) => existsSync(path.join(d, "viewer.html"))) ?? null;
}

/** Fills the viewer for a saved run and writes it to `outFile`. Returns null when the shell is not installed. */
export async function writeViewer(runId: string, outFile: string, viewerDir = findViewerDir()): Promise<string | null> {
  if (!viewerDir) return null;
  const langsDir = path.join(viewerDir, "viewer-langs");
  const [shell, indexText, run, patch, state] = await Promise.all([
    readFile(path.join(viewerDir, "viewer.html"), "utf8"),
    readFile(path.join(langsDir, "index.json"), "utf8"),
    loadRun(runId),
    readFile(path.join(runDir(runId), "diff.patch"), "utf8"),
    loadState(runId),
  ]);
  const index = JSON.parse(indexText) as GrammarIndex;
  const langs = runLanguages(run);
  const names = new Set([...langs].flatMap((l) => (Object.hasOwn(index, l) ? (index[l] ?? []) : [])));
  const grammars = new Map(
    await Promise.all([...names].map(async (n) => [n, await readFile(path.join(langsDir, `${n}.json`), "utf8")] as const)),
  );
  const data: ViewerData = { run, patch, state, version: VERSION, generatedAt: new Date().toISOString() };
  const html = fillViewer(shell, data, langBlocks(langs, index, (n) => grammars.get(n) ?? "{}"));
  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, html);
  return outFile;
}
