import { describe, it, expect } from "vitest";
import { keepWithinScope } from "./usePullRequests";

const repositories = [{ owner: "owner", name: "repo" }];
const previous = [{ number: 1 }];

describe("keepWithinScope", () => {
  it("keeps the previous list when the author filter changes on the all tab", () => {
    expect(keepWithinScope("all")(previous, { queryKey: ["pullRequests", repositories, ["ada"]] })).toBe(previous);
  });

  it("keeps the previous list when the repositories change on the same tab", () => {
    expect(keepWithinScope("mine")(previous, { queryKey: ["pullRequests", [], "mine"] })).toBe(previous);
  });

  it("never shows another tab's list", () => {
    expect(keepWithinScope("mine")(previous, { queryKey: ["pullRequests", repositories, "bots"] })).toBeUndefined();
    expect(keepWithinScope("bots")(previous, { queryKey: ["pullRequests", repositories, []] })).toBeUndefined();
    expect(keepWithinScope("all")(previous, { queryKey: ["pullRequests", repositories, "mine"] })).toBeUndefined();
  });

  it("has nothing to keep on first load", () => {
    expect(keepWithinScope("all")(undefined, undefined)).toBeUndefined();
  });
});
