// Builds the single-file review viewer: dist/viewer.html (the app with two placeholders for the
// run data and grammar blocks) plus dist/viewer-langs/, one JSON file per Shiki grammar and an
// index from language name or alias to the grammars it needs.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";
import { collectGrammars } from "../src/review/viewer-grammars.ts";
import { VIEWER_DATA_PLACEHOLDER, VIEWER_LANGS_PLACEHOLDER } from "../src/types/viewer.ts";
import { HIGHLIGHTED_LANGUAGES } from "../src/web/vite.config.ts";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const buildDir = join(dist, "viewer-build");
const langsDir = join(dist, "viewer-langs");

await build({ configFile: join(root, "src/web/vite.viewer.config.ts"), logLevel: "warn" });

const assets = readdirSync(join(buildDir, "assets"));
const only = (ext: string): string => {
  const matches = assets.filter((f) => f.endsWith(ext));
  if (matches.length !== 1) throw new Error(`expected one ${ext} file in the viewer build, found ${matches.join(", ") || "none"}`);
  return readFileSync(join(buildDir, "assets", matches[0] ?? ""), "utf8");
};
const js = only(".js");
const css = only(".css");

// An inline <script> ends at the first "</script", and "<!--" followed by "<script" changes where
// it ends. The bundle only has these inside string, template and regex literals, where "\x3C"
// means the same "<".
const safeJs = js.replace(/<(?=!--|\/?script)/gi, "\\x3C");
new Bun.Transpiler({ loader: "js" }).transformSync(safeJs);
if (/<\/style/i.test(css)) throw new Error("the viewer CSS contains </style");

let html = readFileSync(join(buildDir, "index.html"), "utf8");
const scriptTag = /<script type="module" crossorigin src="[^"]+"><\/script>/;
const styleTag = /<link rel="stylesheet" crossorigin href="[^"]+">/;
if (!scriptTag.test(html) || !styleTag.test(html)) throw new Error("viewer index.html is missing its script or stylesheet tag");
html = html.replace(scriptTag, () => "").replace(styleTag, () => `<style>${css}</style>`);
// The app script goes last so it never contains the placeholders the CLI searches for.
for (const placeholder of [VIEWER_DATA_PLACEHOLDER, VIEWER_LANGS_PLACEHOLDER]) {
  const count = html.split(placeholder).length - 1;
  if (count !== 1) throw new Error(`viewer shell has ${count} copies of ${placeholder}`);
}
html = html.replace("</body>", () => `<script type="module">${safeJs}</script>\n</body>`);
writeFileSync(join(dist, "viewer.html"), html);

rmSync(langsDir, { recursive: true, force: true });
mkdirSync(langsDir, { recursive: true });
const { grammars, index } = await collectGrammars(HIGHLIGHTED_LANGUAGES);
let langBytes = 0;
for (const [name, grammar] of grammars) {
  const json = JSON.stringify(grammar);
  langBytes += Buffer.byteLength(json);
  writeFileSync(join(langsDir, `${name}.json`), json);
}
writeFileSync(join(langsDir, "index.json"), JSON.stringify(index));

rmSync(buildDir, { recursive: true, force: true });

const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
console.log(`viewer.html ${kb(Buffer.byteLength(html))}; ${grammars.size} grammars ${kb(langBytes)} in viewer-langs/`);
