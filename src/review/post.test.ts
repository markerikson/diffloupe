import { describe, expect, test } from "bun:test";
import { marker } from "./core/lib/marker.ts";
import { checkedEndpoints, linkDetailArtifact, linkViewer, postPayloads, type ApiResult, type Payloads } from "./post.ts";

const SLUG = "acme/app";
const HEAD = "0123456789abcdef0123456789abcdef01234567";

function payloads(over: Partial<Payloads> = {}): Payloads {
  return {
    summary: {
      method: "POST",
      endpoint: `repos/${SLUG}/issues/7/comments`,
      body: { body: `📄 **[Full review detail](https://github.com/acme/app/actions/runs/1)**\n\n${marker("summary", { pr: 7, head: HEAD })}` },
    },
    review: {
      method: "POST",
      endpoint: `repos/${SLUG}/pulls/7/reviews`,
      body: {
        commit_id: HEAD,
        event: "COMMENT",
        comments: [
          { path: "a.ts", line: 3, side: "RIGHT", body: `one\n${marker("inline", { fp: "aaaaaaaaaa" })}` },
          { path: "b.ts", line: 9, side: "RIGHT", body: `two\n${marker("inline", { fp: "bbbbbbbbbb" })}` },
        ],
      },
    },
    replies: [{ method: "POST", endpoint: `repos/${SLUG}/pulls/7/comments/55/replies`, body: { body: "thanks" } }],
    ...over,
  };
}

function fakeGh(lists: Record<string, unknown[]> = {}, fail: Record<string, number> = {}) {
  const sent: { method: string; endpoint: string; body: unknown }[] = [];
  const lines: string[] = [];
  const deps = {
    send: async (method: string, endpoint: string, body?: unknown): Promise<ApiResult> => {
      sent.push({ method, endpoint, body });
      const status = fail[endpoint];
      return status ? { ok: false, status, data: null, stderr: `HTTP ${status}` } : { ok: true, status: 200, data: { id: 1 }, stderr: "" };
    },
    list: async (endpoint: string) => lists[endpoint] ?? [],
    log: (line: string) => lines.push(line),
  };
  return { deps, sent, lines };
}

describe("checkedEndpoints", () => {
  test("accepts endpoints for the trusted pull request", () => {
    const t = checkedEndpoints(payloads(), SLUG, "7");
    expect(t.replies[0]?.endpoint).toBe(`repos/${SLUG}/pulls/7/comments/55/replies`);
  });

  test("refuses a payload aimed at another pull request or host", () => {
    expect(() => checkedEndpoints(payloads(), SLUG, "8")).toThrow("refusing to send");
    const p = payloads({ replies: [{ method: "POST", endpoint: "https://evil.example/x", body: {} }] });
    expect(() => checkedEndpoints(p, SLUG, "7")).toThrow("does not target PR #7");
  });
});

test("linkDetailArtifact swaps the run link for the artifact", () => {
  const body = "📄 **[Full review detail](https://github.com/a/b/actions/runs/1)** — download";
  expect(linkDetailArtifact(body, "https://x/artifacts/9")).toContain("[Full review detail](https://x/artifacts/9)");
  expect(linkDetailArtifact(body, " ")).toBe(body);
});

test("linkDetailArtifact keeps the earlier review's link on a stopped summary", () => {
  const body = "<!-- ai-review kind=stopped round=4 -->\n📄 **[Full review detail](https://x/artifacts/1)** — download";
  expect(linkDetailArtifact(body, "https://x/artifacts/9")).toBe(body);
});

test("linkDetailArtifact keeps the run link when the artifact link would pass the comment limit", () => {
  const link = "📄 **[Full review detail](https://github.com/a/b/actions/runs/1)** — download";
  const body = link + "x".repeat(65536 - link.length);
  expect(linkDetailArtifact(body, "https://github.com/a/b/actions/runs/1/artifacts/9")).toBe(body);
});

describe("linkViewer", () => {
  const VIEWER = "https://github.com/acme/app/actions/runs/1/artifacts/9";
  const viewerLine = "🧭 **[Open the interactive review](https://github.com/acme/app/actions/runs/1#/runs/ci-7-abc)**";
  const detailLine = "📄 [Full review detail](https://github.com/acme/app/actions/runs/1)";

  test("points viewer links at the artifact and keeps the route", () => {
    const stop = "[stop](https://github.com/acme/app/actions/runs/1#/runs/ci-7-abc?stop=c1-s2)";
    const out = linkViewer(`${viewerLine}\n${stop}\n${detailLine}`, VIEWER, SLUG);
    expect(out).toContain(`[Open the interactive review](${VIEWER}#/runs/ci-7-abc)`);
    expect(out).toContain(`[stop](${VIEWER}#/runs/ci-7-abc?stop=c1-s2)`);
    expect(out).toContain(detailLine);
  });

  test("drops the viewer paragraph without a URL that is an artifact of this repo", () => {
    const body = `intro\n\n${viewerLine}: the whole diff.\n\n${detailLine}\n`;
    const without = `intro\n\n${detailLine}\n`;
    expect(linkViewer(body, undefined, SLUG)).toBe(without);
    expect(linkViewer(body, " ", SLUG)).toBe(without);
    expect(linkViewer(body, "https://evil.example/acme/app/actions/runs/1/artifacts/9", SLUG)).toBe(without);
    expect(linkViewer(body, "https://github.com/other/app/actions/runs/1/artifacts/9", SLUG)).toBe(without);
    expect(linkViewer(body, `${VIEWER}#x`, SLUG)).toBe(without);
  });

  test("keeps the earlier review's links on a stopped summary", () => {
    const body = `<!-- ai-review kind=stopped round=4 -->\n${viewerLine}\n\n${detailLine}`;
    expect(linkViewer(body, VIEWER, SLUG)).toBe(body);
    expect(linkViewer(body, undefined, SLUG)).toBe(body);
  });

  test("keeps the run links when the swap would pass the comment limit", () => {
    const body = viewerLine + "x".repeat(65536 - viewerLine.length);
    expect(linkViewer(body, VIEWER, SLUG)).toBe(body);
  });
});

describe("postPayloads", () => {
  const target = { slug: SLUG, pr: "7", head: HEAD, artifactUrl: "https://x/artifacts/9" };

  test("creates the summary, posts the review as COMMENT, and sends replies", async () => {
    const gh = fakeGh();
    const failures = await postPayloads(payloads(), target, { dryRun: false, deps: gh.deps });
    expect(failures).toBe(0);
    expect(gh.sent.map((s) => `${s.method} ${s.endpoint}`)).toEqual([
      `POST repos/${SLUG}/issues/7/comments`,
      `POST repos/${SLUG}/pulls/7/reviews`,
      `POST repos/${SLUG}/pulls/7/comments/55/replies`,
    ]);
    expect(JSON.stringify(gh.sent[0]?.body)).toContain("https://x/artifacts/9");
    expect(gh.sent[1]?.body).toMatchObject({ commit_id: HEAD, event: "COMMENT" });
  });

  test("updates the bot's own summary and skips findings already posted", async () => {
    const own = { id: 42, body: `old\n${marker("summary", { pr: 7 })}`, user: { type: "Bot" } };
    const quoted = { id: 43, body: `> ${marker("summary", { pr: 7 })}`, user: { type: "User" } };
    const gh = fakeGh({
      [`repos/${SLUG}/issues/7/comments`]: [own, quoted],
      [`repos/${SLUG}/pulls/7/comments`]: [{ id: 5, body: `x\n${marker("inline", { fp: "aaaaaaaaaa" })}`, user: { type: "Bot" } }],
    });
    await postPayloads(payloads(), target, { dryRun: false, deps: gh.deps });
    expect(gh.sent[0]).toMatchObject({ method: "PATCH", endpoint: `repos/${SLUG}/issues/comments/42` });
    const review = gh.sent[1]?.body as { comments: { path: string }[] };
    expect(review.comments.map((c) => c.path)).toEqual(["b.ts"]);
  });

  test("a rejected batch falls back to one comment at a time", async () => {
    const gh = fakeGh({}, { [`repos/${SLUG}/pulls/7/reviews`]: 422 });
    const failures = await postPayloads(payloads({ replies: [] }), target, { dryRun: false, deps: gh.deps });
    expect(failures).toBe(0);
    expect(gh.sent.filter((s) => s.endpoint === `repos/${SLUG}/pulls/7/comments`)).toHaveLength(2);
  });

  test("rewrites the viewer and detail links in the summary", async () => {
    const gh = fakeGh();
    const viewerUrl = "https://github.com/acme/app/actions/runs/1/artifacts/10";
    const p = payloads();
    p.summary.body = {
      body:
        "🧭 [Open the interactive review](https://github.com/acme/app/actions/runs/1#/runs/ci-7)\n" +
        `📄 [Full review detail](https://github.com/acme/app/actions/runs/1)\n\n${marker("summary", { pr: 7, head: HEAD })}`,
    };
    await postPayloads(p, { ...target, viewerUrl }, { dryRun: false, deps: gh.deps });
    const sent = JSON.stringify(gh.sent[0]?.body);
    expect(sent).toContain(`${viewerUrl}#/runs/ci-7`);
    expect(sent).toContain("[Full review detail](https://x/artifacts/9)");
  });

  test("a dry run reads but sends nothing", async () => {
    const gh = fakeGh();
    const failures = await postPayloads(payloads(), target, { dryRun: true, deps: gh.deps });
    expect(failures).toBe(0);
    expect(gh.sent).toEqual([]);
    expect(gh.lines.some((l) => l.includes("[dry-run] POST"))).toBe(true);
  });

  test("a failed summary lookup skips the summary but still sends the rest", async () => {
    const gh = fakeGh();
    const list = gh.deps.list;
    gh.deps.list = async (endpoint) => {
      if (endpoint.includes("/issues/")) throw new Error("HTTP 502");
      return list(endpoint);
    };
    const failures = await postPayloads(payloads(), target, { dryRun: false, deps: gh.deps });
    expect(failures).toBe(1);
    expect(gh.sent.map((s) => s.endpoint)).not.toContain(`repos/${SLUG}/issues/7/comments`);
    expect(gh.sent).toHaveLength(2);
  });
});
