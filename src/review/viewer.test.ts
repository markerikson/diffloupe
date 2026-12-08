import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHighlighter, type LanguageRegistration } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { ReviewRun } from "../types/review-run.ts";
import { VIEWER_DATA_ID, VIEWER_DATA_PLACEHOLDER, VIEWER_LANGS_PLACEHOLDER, type ViewerData } from "../types/viewer.ts";
import { loadFixture } from "./__fixtures__/load.ts";
import { runDir, updateState, writeRun } from "./run-store.ts";
import { collectGrammars, type GrammarSet } from "./viewer-grammars.ts";
import { fillViewer, langBlocks, runLanguages, writeViewer } from "./viewer.ts";

const fixture = loadFixture("large-pr");
const run = fixture.build();
const SHELL = `<html><body><script type="application/json" id="${VIEWER_DATA_ID}">${VIEWER_DATA_PLACEHOLDER}</script>\n${VIEWER_LANGS_PLACEHOLDER}\n<script type="module">app()</script></body></html>`;

function dataBlock(html: string): string {
  const open = `<script type="application/json" id="${VIEWER_DATA_ID}">`;
  const start = html.indexOf(open) + open.length;
  return html.slice(start, html.indexOf("</script>", start));
}

const withFiles = (paths: string[]): Pick<ReviewRun, "files"> => ({
  files: paths.map((p) => {
    const { previousPath: _, ...file } = run.files[0]!;
    return { ...file, path: p };
  }),
});

describe("fillViewer", () => {
  const patch = "+const a = '</script><script>alert(1)</script>';\n+<!-- x --> $& $' $` $1\n";
  const data: ViewerData = { run, patch, version: "1.2.3", generatedAt: "2026-12-08T00:00:00.000Z" };

  test("embeds the data so the script element cannot be closed or commented out by its content", () => {
    const html = fillViewer(SHELL, data, "");
    const block = dataBlock(html);
    expect(block).not.toContain("<");
    expect(JSON.parse(block)).toEqual(data);
  });

  test("keeps $ patterns in the patch literal", () => {
    const parsed = JSON.parse(dataBlock(fillViewer(SHELL, data, ""))) as ViewerData;
    expect(parsed.patch).toContain("$& $' $` $1");
  });

  test("puts the grammar blocks where the placeholder was", () => {
    const html = fillViewer(SHELL, data, "<script data-lang=\"x\"></script>");
    expect(html).not.toContain(VIEWER_LANGS_PLACEHOLDER);
    expect(html).toContain('</script>\n<script data-lang="x"></script>\n<script type="module">');
  });

  test("throws when a placeholder is missing or repeated", () => {
    expect(() => fillViewer(SHELL.replace(VIEWER_DATA_PLACEHOLDER, ""), data, "")).toThrow(VIEWER_DATA_PLACEHOLDER);
    expect(() => fillViewer(SHELL + VIEWER_DATA_PLACEHOLDER, data, "")).toThrow(VIEWER_DATA_PLACEHOLDER);
    expect(() => fillViewer(SHELL.replace(VIEWER_LANGS_PLACEHOLDER, ""), data, "")).toThrow(VIEWER_LANGS_PLACEHOLDER);
    expect(() => fillViewer(SHELL + VIEWER_LANGS_PLACEHOLDER, data, "")).toThrow(VIEWER_LANGS_PLACEHOLDER);
  });
});

describe("grammars", () => {
  let set: GrammarSet;
  const read = (name: string) => JSON.stringify(set.grammars.get(name));

  beforeAll(async () => {
    set = await collectGrammars(["tsx", "typescript", "vue", "yaml", "shellscript", "make"]);
  });

  test("a language embeds the closure of its grammars once each", () => {
    const langs = runLanguages(withFiles(["a.tsx", "b.vue", "c.ts", "notes.unknownext"]));
    expect([...langs].sort()).toEqual(["text", "tsx", "typescript", "vue"]);
    const html = langBlocks(langs, set.index, read);
    const grammarNames = [...html.matchAll(/data-grammar="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(grammarNames).size).toBe(grammarNames.length);
    expect(grammarNames).toContain("tsx");
    expect(grammarNames).toContain("vue");
    expect(grammarNames).toContain("css");
    expect(grammarNames).toContain("typescript");
    expect(html).not.toContain('data-lang="text"');
    expect(html).toContain('data-lang="tsx" data-grammars="tsx"');
  });

  test("grammar JSON is escaped for the script element", () => {
    const html = langBlocks(["vue"], set.index, read);
    for (const m of html.matchAll(/data-grammar="[^"]+">(.*?)<\/script>/g)) expect(m[1]).not.toContain("<");
  });

  // The highlighter looks a language up by the name it was requested under, which for these
  // files is an alias, so the embedded grammars have to declare it.
  test("file names that map to an alias load under that alias", async () => {
    const langs = runLanguages(withFiles(["a.yml", "b.sh", "Makefile", "c.ts"]));
    expect([...langs].sort()).toEqual(["makefile", "typescript", "yml", "zsh"]);
    await Promise.all(
      [...langs].map(async (lang) => {
        const grammars = (set.index[lang] ?? []).map((n) => set.grammars.get(n)!);
        expect(grammars.length).toBeGreaterThan(0);
        const highlighter = await createHighlighter({
          themes: [],
          langs: grammars as LanguageRegistration[],
          engine: createJavaScriptRegexEngine(),
        });
        expect(() => highlighter.getLanguage(lang)).not.toThrow();
        highlighter.dispose();
      }),
    );
  });
});

describe("writeViewer", () => {
  let tmp = "";
  const saved = process.env.XDG_DATA_HOME;

  beforeAll(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), "diffloupe-viewer-"));
    process.env.XDG_DATA_HOME = tmp;
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = saved;
    await rm(tmp, { recursive: true, force: true });
  });

  test("fills the shell with the saved run, its patch and the grammars its files use", async () => {
    const viewerDir = path.join(tmp, "viewer");
    await mkdir(path.join(viewerDir, "viewer-langs"), { recursive: true });
    await writeFile(path.join(viewerDir, "viewer.html"), SHELL);
    const { grammars, index } = await collectGrammars(["typescript", "tsx", "json", "markdown", "yaml"]);
    await writeFile(path.join(viewerDir, "viewer-langs", "index.json"), JSON.stringify(index));
    await Promise.all(
      [...grammars].map(([name, g]) => writeFile(path.join(viewerDir, "viewer-langs", `${name}.json`), JSON.stringify(g))),
    );

    await mkdir(runDir(run.id), { recursive: true });
    await writeRun(run);
    await writeFile(path.join(runDir(run.id), "diff.patch"), fixture.patch);
    const reviewed = run.files[0]!.path;
    const state = await updateState(run.id, { op: "reviewed", paths: [reviewed], value: true });

    const out = path.join(tmp, "out", `${run.id}.html`);
    expect(await writeViewer(run.id, out, viewerDir)).toBe(out);
    const html = await readFile(out, "utf8");
    const data = JSON.parse(dataBlock(html)) as ViewerData;
    expect(data.run.id).toBe(run.id);
    expect(data.patch).toBe(fixture.patch);
    expect(data.state).toEqual(state);
    const embedded = [...html.matchAll(/data-lang="([^"]+)"/g)].map((m) => m[1]);
    expect(embedded.length).toBeGreaterThan(0);
    for (const lang of embedded) expect(runLanguages(run).has(lang!)).toBe(true);
  });

  test("returns null when the viewer is not built", async () => {
    expect(await writeViewer(run.id, path.join(tmp, "none.html"), null)).toBeNull();
  });
});
