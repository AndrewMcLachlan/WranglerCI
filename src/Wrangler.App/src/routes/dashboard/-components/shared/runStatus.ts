import type { WorkflowRunModel } from "../../../../api";
import { statusClassName } from "./StatusIndicator";

const conclusionLabels: Record<string, string> = {
  success: "Succeeded",
  failure: "Failed",
  startup_failure: "Failed to start",
  timed_out: "Timed out",
  cancelled: "Cancelled",
  skipped: "Skipped",
  action_required: "Action required",
  neutral: "Neutral",
  stale: "Stale",
};

const statusLabels: Record<string, string> = {
  in_progress: "Running",
  queued: "Queued",
  requested: "Queued",
  pending: "Queued",
  waiting: "Waiting for approval",
};

const sentenceCase = (value: string) => {
  const words = value.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** A readable label for a run, agreeing with the colour its workflowStatus gives it. */
export const runStatusLabel = (run: Pick<WorkflowRunModel, "status" | "conclusion" | "workflowStatus">): string => {
  if (run.workflowStatus === "Waiting") return statusLabels.waiting;
  if (run.conclusion) return conclusionLabels[run.conclusion] ?? sentenceCase(run.conclusion);
  return statusLabels[run.status] ?? sentenceCase(run.status);
};

/** The badge and row-edge colour for a run. */
export const runStatusClassName = (run: Pick<WorkflowRunModel, "workflowStatus">): string =>
  statusClassName(run.workflowStatus) ?? "grey";
