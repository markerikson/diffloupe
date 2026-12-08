import { VIEWER_DATA_ID, type ViewerData } from "../../types/viewer.ts";

let cached: ViewerData | undefined;

/** The run, patch and version baked into the page's `dl-data` script, parsed once. */
export function readBakedData(): ViewerData {
  if (cached) return cached;
  const text = document.getElementById(VIEWER_DATA_ID)?.textContent;
  if (!text) throw new Error("This file has no review data in it.");
  cached = JSON.parse(text) as ViewerData;
  return cached;
}
