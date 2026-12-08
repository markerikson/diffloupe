import { describe, expect, test } from "bun:test";
import { parseHashRoute } from "./hash-history.ts";

describe("parseHashRoute", () => {
  test("splits path, search and inner hash", () => {
    expect(parseHashRoute("#/runs/a-b?stop=c3-s2#top")).toEqual({
      href: "/runs/a-b?stop=c3-s2#top",
      pathname: "/runs/a-b",
      search: "?stop=c3-s2",
      hash: "#top",
    });
  });

  test("treats an empty fragment as the root", () => {
    expect(parseHashRoute("")).toEqual({ href: "/", pathname: "/", search: "", hash: "" });
  });

  test("adds the leading slash", () => {
    expect(parseHashRoute("#runs/x").pathname).toBe("/runs/x");
  });
});
