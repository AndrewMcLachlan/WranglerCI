import { Badge, DataGrid, type ColumnDef } from "@andrewmclachlan/moo-ds";
import { DateTime } from "luxon";
import type { RepositoryModel, WorkflowModel, WorkflowRunModel } from "../../../../api";
import { useWorkflows } from "../../-hooks/useWorkflows";
import { RefreshFailed } from "../shared/RefreshFailed";
import { BranchBadge } from "../shared/BranchBadge";
import { runStatusClassName, runStatusLabel } from "../shared/runStatus";

interface WorkflowRunItem {
  repo: RepositoryModel;
  workflow: WorkflowModel;
  run: WorkflowRunModel;
}

const relative = (iso: string) => DateTime.fromISO(iso).toRelative({ style: "long" }) ?? "just now";
const exact = (iso: string) => DateTime.fromISO(iso).toFormat("yyyy-MM-dd HH:mm:ss");

const RunCell: React.FC<{ item: WorkflowRunItem }> = ({ item: { repo, workflow, run } }) => (
  <div className="run-cell">
    <span className="run-state" data-state={runStatusClassName(run)} hidden />
    <a className="run-title" href={run.htmlUrl} target="_blank" rel="noopener noreferrer">{workflow.name}</a>
    <div className="run-context">
      <a className="run-repository" href={repo.htmlUrl!} target="_blank" rel="noopener noreferrer"><span className="run-muted">{repo.owner} /</span> {repo.name}</a>
      <span className="run-muted">#{run.runNumber}</span>
      <BranchBadge run={run} workflow={workflow} className="branch" />
    </div>
  </div>
);

const UpdatedCell: React.FC<{ run: WorkflowRunModel }> = ({ run }) => (
  <div className="run-cell">
    <span title={exact(run.updatedAt)}>{relative(run.updatedAt)}</span>
    <span className="run-muted" title={exact(run.createdAt)}>started {relative(run.createdAt)}</span>
  </div>
);

const columns: ColumnDef<WorkflowRunItem>[] = [
  {
    field: (item) => item.workflow.name,
    id: "run",
    header: "Run",
    cell: ({ row }) => <RunCell item={row} />,
    enableSorting: true,
  },
  {
    field: (item) => runStatusLabel(item.run),
    id: "status",
    header: "Status",
    cell: ({ row }) => <Badge className={runStatusClassName(row.run)}>{runStatusLabel(row.run)}</Badge>,
    enableSorting: true,
  },
  {
    field: (item) => item.run.updatedAt,
    id: "updated",
    header: "Updated",
    cell: ({ row }) => <UpdatedCell run={row.run} />,
    enableSorting: true,
  },
];

const byMostRecent = (a: WorkflowRunItem, b: WorkflowRunItem) => b.run.updatedAt.localeCompare(a.run.updatedAt);

export const List = () => {

  const { data: repositories, isLoading, isError } = useWorkflows();

  const list: WorkflowRunItem[] = repositories.flatMap(repo =>
    repo.workflows?.flatMap(workflow =>
      workflow.runs?.map(run => ({
        repo,
        workflow,
        run,
      })) ?? []
    ) ?? []
  ).sort(byMostRecent);

  const showLoading = isLoading && list.length === 0;

  return (
    <>
      {isError && <RefreshFailed />}
      <DataGrid
        className="workflow-run-table"
        data={list}
        columns={columns}
        sortable
        loading={showLoading}
        emptyMessage="No workflows found."
      />
    </>
  );
};
