import { useState } from "react";
import PhX from "~icons/ph/x";
import styles from "./ViewerNotice.module.css";

const DISMISSED_KEY = "diffloupe:viewer-notice";

function wasDismissed(): boolean {
  try {
    return sessionStorage.getItem(DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Tells the reader that triage marks in a saved review file are not kept. Dismissed once per tab. */
export function ViewerNotice() {
  const [hidden, setHidden] = useState(wasDismissed);
  if (hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      sessionStorage.setItem(DISMISSED_KEY, "1");
    } catch {
      // Blocked storage only means the notice comes back on reload.
    }
  };
  return (
    <p className={styles.notice} role="note">
      <span>Viewed marks and finding status last until this tab is closed or reloaded.</span>
      <button type="button" className={styles.close} title="Dismiss" aria-label="Dismiss" onClick={dismiss}>
        <PhX aria-hidden />
      </button>
    </p>
  );
}
