import { useEffect, useMemo, useState } from "react";
import { Alert, ComboBox, DataGrid, Menu, SplitButton, Tab, Tabs, type ColumnDef } from "@andrewmclachlan/moo-ds";
import { toast } from "react-toastify";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { summaryToast } from "../../../utils/summaryToast";
import { patchPullRequests, refreshPullRequestStatuses } from "../../../hooks/pullRequestCache";
import { isPullRequestScope } from "../-hooks/pullRequestScope";
import { usePullRequests } from "../-hooks/usePullRequests";
import { usePrTab } from "../-hooks/usePrTab";
import { usePrAuthors, useUpdatePrAuthors } from "../-hooks/usePrAuthors";
import { usePrStatusFilter } from "../-hooks/usePrStatusFilter";
import { usePrIncludeTags, usePrExcludeTags, usePrTagColours } from "../-hooks/usePrTagFilter";
import { usePrExcludeBots } from "../-hooks/usePrExcludeBots";
import { useSelectedRepositories } from "../../settings/-hooks/useSelectedRepositories";
import { NoRepositories } from "../../../components/NoRepositories";
import { useUserSearch } from "../-hooks/useUserSearch";
import { useApprovePullRequests } from "../-hooks/useApprovePullRequests";
import { useEnableAutoMerge } from "../-hooks/useEnableAutoMerge";
import { dotLabel, optionSearch } from "../../../components/filters/filterOptions";
import { useIsNarrow } from "../../../hooks/useIsNarrow";
import { PullRequestCards } from "./PullRequestCards";
import { unresolvedCount } from "./MergeBlockerBadges";
import { CheckStatusBadge } from "./CheckStatusBadge";
import { MergeCell, PullRequestCell, UpdatedCell } from "./PullRequestCells";
import { canMerge, canSelect } from "./prState";
import { NarrowFilters, type AppliedFilter } from "../../../components/filters/NarrowFilters";
import type { ApprovalResult, CheckStatus, PullRequestModel } from "../../../api";

const STATUS_OPTIONS: CheckStatus[] = ["Success", "Failure", "Pending", "Unknown"];

const STATUS_DOT: Record<CheckStatus, string> = {
  Success: "green",
  Failure: "red",
  Pending: "amber",
  Unknown: "grey",
};

// Solid pill colour per status — the dropdown keeps the dot cue, the selected
// pill is tinted the whole status colour (dark text set in CSS for contrast).
const STATUS_COLOUR: Record<CheckStatus, string> = {
  Success: "#6bcc6b",
  Failure: "#ff6b6b",
  Pending: "#e8c44a",
  Unknown: "#9ea3a8",
};

const statusLabel = dotLabel<CheckStatus>((s) => STATUS_DOT[s], (s) => s);
const statusSearch = optionSearch<CheckStatus>(STATUS_OPTIONS, (s) => s);

interface AuthorOption {
  login: string;
}

const prKey = (owner: string, repo: string, number: number | string) =>
  `${owner}/${repo}#${number}`;

interface TagOption {
  name: string;
  color: string;
}

// For a tag whose colour has never been seen: 6-char hex, no leading '#'.
const FALLBACK_TAG_COLOUR = "d4a24e";

type BulkAction = "merge" | "autoMerge";

interface FailedResult {
  result: ApprovalResult;
  action: BulkAction;
}

const failureText: Record<BulkAction, string> = {
  merge: "Merge failed",
  autoMerge: "Enabling auto-merge failed",
};

export const PullRequests = () => {

  const queryClient = useQueryClient();
  const isNarrow = useIsNarrow();
  const { data: selectedRepositories } = useSelectedRepositories();
  const prRepositories = useMemo(
    () => selectedRepositories.filter((r) => r.pullRequests === true),
    [selectedRepositories]);
  const { tab } = useSearch({ from: "/pull-requests/" });
  const [lastTab, setLastTab] = usePrTab();
  const scope = tab ?? (isPullRequestScope(lastTab) ? lastTab : "all");
  const navigate = useNavigate({ from: "/pull-requests/" });
  const { data: authors } = usePrAuthors();
  const { mutate: updateAuthors } = useUpdatePrAuthors();
  const { data: pullRequests, isLoading, isError, error, refetch } = usePullRequests(scope);
  const [statusFilter, setStatusFilter] = usePrStatusFilter(scope);

  // A link straight to a tab counts as visiting it.
  useEffect(() => {
    if (tab && tab !== lastTab) setLastTab(tab);
  }, [tab, lastTab, setLastTab]);

  const [includeTags, setIncludeTags] = usePrIncludeTags(scope);
  const [excludeTags, setExcludeTags] = usePrExcludeTags(scope);
  const [excludeBots, setExcludeBots] = usePrExcludeBots();
  const [tagColours, setTagColours] = usePrTagColours();
  const [alerts, setAlerts] = useState<FailedResult[]>([]);
  const [selected, setSelected] = useState<Set<number | string>>(new Set());
  const [authorQuery, setAuthorQuery] = useState("");
  const { data: authorSuggestions } = useUserSearch(authorQuery);

  // Remote suggestions as ComboBox items, minus already-selected authors.
  // Passing them as `items` keeps the open dropdown reactive when the
  // debounced query resolves after the search callback has already run.
  const authorItems = useMemo<AuthorOption[]>(
    () => (authorSuggestions ?? [])
      .filter((u) => !authors.includes(u.login))
      .map((u) => ({ login: u.login })),
    [authorSuggestions, authors]);

  const selectedAuthorItems = useMemo<AuthorOption[]>(() => authors.map((login) => ({ login })), [authors]);

  const handleResults = (results: ApprovalResult[], action: BulkAction) => {
    const merged = results.filter((result) => result.merged);
    const autoMerging = results.filter((result) => result.autoMergeEnabled);
    const failures = results.filter((result) => !result.merged && !result.autoMergeEnabled);
    const keyOf = (result: ApprovalResult) => prKey(result.repositoryOwner, result.repositoryName, result.pullRequestNumber);
    const mergedKeys = new Set(merged.map(keyOf));
    const autoMergingKeys = new Set(autoMerging.map(keyOf));
    const doneKeys = new Set([...mergedKeys, ...autoMergingKeys]);

    if (action === "autoMerge") {
      summaryToast(merged, (result) => `${result.repositoryOwner}/${result.repositoryName} #${result.pullRequestNumber}: Ready to merge, so merged now instead of auto-merging`, "pull requests were ready to merge, so merged now instead of auto-merging");
    } else {
      summaryToast(merged, (result) => `${result.repositoryOwner}/${result.repositoryName} #${result.pullRequestNumber}: Merged`, "pull requests merged");
    }
    summaryToast(autoMerging, (result) => `${result.repositoryOwner}/${result.repositoryName} #${result.pullRequestNumber}: Auto-merge enabled`, "pull requests set to auto-merge");

    if (doneKeys.size > 0) {
      patchPullRequests(queryClient, (prs) => prs
        .filter((pr) => !mergedKeys.has(prKey(pr.repositoryOwner, pr.repositoryName, pr.number)))
        .map((pr) => (autoMergingKeys.has(prKey(pr.repositoryOwner, pr.repositoryName, pr.number)) ? { ...pr, autoMerge: true } : pr)));

      // Leave anything that failed selected so the user can re-try.
      setSelected((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        for (const pr of pullRequests ?? []) {
          if (doneKeys.has(prKey(pr.repositoryOwner, pr.repositoryName, pr.number))) next.delete(pr.number);
        }
        return next;
      });
    }

    setAlerts(failures.map((result) => ({ result, action })));

    // Whatever stopped these may be news to the list, and an approval that went through has changed them.
    if (failures.length > 0) {
      refreshPullRequestStatuses(queryClient, failures.map((result) => ({ owner: result.repositoryOwner, repo: result.repositoryName, number: result.pullRequestNumber })))
        .catch((error) => console.warn("Could not refresh the pull requests that failed", error));
    }
  };

  const { mutate: approvePullRequests, isPending: isApproving } = useApprovePullRequests({
    onResults: (results) => handleResults(results, "merge"),
  });

  const { mutate: enableAutoMerge, isPending: isEnablingAutoMerge } = useEnableAutoMerge({
    onResults: (results) => handleResults(results, "autoMerge"),
  });

  const isBusy = isApproving || isEnablingAutoMerge;

  const statusSet = useMemo(() => new Set(statusFilter), [statusFilter]);

  // Deduplicated union of labels across the loaded PRs (first-seen colour wins),
  // sorted by name — this is the typeahead suggestion set for both tag filters.
  const availableTags = useMemo<TagOption[]>(() => {
    const byName = new Map<string, string>();
    for (const pr of pullRequests ?? []) {
      for (const label of pr.labels ?? []) {
        if (!byName.has(label.name)) byName.set(label.name, label.color);
      }
    }
    return [...byName.entries()]
      .map(([name, color]) => ({ name, color }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [pullRequests]);

  useEffect(() => {
    const changed = availableTags.filter((t) => tagColours[t.name] !== t.color);
    if (changed.length === 0) return;
    setTagColours({ ...tagColours, ...Object.fromEntries(changed.map((t) => [t.name, t.color])) });
  }, [availableTags, tagColours, setTagColours]);

  const toTagOptions = (names: string[]): TagOption[] => {
    const colours = new Map(availableTags.map((t) => [t.name, t.color]));
    return names.map((name) => ({ name, color: colours.get(name) ?? tagColours[name] ?? FALLBACK_TAG_COLOUR }));
  };
  const includeTagOptions = useMemo(() => toTagOptions(includeTags), [includeTags, availableTags, tagColours]);
  const excludeTagOptions = useMemo(() => toTagOptions(excludeTags), [excludeTags, availableTags, tagColours]);

  const includeSet = useMemo(() => new Set(includeTags), [includeTags]);
  const excludeSet = useMemo(() => new Set(excludeTags), [excludeTags]);
  const excludeBotSet = useMemo(() => new Set(scope === "bots" ? excludeBots : []), [scope, excludeBots]);

  const availableBots = useMemo<AuthorOption[]>(() => {
    if (scope !== "bots") return [];
    const logins = new Set((pullRequests ?? []).map((pr) => pr.author).filter((login): login is string => !!login));
    for (const login of excludeBots) logins.delete(login);
    return [...logins].sort((a, b) => a.localeCompare(b)).map((login) => ({ login }));
  }, [scope, pullRequests, excludeBots]);

  const excludeBotItems = useMemo<AuthorOption[]>(() => excludeBots.map((login) => ({ login })), [excludeBots]);

  const visiblePullRequests = useMemo(
    () => (pullRequests ?? []).filter((pr) => {
      if (pr.author && excludeBotSet.has(pr.author)) return false;
      if (statusSet.size !== 0 && !statusSet.has(pr.checkStatus)) return false;
      const labelNames = (pr.labels ?? []).map((l) => l.name);
      // Inclusive filter (OR): empty means no constraint.
      if (includeSet.size !== 0 && !labelNames.some((n) => includeSet.has(n))) return false;
      // Exclusive filter: any match hides the PR. Applied after include, so a
      // tag in both include and exclude resolves pessimistically (hidden).
      if (labelNames.some((n) => excludeSet.has(n))) return false;
      return true;
    }),
    [pullRequests, statusSet, includeSet, excludeSet, excludeBotSet],
  );
  const selectable = visiblePullRequests.filter(canSelect);

  const toggleSelection = (pr: PullRequestModel) => {
    if (!canSelect(pr) || isBusy) return;
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(pr.number)) {
        next.delete(pr.number);
      } else {
        next.add(pr.number);
      }
      return next;
    });
  };

  const allSelected = selectable.length > 0 && selectable.every(pr => selected.has(pr.number));

  const toggleSelectAll = () => {
    if (isBusy) return;
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(selectable.map(pr => pr.number)));
    }
  };

  // Swiping a single row approves just that one, without disturbing whatever
  // is selected for the bulk action.
  const approveOne = (pr: PullRequestModel) =>
    approvePullRequests([{ owner: pr.repositoryOwner, repo: pr.repositoryName, number: pr.number }]);

  const selectedPullRequests = (pullRequests ?? []).filter(pr => selected.has(pr.number));
  const toReference = (pr: PullRequestModel) => ({ owner: pr.repositoryOwner, repo: pr.repositoryName, number: pr.number });

  // The selection stays on the rows while the round-trip is in flight; handleResults clears the ones that succeeded.
  const mergeSelected = () => {
    const ready = selectedPullRequests.filter(canMerge);
    if (ready.length === 0) {
      toast.info("None of the selected pull requests are ready to merge. Enable auto-merge instead.");
      return;
    }
    approvePullRequests(ready.map(toReference));
  };

  const enableAutoMergeSelected = () => enableAutoMerge(selectedPullRequests.map(toReference));

  // Add an author by exact login — used by the ComboBox's creatable option
  // (so bots like dependabot[bot], which user search won't surface, stay
  // addable).
  const addAuthor = (value: string) => {
    const login = value.trim().replace(/[,;]/g, "");
    if (login !== "" && !authors.includes(login)) {
      updateAuthors([...authors, login]);
    }
    setAuthorQuery("");
  };

  // ComboBox search callback: drives the debounced remote user search via
  // authorQuery and returns whatever suggestions are currently loaded.
  const authorSearch = (input: string) => {
    setAuthorQuery(input);
    const query = input.trim().toLowerCase();
    return authorItems.filter((o) => o.login.toLowerCase().includes(query));
  };

  // Free-text tag entry — the suggestion list only holds labels on currently
  // loaded PRs, so any other tag name stays addable.
  const addIncludeTag = (value: string) => {
    const tag = value.trim();
    if (tag !== "" && !includeTags.includes(tag)) {
      setIncludeTags([...includeTags, tag]);
    }
  };

  const addExcludeTag = (value: string) => {
    const tag = value.trim();
    if (tag !== "" && !excludeTags.includes(tag)) {
      setExcludeTags([...excludeTags, tag]);
    }
  };

  const columns: ColumnDef<PullRequestModel>[] = useMemo(() => [
    {
      id: "select",
      header: () => <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} disabled={selectable.length === 0 || isBusy} />,
      cell: ({ row }) => <input type="checkbox" checked={selected.has(row.number)} onChange={() => toggleSelection(row)} disabled={!canSelect(row) || isBusy} />,
      enableSorting: false,
    },
    {
      field: "title",
      header: "Pull request",
      cell: ({ row }) => <PullRequestCell pullRequest={row} />,
      enableSorting: true,
    },
    {
      field: "author",
      header: "Author",
      enableSorting: true,
    },
    {
      field: "checkStatus",
      header: "Checks",
      cell: ({ row }) => <CheckStatusBadge status={row.checkStatus} />,
      enableSorting: true,
    },
    {
      field: (pr) => (pr.blockers ?? []).length + unresolvedCount(pr),
      id: "merge",
      header: "Merge",
      cell: ({ row }) => <MergeCell pullRequest={row} />,
      enableSorting: true,
    },
    {
      field: "updatedAt",
      header: "Updated",
      cell: ({ row }) => <UpdatedCell pullRequest={row} />,
      enableSorting: true,
    },
    {
      id: "open",
      header: "",
      cell: ({ row }) => (
        <a
          className="pr-open-link"
          href={row.htmlUrl!}
          target="_blank"
          rel="noopener noreferrer"
          title="Open on GitHub"
          aria-label="Open pull request on GitHub"
        >
          <FontAwesomeIcon icon="arrow-up-right-from-square" />
        </a>
      ),
      enableSorting: false,
    },
  ], [selected, allSelected, selectable.length, isBusy]);

  if (prRepositories.length === 0) {
    return (
      <NoRepositories
        title="No repositories opted into Pull Requests"
        message={<>Head over to <Link to="/settings">Settings</Link> and switch on <strong>Pull Requests</strong> for the repositories you want to see here.</>}
      />
    );
  }

  // Every applied filter as a chip, so the narrow bar shows what is in force
  // while the controls themselves stay in the sheet.
  const appliedFilters: AppliedFilter[] = [
    ...(scope === "all" ? authors : []).map((login) => ({
      key: `author:${login}`,
      label: login,
      onRemove: () => updateAuthors(authors.filter((a) => a !== login)),
    })),
    ...(scope === "bots" ? excludeBots : []).map((login) => ({
      key: `bot:${login}`,
      label: `not ${login}`,
      onRemove: () => setExcludeBots(excludeBots.filter((b) => b !== login)),
    })),
    ...statusFilter.map((status) => ({
      key: `status:${status}`,
      label: status,
      onRemove: () => setStatusFilter(statusFilter.filter((s) => s !== status)),
    })),
    ...includeTags.map((tag) => ({
      key: `include:${tag}`,
      label: tag,
      onRemove: () => setIncludeTags(includeTags.filter((t) => t !== tag)),
    })),
    ...excludeTags.map((tag) => ({
      key: `exclude:${tag}`,
      label: `not ${tag}`,
      onRemove: () => setExcludeTags(excludeTags.filter((t) => t !== tag)),
    })),
  ];

  const clearAllFilters = () => {
    setStatusFilter([]);
    setIncludeTags([]);
    setExcludeTags([]);
    if (scope === "bots") setExcludeBots([]);
  };

  const addExcludeBot = (value: string) => {
    const login = value.trim();
    if (login !== "" && !excludeBots.includes(login)) {
      setExcludeBots([...excludeBots, login]);
    }
  };

  const excludeBotCombo = (
    <ComboBox<AuthorOption>
      className="filter-combo"
      placeholder="Exclude bots..."
      multiSelect
      clearable
      creatable
      createLabel={(input) => `Exclude "${input.trim()}"`}
      items={availableBots}
      selectedItems={excludeBotItems}
      labelField={(o) => o.login}
      valueField={(o) => o.login}
      onCreate={addExcludeBot}
      onChange={(items) => setExcludeBots(items.map((o) => o.login))}
    />
  );

  const authorCombo = (
    <ComboBox<AuthorOption>
      className="filter-combo"
      placeholder="Authors..."
      multiSelect
      clearable
      creatable
      createLabel={(input) => `Add "${input.trim()}"`}
      items={authorItems}
      selectedItems={selectedAuthorItems}
      labelField={(o) => o.login}
      valueField={(o) => o.login}
      search={authorSearch}
      onCreate={addAuthor}
      onChange={(items) => updateAuthors(items.map((o) => o.login))}
    />
  );

  const statusCombo = (
    <ComboBox<CheckStatus>
      className="filter-combo status-combo"
      placeholder="Any status"
      multiSelect
      clearable
      items={STATUS_OPTIONS}
      selectedItems={statusFilter}
      labelField={statusLabel}
      valueField={(s) => s}
      colourField={(s) => STATUS_COLOUR[s]}
      search={statusSearch}
      onChange={(items) => setStatusFilter(items)}
    />
  );

  const includeCombo = (
    <ComboBox<TagOption>
      className="filter-combo tag-combo"
      placeholder="Include tags..."
      multiSelect
      clearable
      creatable
      createLabel={(input) => `Include "${input.trim()}"`}
      items={availableTags}
      selectedItems={includeTagOptions}
      labelField={(t) => t.name}
      valueField={(t) => t.name}
      colourField={(t) => `#${t.color}`}
      onCreate={addIncludeTag}
      onChange={(items) => setIncludeTags(items.map((t) => t.name))}
    />
  );

  const excludeCombo = (
    <ComboBox<TagOption>
      className="filter-combo tag-combo"
      placeholder="Exclude tags..."
      multiSelect
      clearable
      creatable
      createLabel={(input) => `Exclude "${input.trim()}"`}
      items={availableTags}
      selectedItems={excludeTagOptions}
      labelField={(t) => t.name}
      valueField={(t) => t.name}
      colourField={(t) => `#${t.color}`}
      onCreate={addExcludeTag}
      onChange={(items) => setExcludeTags(items.map((t) => t.name))}
    />
  );

  const selectTab = (key: string) => {
    if (!isPullRequestScope(key)) return;
    setSelected(new Set());
    setAlerts([]);
    setLastTab(key);
    navigate({ search: key === "all" ? {} : { tab: key } });
  };

  const showAuthors = scope === "all";
  const showBots = scope === "bots";

  const body = (
    <>
      <div className="controls">
        {isNarrow ? (
          <NarrowFilters
            applied={appliedFilters}
            showApplied={false}
            onClearAll={clearAllFilters}
          >
            {showAuthors && authorCombo}
            {showBots && excludeBotCombo}
            {statusCombo}
            {includeCombo}
            {excludeCombo}
          </NarrowFilters>
        ) : (
          <div className="filter-row">
            {showAuthors && authorCombo}
            {showBots && excludeBotCombo}
            {statusCombo}
            {includeCombo}
            {excludeCombo}
          </div>
        )}
        <div className="actions">
          <SplitButton
            id="pr-bulk-actions"
            label={isApproving ? "Merging..." : isEnablingAutoMerge ? "Enabling auto-merge..." : "Merge Selected"}
            toggleLabel="More merge options"
            onClick={mergeSelected}
            disabled={selected.size === 0 || isBusy}
            title="Merges the selected pull requests that are ready, approving each first where your review is needed"
          >
            <Menu.Item onClick={enableAutoMergeSelected} title="GitHub merges each once nothing blocks it, approving each first where your review is needed">
              Enable auto-merge
            </Menu.Item>
          </SplitButton>
        </div>
      </div>

      {alerts.map(({ result, action }) => (
        <Alert
          key={`${result.repositoryOwner}/${result.repositoryName}#${result.pullRequestNumber}`}
          variant={result.approved ? "warning" : "danger"}
          dismissible
          onClose={() => setAlerts(prev => prev.filter(a => a.result !== result))}
        >
          {result.repositoryOwner}/{result.repositoryName} #{result.pullRequestNumber}:
          {result.approved ? ` ${failureText[action]}` : " Approval failed"}
          {result.error && <span> - {result.error}</span>}
        </Alert>
      ))}

      {isNarrow ? (
        <PullRequestCards
          pullRequests={visiblePullRequests}
          selected={selected}
          onToggle={toggleSelection}
          onApprove={approveOne}
          onRefresh={refetch}
          disabled={isBusy}
          loading={isLoading}
          emptyMessage="No open pull requests found."
        />
      ) : (
        <DataGrid
          className="pull-request-table"
          data={visiblePullRequests}
          columns={columns}
          sortable
          loading={isLoading}
          emptyMessage="No open pull requests found."
        />
      )}
    </>
  );

  return (
    <article className="pull-requests">
      <Tabs activeKey={scope} onSelect={selectTab}>
        <Tab eventKey="all" title="All PRs">{body}</Tab>
        <Tab eventKey="mine" title="My PRs">{body}</Tab>
        <Tab eventKey="bots" title="Bot PRs">{body}</Tab>
      </Tabs>
    </article>
  );
};
