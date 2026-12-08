import type { FetchArgs, FetchBaseQueryError } from "@reduxjs/toolkit/query";
import { type } from "arktype";
import { applyStateOp, emptyState, StateOpError, type StateOp } from "../../review/state-ops.ts";
import { FileStateRequestSchema, FindingStateRequestSchema } from "../../server/types.ts";
import type { RunUserState } from "../../types/review-run.ts";
import type { ViewerData } from "../../types/viewer.ts";
import type { baseQuery as serverBaseQuery } from "../store/base-query.ts";
import { readBakedData } from "./baked-data.ts";

type BaseQuery = typeof serverBaseQuery;
type Result = Awaited<ReturnType<BaseQuery>>;

const fail = (status: number, error: string): Result => ({
  error: { status, data: { error } } satisfies FetchBaseQueryError,
});

/**
 * Answers the run page's API calls from the data baked into a viewer file.
 * Reviewer state lives in memory and starts from the baked state on every load.
 */
export function createStaticBaseQuery(data: ViewerData): BaseQuery {
  const { run, patch } = data;
  const base = `/runs/${encodeURIComponent(run.id)}`;
  let state: RunUserState = data.state ?? emptyState();

  const change = (toOp: () => StateOp | type.errors): Result => {
    const op = toOp();
    if (op instanceof type.errors) return fail(400, op.summary);
    try {
      state = applyStateOp(state, op, run);
      return { data: state };
    } catch (err) {
      if (err instanceof StateOpError) return fail(400, err.message);
      throw err;
    }
  };

  return async (args: string | FetchArgs) => {
    const { url, method = "GET", body } = typeof args === "string" ? { url: args } : args;
    const verb = method.toUpperCase();
    if (verb === "GET") {
      if (url === base) return { data: run };
      if (url === `${base}/diff`) return { data: patch };
      if (url === `${base}/state`) return { data: state };
    }
    if (verb === "PUT") {
      if (url === `${base}/state/files`) {
        return change(() => {
          const req = FileStateRequestSchema(body);
          return req instanceof type.errors ? req : { op: "reviewed", paths: [req.path], value: req.reviewed };
        });
      }
      const prefix = `${base}/state/findings/`;
      if (url.startsWith(prefix)) {
        return change(() => {
          const req = FindingStateRequestSchema(body);
          if (req instanceof type.errors) return req;
          return {
            op: "finding",
            ids: [decodeURIComponent(url.slice(prefix.length))],
            status: req.status,
            reason: req.reason,
            note: req.note,
            at: new Date().toISOString(),
          };
        });
      }
    }
    return fail(404, `${verb} ${url} is not available in a saved review file`);
  };
}

let query: BaseQuery | undefined;

export const baseQuery: BaseQuery = (args, api, extra) => {
  query ??= createStaticBaseQuery(readBakedData());
  return query(args, api, extra);
};
