import { WorkerPoolContextProvider } from "@pierre/diffs/react";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker&inline";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import "../tokens.css";
import "../globals.css";
import { formatTarget } from "../lib/format.ts";
import { rootRoute } from "../routes/root.tsx";
import { runRoute } from "../routes/run.tsx";
import { makeStore } from "../store/index.ts";
import { readBakedData } from "./baked-data.ts";
import { registerBakedGrammars } from "./grammars.ts";
import { createViewerHistory } from "./hash-history.ts";

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

const { run } = readBakedData();
registerBakedGrammars(run);
document.title = `${formatTarget(run.target)} · DiffLoupe`;

/** Points the hash at the baked run, keeping any search params, so links made for another round still open. */
function hashForRun(hash: string, runId: string): string | null {
  const path = `/runs/${encodeURIComponent(runId)}`;
  const raw = hash.replace(/^#/, "");
  const q = raw.indexOf("?");
  const current = q === -1 ? raw : raw.slice(0, q);
  if (current === path) return null;
  return `#${path}${q === -1 ? "" : raw.slice(q)}`;
}

const fixed = hashForRun(window.location.hash, run.id);
if (fixed !== null) window.history.replaceState(window.history.state, "", fixed);

const store = makeStore();
const router = createRouter({
  routeTree: rootRoute.addChildren([runRoute]),
  history: createViewerHistory(),
  context: { store },
  scrollRestoration: true,
});

const poolOptions = {
  workerFactory: () => new DiffsWorker(),
  poolSize: Math.min(4, Math.max(1, navigator.hardwareConcurrency - 1)),
  onWorkerError: (event: ErrorEvent | Event) => {
    console.warn("Highlighting worker failed; highlighting on the main thread instead.", event);
  },
};

/**
 * @pierre/diffs highlights on the main thread when there is no pool, and
 * switches to the main thread on its own when the pool fails to start.
 */
function Highlighting({ children }: { children: ReactNode }) {
  if (typeof Worker === "undefined") return children;
  return (
    <WorkerPoolContextProvider poolOptions={poolOptions} highlighterOptions={{}}>
      {children}
    </WorkerPoolContextProvider>
  );
}

createRoot(root).render(
  <StrictMode>
    <Highlighting>
      <Provider store={store}>
        <RouterProvider router={router} />
      </Provider>
    </Highlighting>
  </StrictMode>,
);
