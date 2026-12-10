using Asm.Wrangler.Api.Models;
using Asm.Wrangler.Api.Models.Dashboard;
using Octokit.Webhooks;
using Octokit.Webhooks.Events;
using Octokit.Webhooks.Events.CheckRun;
using Octokit.Webhooks.Events.CheckSuite;
using Octokit.Webhooks.Events.DeploymentReview;
using Octokit.Webhooks.Events.Installation;
using Octokit.Webhooks.Events.InstallationRepositories;
using Octokit.Webhooks.Events.PullRequest;
using Octokit.Webhooks.Events.PullRequestReview;
using Octokit.Webhooks.Events.PullRequestReviewComment;
using Octokit.Webhooks.Events.PullRequestReviewThread;
using Octokit.Webhooks.Events.WorkflowRun;

namespace Asm.Wrangler.Api.Webhooks;

/// <summary>
/// Receives GitHub App webhook deliveries. Phase 1: log-only with delivery dedupe,
/// plus maintain the installation registry. Cache invalidation and event broadcasting
/// arrive in later phases.
/// </summary>
internal sealed class GitHubWebhookEventProcessor(
    IInstallationRegistry registry,
    IRepoVersionService versions,
    IEventBroadcaster broadcaster,
    ILogger<GitHubWebhookEventProcessor> logger) : WebhookEventProcessor
{
    // pull_request actions that change check status or PR list visibility;
    // anything else (review_requested/...) is noise for our UI.
    private static readonly HashSet<PullRequestAction> InvalidatingPullRequestActions =
    [
        PullRequestAction.Opened,
        PullRequestAction.Closed,
        PullRequestAction.Reopened,
        PullRequestAction.Synchronize,
        PullRequestAction.Edited,
        PullRequestAction.ReadyForReview,
        PullRequestAction.ConvertedToDraft,
        PullRequestAction.Labeled,
        PullRequestAction.Unlabeled,
        PullRequestAction.Assigned,
        PullRequestAction.Unassigned,
        PullRequestAction.AutoMergeEnabled,
        PullRequestAction.AutoMergeDisabled,
    ];

    /// <summary>
    /// Wraps the per-event dispatch so a transient backend failure — for example Redis being briefly
    /// unavailable in the delivery-dedupe (<see cref="ClaimAsync"/>) or the cache-version bump — never
    /// bubbles a 5xx back to GitHub. GitHub auto-disables a webhook after a run of failed deliveries, so
    /// we log the failure and acknowledge the delivery (200) instead; the client's polling/refetch is the
    /// backstop for the missed update. Signature validation and deserialisation happen upstream of this
    /// method and still reject genuinely bad deliveries.
    /// </summary>
    public override async ValueTask ProcessWebhookAsync(WebhookHeaders headers, WebhookEvent webhookEvent, CancellationToken cancellationToken = default)
    {
        try
        {
            await base.ProcessWebhookAsync(headers, webhookEvent, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex,
                "Webhook processing failed for delivery {DeliveryId} (event {Event}); acknowledging to keep the webhook enabled.",
                headers.Delivery, headers.Event);
        }
    }

    protected override async ValueTask ProcessWorkflowRunWebhookAsync(WebhookHeaders headers, WorkflowRunEvent workflowRunEvent, WorkflowRunAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;
        var (owner, repo) = RepoOf(workflowRunEvent.Repository);
        logger.LogInformation("workflow_run.{Action} {Owner}/{Repo} run={RunId}", workflowRunEvent.Action, owner, repo, workflowRunEvent.WorkflowRun.Id);
        await BumpAsync(owner, repo, RepoDataKind.WorkflowRuns, cancellationToken);
        await BumpAsync(owner, repo, RepoDataKind.Workflows, cancellationToken);
        // Only a finished run can retire a gate, and only deployment_review can raise one (see
        // ProcessDeploymentReviewWebhookAsync). requested and in_progress therefore cannot change
        // this repo's gates, and invalidating them on those actions threw away the gate cache
        // several times per run — each rebuild costing a pending_deployments call per waiting run.
        // completed stays because a cancelled or timed-out run sends no deployment_review.
        if (action == WorkflowRunAction.Completed)
        {
            await BumpAsync(owner, repo, RepoDataKind.Gates, cancellationToken);
        }
        Broadcast("workflow_run", owner, repo, headers, workflowId: (long)workflowRunEvent.WorkflowRun.WorkflowId, runId: (long)workflowRunEvent.WorkflowRun.Id, run: WebhookMapping.ToRunModel(workflowRunEvent.WorkflowRun));
    }

    protected override async ValueTask ProcessPullRequestWebhookAsync(WebhookHeaders headers, PullRequestEvent pullRequestEvent, PullRequestAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;
        var (owner, repo) = RepoOf(pullRequestEvent.Repository);
        logger.LogInformation("pull_request.{Action} {Owner}/{Repo} #{Number}", pullRequestEvent.Action, owner, repo, pullRequestEvent.PullRequest.Number);
        if (InvalidatingPullRequestActions.Contains(action))
        {
            await BumpAsync(owner, repo, RepoDataKind.Pulls, cancellationToken);
            var pullRequest = owner is not null && repo is not null
                ? WebhookMapping.ToPullRequestMetadata(pullRequestEvent.PullRequest, owner, repo)
                : null;
            Broadcast("pull_request", owner, repo, headers, pullRequestNumber: (int)pullRequestEvent.PullRequest.Number, pullRequest: pullRequest);
        }
    }

    protected override async ValueTask ProcessPullRequestReviewWebhookAsync(WebhookHeaders headers, PullRequestReviewEvent pullRequestReviewEvent, PullRequestReviewAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;
        var (owner, repo) = RepoOf(pullRequestReviewEvent.Repository);
        logger.LogInformation("pull_request_review.{Action} {Owner}/{Repo} #{Number}", pullRequestReviewEvent.Action, owner, repo, pullRequestReviewEvent.PullRequest.Number);
        await BumpAsync(owner, repo, RepoDataKind.Pulls, cancellationToken);
        Broadcast("pull_request_review", owner, repo, headers, pullRequestNumber: (int)pullRequestReviewEvent.PullRequest.Number);
    }

    protected override async ValueTask ProcessPullRequestReviewThreadWebhookAsync(WebhookHeaders headers, PullRequestReviewThreadEvent pullRequestReviewThreadEvent, PullRequestReviewThreadAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;
        var (owner, repo) = RepoOf(pullRequestReviewThreadEvent.Repository);
        logger.LogInformation("pull_request_review_thread.{Action} {Owner}/{Repo} #{Number}", pullRequestReviewThreadEvent.Action, owner, repo, pullRequestReviewThreadEvent.PullRequest.Number);
        await BumpAsync(owner, repo, RepoDataKind.Pulls, cancellationToken);
        Broadcast("pull_request_review", owner, repo, headers, pullRequestNumber: (int)pullRequestReviewThreadEvent.PullRequest.Number);
    }

    protected override async ValueTask ProcessPullRequestReviewCommentWebhookAsync(WebhookHeaders headers, PullRequestReviewCommentEvent pullRequestReviewCommentEvent, PullRequestReviewCommentAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;
        var (owner, repo) = RepoOf(pullRequestReviewCommentEvent.Repository);
        logger.LogInformation("pull_request_review_comment.{Action} {Owner}/{Repo} #{Number}", pullRequestReviewCommentEvent.Action, owner, repo, pullRequestReviewCommentEvent.PullRequest.Number);
        await BumpAsync(owner, repo, RepoDataKind.Pulls, cancellationToken);
        Broadcast("pull_request_review", owner, repo, headers, pullRequestNumber: (int)pullRequestReviewCommentEvent.PullRequest.Number);
    }

    protected override async ValueTask ProcessCheckRunWebhookAsync(WebhookHeaders headers, CheckRunEvent checkRunEvent, CheckRunAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;
        var (owner, repo) = RepoOf(checkRunEvent.Repository);
        logger.LogInformation("check_run.{Action} {Owner}/{Repo} name={Name}", checkRunEvent.Action, owner, repo, checkRunEvent.CheckRun.Name);
        await BumpAsync(owner, repo, RepoDataKind.Checks, cancellationToken);
        await BumpAsync(owner, repo, RepoDataKind.WorkflowRuns, cancellationToken);
        Broadcast("check_run", owner, repo, headers, headSha: checkRunEvent.CheckRun.HeadSha);
    }

    protected override async ValueTask ProcessCheckSuiteWebhookAsync(WebhookHeaders headers, CheckSuiteEvent checkSuiteEvent, CheckSuiteAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;
        var (owner, repo) = RepoOf(checkSuiteEvent.Repository);
        logger.LogInformation("check_suite.{Action} {Owner}/{Repo} id={Id}", checkSuiteEvent.Action, owner, repo, checkSuiteEvent.CheckSuite.Id);
        await BumpAsync(owner, repo, RepoDataKind.Checks, cancellationToken);
        await BumpAsync(owner, repo, RepoDataKind.WorkflowRuns, cancellationToken);
        Broadcast("check_suite", owner, repo, headers, headSha: checkSuiteEvent.CheckSuite.HeadSha);
    }

    // A run that reaches an environment with required reviewers pauses without any workflow_run
    // delivery: that event only reports requested, in_progress and completed. deployment_review is the
    // only signal that a run is now waiting, and again when a reviewer approves or rejects it. It
    // carries no run model, so the client refetches.
    protected override async ValueTask ProcessDeploymentReviewWebhookAsync(WebhookHeaders headers, DeploymentReviewEvent deploymentReviewEvent, DeploymentReviewAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;
        var (owner, repo) = RepoOf(deploymentReviewEvent.Repository);
        logger.LogInformation("deployment_review.{Action} {Owner}/{Repo}", deploymentReviewEvent.Action, owner, repo);
        await BumpAsync(owner, repo, RepoDataKind.WorkflowRuns, cancellationToken);
        await BumpAsync(owner, repo, RepoDataKind.Gates, cancellationToken);
        Broadcast("deployment_review", owner, repo, headers, runId: (long?)deploymentReviewEvent.WorkflowRun?.Id, action: deploymentReviewEvent.Action);
    }

    private void Broadcast(string type, string? owner, string? repo, WebhookHeaders headers, long? workflowId = null, long? runId = null, int? pullRequestNumber = null, WorkflowRunModel? run = null, PullRequestEventData? pullRequest = null, string? action = null, string? headSha = null)
    {
        if (String.IsNullOrEmpty(owner) || String.IsNullOrEmpty(repo)) return;
        broadcaster.Publish(new GitHubEvent
        {
            Type = type,
            Action = action,
            Owner = owner,
            Repo = repo,
            WorkflowId = workflowId,
            RunId = runId,
            PullRequestNumber = pullRequestNumber,
            HeadSha = headSha,
            DeliveryId = headers.Delivery,
            Run = run,
            PullRequest = pullRequest,
        });
    }

    private async ValueTask BumpAsync(string? owner, string? repo, RepoDataKind kind, CancellationToken cancellationToken)
    {
        if (String.IsNullOrEmpty(owner) || String.IsNullOrEmpty(repo)) return;
        await versions.BumpAsync(owner, repo, kind, cancellationToken);
    }

    private static (string? Owner, string? Repo) RepoOf(Octokit.Webhooks.Models.Repository? repository) =>
        (repository?.Owner.Login, repository?.Name);

    protected override async ValueTask ProcessInstallationWebhookAsync(WebhookHeaders headers, InstallationEvent installationEvent, InstallationAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;

        var installation = installationEvent.Installation;
        var info = new InstallationInfo
        {
            Account = installation.Account.Login,
            AccountId = (long)installation.Account.Id,
            Type = installation.Account.Type?.ToString() ?? "User",
        };
        var repos = installationEvent.Repositories?.Select(r => r.FullName) ?? [];

        if (action == InstallationAction.Created)
        {
            await registry.SaveInstallationAsync((long)installation.Id, info, repos, cancellationToken);
            logger.LogInformation("installation.created id={Id} account={Account}", installation.Id, info.Account);
        }
        else if (action == InstallationAction.Deleted)
        {
            await registry.RemoveInstallationAsync((long)installation.Id, cancellationToken);
            logger.LogInformation("installation.deleted id={Id}", installation.Id);
        }
        else if (action == InstallationAction.Suspend)
        {
            await registry.SetSuspendedAsync((long)installation.Id, suspended: true, cancellationToken);
            logger.LogInformation("installation.suspend id={Id}", installation.Id);
        }
        else if (action == InstallationAction.Unsuspend)
        {
            await registry.SetSuspendedAsync((long)installation.Id, suspended: false, cancellationToken);
            logger.LogInformation("installation.unsuspend id={Id}", installation.Id);
        }
        else
        {
            logger.LogInformation("installation.{Action} id={Id} (no-op)", installationEvent.Action, installation.Id);
        }
    }

    protected override async ValueTask ProcessInstallationRepositoriesWebhookAsync(WebhookHeaders headers, InstallationRepositoriesEvent installationRepositoriesEvent, InstallationRepositoriesAction action, CancellationToken cancellationToken = default)
    {
        if (!await ClaimAsync(headers, cancellationToken)) return;

        var installationId = (long)installationRepositoriesEvent.Installation.Id;

        if (action == InstallationRepositoriesAction.Added)
        {
            var added = installationRepositoriesEvent.RepositoriesAdded?.Select(r => r.FullName) ?? [];
            await registry.AddRepositoriesAsync(installationId, added, cancellationToken);
            logger.LogInformation("installation_repositories.added id={Id} count={Count}", installationId, added.Count());
        }
        else if (action == InstallationRepositoriesAction.Removed)
        {
            var removed = installationRepositoriesEvent.RepositoriesRemoved?.Select(r => r.FullName) ?? [];
            await registry.RemoveRepositoriesAsync(installationId, removed, cancellationToken);
            logger.LogInformation("installation_repositories.removed id={Id} count={Count}", installationId, removed.Count());
        }
    }

    private async ValueTask<bool> ClaimAsync(WebhookHeaders headers, CancellationToken cancellationToken)
    {
        var deliveryId = headers.Delivery;
        if (String.IsNullOrEmpty(deliveryId)) return true;

        var first = await registry.TryClaimDeliveryAsync(deliveryId, cancellationToken);
        if (!first)
        {
            logger.LogDebug("Duplicate webhook delivery {DeliveryId} ignored.", deliveryId);
        }
        return first;
    }
}
