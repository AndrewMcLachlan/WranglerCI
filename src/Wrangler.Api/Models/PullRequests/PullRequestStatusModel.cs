namespace Asm.Wrangler.Api.Models.PullRequests;

/// <summary>
/// The part of a pull request that webhook deliveries don't carry: its checks and whether it can merge.
/// </summary>
public record PullRequestStatusModel
{
    /// <summary>
    /// The owner (user or organisation) of the repository.
    /// </summary>
    public required string RepositoryOwner { get; init; }

    /// <summary>
    /// The name of the repository.
    /// </summary>
    public required string RepositoryName { get; init; }

    /// <summary>
    /// The pull request number within the repository.
    /// </summary>
    public required int Number { get; init; }

    /// <summary>
    /// Whether the pull request is still open.
    /// </summary>
    public required bool IsOpen { get; init; }

    /// <summary>
    /// The aggregated check status for the head commit.
    /// </summary>
    public required CheckStatus CheckStatus { get; init; }

    /// <summary>
    /// The number of review conversations not yet resolved.
    /// </summary>
    public required int UnresolvedThreads { get; init; }

    /// <summary>
    /// Where the pull request stands against the branch's review requirements.
    /// <c>null</c> when no review is required.
    /// </summary>
    public ReviewDecision? ReviewDecision { get; init; }

    /// <summary>
    /// GitHub's view of whether the pull request can be merged now.
    /// </summary>
    public MergeState? MergeState { get; init; }

    /// <summary>
    /// What stops Wrangler merging the pull request for the current user. Incomplete while <see cref="MergeState"/> is <see cref="MergeState.Unknown"/>.
    /// </summary>
    public IReadOnlyList<MergeBlocker> Blockers { get; init; } = [];

    /// <summary>
    /// Whether GitHub will merge the pull request on its own once nothing blocks it.
    /// </summary>
    public bool AutoMerge { get; init; }
}
