/**
 * Collects the Shiki grammars the viewer can embed. Used by the viewer build;
 * the CLI only reads the files this produces.
 */
import { bundledLanguages, bundledLanguagesInfo, type BundledLanguage } from "shiki";
import type { GrammarIndex } from "./viewer.ts";

export interface Grammar {
  name: string;
  aliases?: string[];
}

export interface GrammarSet {
  /** Every grammar any language needs, once each, by name. */
  grammars: Map<string, Grammar>;
  /** Language id or alias to the grammar names it needs, in load order. */
  index: GrammarIndex;
}

export async function collectGrammars(languageIds: Iterable<string>): Promise<GrammarSet> {
  const wanted = new Set(languageIds);
  const grammars = new Map<string, Grammar>();
  const index: GrammarIndex = {};
  const infos = bundledLanguagesInfo.filter((info) => wanted.has(info.id));
  const loaded = await Promise.all(
    infos.map(async (info) => {
      const load = Object.hasOwn(bundledLanguages, info.id) ? bundledLanguages[info.id as BundledLanguage] : undefined;
      if (!load) throw new Error(`shiki has no loader for ${info.id}`);
      return { info, grammars: (await load()).default as Grammar[] };
    }),
  );
  for (const { info, grammars: list } of loaded) {
    const names: string[] = [];
    for (const g of list) {
      if (names.includes(g.name)) continue;
      names.push(g.name);
      if (!grammars.has(g.name)) grammars.set(g.name, g);
    }
    for (const key of [info.id, ...(info.aliases ?? [])]) index[key] = names;
  }
  return { grammars, index };
}
