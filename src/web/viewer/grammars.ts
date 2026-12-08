import { getFiletypeFromFileName, registerCustomLanguage } from "@pierre/diffs";
import type { LanguageRegistration } from "shiki";
import type { ReviewRun } from "../../types/review-run.ts";

type Grammar = LanguageRegistration;

/**
 * Registers the grammars baked into the page, one loader per `data-lang`
 * block. Languages the run uses that have no baked grammar get an empty
 * grammar under their own name, so those files render as plain text.
 */
export function registerBakedGrammars(run: Pick<ReviewRun, "files">, doc: Document = document): void {
  const grammarText = new Map<string, string>();
  for (const el of doc.querySelectorAll<HTMLScriptElement>("script[data-grammar]")) {
    grammarText.set(el.dataset.grammar ?? "", el.textContent ?? "");
  }
  const parsed = new Map<string, Grammar>();
  const grammar = (name: string): Grammar[] => {
    const text = grammarText.get(name);
    if (text === undefined) return [];
    let g = parsed.get(name);
    if (!g) {
      g = JSON.parse(text) as Grammar;
      parsed.set(name, g);
    }
    return [g];
  };

  const registered = new Set<string>();
  for (const el of doc.querySelectorAll<HTMLScriptElement>("script[data-lang]")) {
    const lang = el.dataset.lang;
    const names = (el.dataset.grammars ?? "").split(",").filter(Boolean);
    if (!lang || names.length === 0 || registered.has(lang)) continue;
    registered.add(lang);
    registerCustomLanguage(lang, () => Promise.resolve({ default: names.flatMap(grammar) }));
  }

  for (const file of run.files) {
    for (const p of [file.path, file.previousPath]) {
      if (!p) continue;
      const lang = getFiletypeFromFileName(p);
      if (lang === "text" || lang === "ansi" || registered.has(lang)) continue;
      registered.add(lang);
      const plain: Grammar = { name: lang, scopeName: `text.diffloupe-plain.${lang}`, patterns: [], repository: {} };
      registerCustomLanguage(lang, () => Promise.resolve({ default: [plain] }));
    }
  }
}
