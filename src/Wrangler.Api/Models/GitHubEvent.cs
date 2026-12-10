using Asm.Wrangler.Api.Models.Dashboard;
using Asm.Wrangler.Api.Webhooks;

namespace Asm.Wrangler.Api.Models;

/// <summary>
/// A minimal, sanitized notification of a webhook delivery, suitable
/// for broadcast to connected SSE clients. The payload tells the client
/// what to invalidate, not what changed.
/// </summary>
public record GitHubEvent
{
    public required string Type { get; init; }
    /// <summary>The webhook action, where the client acts on it (deployment_review).</summary>
    public string? Action { get; init; }
    public required string Owner { get; init; }
    public required string Repo { get; init; }
    public long? WorkflowId { get; init; }
    public long? RunId { get; init; }
    public int? PullRequestNumber { get; init; }
    /// <summary>The commit a check ran against, which identifies the pull requests it belongs to.</summary>
    public string? HeadSha { get; init; }
    public string? DeliveryId { get; init; }
    public WorkflowRunModel? Run { get; init; }
    public PullRequestEventData? PullRequest { get; init; }
}
