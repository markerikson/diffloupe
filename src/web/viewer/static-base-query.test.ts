import { describe, expect, test } from "bun:test";
import type { BaseQueryApi } from "@reduxjs/toolkit/query";
import { loadFixture } from "../../review/__fixtures__/load.ts";
import { createStaticBaseQuery } from "./static-base-query.ts";

function setup() {
  const fixture = loadFixture("large-pr");
  const run = fixture.build();
  const query = createStaticBaseQuery({ run, patch: fixture.patch, version: "0.0.0", generatedAt: "2026-12-08T00:00:00.000Z" });
  const api = {} as BaseQueryApi;
  const call = async (args: Parameters<typeof query>[0]) => query(args, api, {});
  return { run, patch: fixture.patch, call, base: `/runs/${encodeURIComponent(run.id)}` };
}

describe("createStaticBaseQuery", () => {
  test("GET answers the run, the patch as text, and an empty state", async () => {
    const { run, patch, call, base } = setup();
    expect(await call(base)).toEqual({ data: run });
    expect(await call({ url: `${base}/diff`, responseHandler: "text" })).toEqual({ data: patch });
    expect(await call(`${base}/state`)).toEqual({ data: { reviewedFiles: {}, findingStatus: {}, comments: [] } });
  });

  test("PUT files marks a file viewed and keeps it for later GETs", async () => {
    const { run, call, base } = setup();
    const file = run.files[0]!;
    const res = await call({ url: `${base}/state/files`, method: "PUT", body: { path: file.path, reviewed: true } });
    expect(res.data).toMatchObject({ reviewedFiles: { [file.path]: expect.any(String) } });
    expect((await call(`${base}/state`)).data).toEqual(res.data);
    const off = await call({ url: `${base}/state/files`, method: "PUT", body: { path: file.path, reviewed: false } });
    expect(off.data).toMatchObject({ reviewedFiles: {} });
  });

  test("PUT findings sets a finding's status, with the dismissal note", async () => {
    const { run, call, base } = setup();
    const id = run.findings[0]!.id;
    const url = `${base}/state/findings/${encodeURIComponent(id)}`;
    const res = await call({ url, method: "PUT", body: { status: "dismissed", reason: "wrong", note: "n" } });
    expect(res.data).toMatchObject({
      findingStatus: { [id]: "dismissed" },
      findingNotes: { [id]: { reason: "wrong", note: "n" } },
    });
    const accepted = await call({ url, method: "PUT", body: { status: "accepted" } });
    expect(accepted.data).toMatchObject({ findingStatus: { [id]: "accepted" } });
  });

  test("starts from the baked state when the file carries one", async () => {
    const fixture = loadFixture("large-pr");
    const run = fixture.build();
    const id = run.findings[0]!.id;
    const state = { reviewedFiles: {}, findingStatus: { [id]: "accepted" as const }, comments: [] };
    const query = createStaticBaseQuery({ run, patch: fixture.patch, state, version: "0.0.0", generatedAt: "" });
    const res = await query(`/runs/${encodeURIComponent(run.id)}/state`, {} as BaseQueryApi, {});
    expect(res.data).toEqual(state);
  });

  test("bad bodies and unknown ids are 400s; anything else is a 404", async () => {
    const { call, base } = setup();
    expect((await call({ url: `${base}/state/files`, method: "PUT", body: { path: 1 } })).error).toMatchObject({ status: 400 });
    const unknown = await call({ url: `${base}/state/findings/nope`, method: "PUT", body: { status: "accepted" } });
    expect(unknown.error).toMatchObject({ status: 400 });
    expect((await call("/runs/other-run")).error).toMatchObject({ status: 404 });
    expect((await call("/health")).error).toMatchObject({ status: 404 });
    expect((await call({ url: "/runs", method: "POST", body: {} })).error).toMatchObject({ status: 404 });
  });
});
