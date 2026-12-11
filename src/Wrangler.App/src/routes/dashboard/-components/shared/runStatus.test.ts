import { describe, expect, it } from "vitest";
import { runStatusClassName, runStatusLabel } from "./runStatus";

describe("runStatusLabel", () => {
  it("labels a run held at a deployment gate as waiting, whatever GitHub last reported", () => {
    expect(runStatusLabel({ status: "in_progress", conclusion: null, workflowStatus: "Waiting" })).toBe("Waiting for approval");
  });

  it.each([
    ["success", "Succeeded"],
    ["failure", "Failed"],
    ["timed_out", "Timed out"],
    ["cancelled", "Cancelled"],
    ["skipped", "Skipped"],
  ])("labels a %s run as %s", (conclusion, label) => {
    expect(runStatusLabel({ status: "completed", conclusion })).toBe(label);
  });

  it.each([
    ["in_progress", "Running"],
    ["queued", "Queued"],
    ["waiting", "Waiting for approval"],
  ])("labels an unfinished %s run as %s", (status, label) => {
    expect(runStatusLabel({ status, conclusion: null })).toBe(label);
  });

  it("makes an unknown value readable", () => {
    expect(runStatusLabel({ status: "completed", conclusion: "something_new" })).toBe("Something new");
  });
});

describe("runStatusClassName", () => {
  it("colours by the run's rolled-up status", () => {
    expect(runStatusClassName({ workflowStatus: "Running" })).toBe("running");
    expect(runStatusClassName({ workflowStatus: "Amber" })).toBe("grey");
  });

  it("is grey without a status", () => {
    expect(runStatusClassName({})).toBe("grey");
  });
});
