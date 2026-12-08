import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Glob } from "bun";

const webDir = path.resolve(import.meta.dir, "..");
const RAW_HTML = /dangerouslySetInnerHTML|\.(?:inner|outer)HTML\s*=|insertAdjacentHTML/;

describe("raw HTML in the web UI", () => {
  // The review viewer runs inline script on GitHub's shared artifact origin with
  // pull request text inside it. That text must only reach the page as React
  // text or Shiki's escaped output.
  test("no source file renders a string as HTML", async () => {
    const offenders: string[] = [];
    for await (const file of new Glob("**/*.{ts,tsx}").scan(webDir)) {
      if (file.endsWith(".test.ts")) continue;
      const text = await readFile(path.join(webDir, file), "utf8");
      if (RAW_HTML.test(text)) offenders.push(file);
    }
    expect(offenders, "raw HTML rendering is unsafe in the review viewer (src/web/viewer)").toEqual([]);
  });
});
