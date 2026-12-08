import type { ReviewRun, RunUserState } from "./review-run.ts";

/** What a viewer file carries in its `dl-data` script: one run, its patch, its saved triage, and who wrote it. */
export interface ViewerData {
  run: ReviewRun;
  patch: string;
  state?: RunUserState;
  version: string;
  generatedAt: string;
}

export const VIEWER_DATA_ID = "dl-data";
export const VIEWER_DATA_PLACEHOLDER = "__DL_DATA__";
export const VIEWER_LANGS_PLACEHOLDER = "<!--__DL_LANGS__-->";
