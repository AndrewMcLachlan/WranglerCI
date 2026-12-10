using Asm.Wrangler.Api.Models.PullRequests;

namespace Asm.Wrangler.Api.GraphQL;

/// <summary>
/// What GitHub reports about one pull request's readiness to merge.
/// </summary>
internal record PullRequestStatus(int UnresolvedThreads, ReviewDecision? ReviewDecision, MergeState? MergeState, CheckStatus CheckStatus, bool AutoMerge = false);

/// <summary>
/// The response to <see cref="Query"/>, shaped for Octokit's serializer.
/// </summary>
internal class PullRequestStatusResponse
{
    /// <summary>
    /// How many pull requests one query may ask about. Must stay small: GitHub times out (502/504) on large repos at 100.
    /// </summary>
    public const int MaxPullRequests = 25;

    // Fields must be aliased to snake_case: Octokit's serializer binds no other casing.
    private const string Fields = "number state is_draft: isDraft author { login } review_decision: reviewDecision merge_state_status: mergeStateStatus auto_merge_request: autoMergeRequest { enabled_at: enabledAt } review_threads: reviewThreads(first: 100) { nodes { is_resolved: isResolved } } commits(last: 1) { nodes { commit { status_check_rollup: statusCheckRollup { state } } } }";

    /// <summary>
    /// The query for the status of each of <paramref name="numbers"/>, open or not.
    /// </summary>
    public static string Query(IEnumerable<int> numbers) =>
        $"query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ {String.Join(' ', numbers.Select(n => $"pr_{n}: pullRequest(number: {n}) {{ ...status }}"))} }} }} fragment status on PullRequest {{ {Fields} }}";

    public PullRequestStatusesData? Data { get; set; }

    /// <summary>
    /// Each pull request GitHub could report, by number.
    /// </summary>
    public IReadOnlyDictionary<int, PullRequestStatusNode> ByNumber() =>
        (Data?.Repository?.Values ?? Enumerable.Empty<PullRequestStatusNode?>()).OfType<PullRequestStatusNode>().ToDictionary(pr => pr.Number);
}

internal class PullRequestStatusesData
{
    public Dictionary<string, PullRequestStatusNode?>? Repository { get; set; }
}

internal class MergeContextData
{
    public MergeContextRepository? Repository { get; set; }
}

internal class MergeContextRepository
{
    public PullRequestStatusNode? PullRequest { get; set; }
}

internal class PullRequestStatusConnection<T>
{
    public List<T>? Nodes { get; set; }
}

internal class PullRequestStatusNode
{
    public string? Id { get; set; }

    public int Number { get; set; }

    public string? State { get; set; }

    public bool IsDraft { get; set; }

    public PullRequestAuthor? Author { get; set; }

    public string? ReviewDecision { get; set; }

    public string? MergeStateStatus { get; set; }

    public PullRequestStatusConnection<ReviewThread>? ReviewThreads { get; set; }

    public PullRequestStatusConnection<HeadCommitNode>? Commits { get; set; }

    public AutoMergeRequest? AutoMergeRequest { get; set; }

    public PullRequestStatus ToStatus() => new(
        (ReviewThreads?.Nodes ?? []).Count(t => !t.IsResolved),
        ParseEnum<ReviewDecision>(ReviewDecision),
        ParseEnum<MergeState>(MergeStateStatus),
        CheckStatusOf(Commits?.Nodes?.LastOrDefault()?.Commit),
        AutoMergeRequest is not null);

    // A head commit with no rollup has no checks or statuses at all, which counts as passing.
    private static CheckStatus CheckStatusOf(HeadCommit? commit) => commit is null ? CheckStatus.Unknown : commit.StatusCheckRollup?.State switch
    {
        null or "SUCCESS" => CheckStatus.Success,
        "FAILURE" or "ERROR" => CheckStatus.Failure,
        _ => CheckStatus.Pending,
    };

    // GitHub sends SCREAMING_SNAKE_CASE values, such as CHANGES_REQUESTED.
    private static T? ParseEnum<T>(string? value) where T : struct, Enum =>
        Enum.TryParse<T>(value?.Replace("_", String.Empty), ignoreCase: true, out var parsed) ? parsed : null;
}

internal class HeadCommitNode
{
    public HeadCommit? Commit { get; set; }
}

internal class HeadCommit
{
    public StatusCheckRollup? StatusCheckRollup { get; set; }
}

internal class StatusCheckRollup
{
    public string? State { get; set; }
}

internal class AutoMergeRequest
{
    public DateTimeOffset? EnabledAt { get; set; }
}

internal class PullRequestAuthor
{
    public string? Login { get; set; }
}

internal class ReviewThread
{
    public bool IsResolved { get; set; }
}

/// <summary>
/// The response to <see cref="Query"/>: what deciding whether to approve, merge now or enable auto-merge needs.
/// </summary>
internal class MergeContextResponse
{
    public const string Query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pull_request: pullRequest(number: $number) { id number author { login } review_decision: reviewDecision merge_state_status: mergeStateStatus auto_merge_request: autoMergeRequest { enabled_at: enabledAt } } } }";

    public MergeContextData? Data { get; set; }
}

/// <summary>
/// The response to <see cref="Mutation"/>, which enables auto-merge on one pull request.
/// </summary>
internal class EnableAutoMergeResponse
{
    public const string Mutation = "mutation($id: ID!, $method: PullRequestMergeMethod!) { enable_pull_request_auto_merge: enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { client_mutation_id: clientMutationId } }";

    public List<GraphQLError>? Errors { get; set; }
}

internal class GraphQLError
{
    public string? Message { get; set; }
}
