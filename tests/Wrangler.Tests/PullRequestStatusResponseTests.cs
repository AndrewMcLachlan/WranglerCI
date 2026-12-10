using Asm.Wrangler.Api.GraphQL;
using Asm.Wrangler.Api.Models.PullRequests;
using Asm.Wrangler.Api.Services;
using Octokit.Internal;
using Xunit;

namespace Wrangler.Tests;

/// <summary>
/// The response goes through Octokit's own serializer, which binds only snake_case, so the query
/// aliases every multi-word field.
/// </summary>
public class PullRequestStatusResponseTests
{
    [Fact]
    public void Reads_each_pull_requests_status()
    {
        const string json = """
            {"data":{"repository":{
              "pr_12":{"number":12,"review_decision":"CHANGES_REQUESTED","merge_state_status":"BLOCKED","review_threads":{"nodes":[{"is_resolved":false},{"is_resolved":true},{"is_resolved":false}]},"commits":{"nodes":[{"commit":{"status_check_rollup":{"state":"FAILURE"}}}]}},
              "pr_13":{"number":13,"review_decision":"APPROVED","merge_state_status":"HAS_HOOKS","review_threads":{"nodes":[{"is_resolved":true}]},"commits":{"nodes":[{"commit":{"status_check_rollup":{"state":"SUCCESS"}}}]}},
              "pr_14":{"number":14,"review_decision":null,"merge_state_status":"DIRTY","review_threads":{"nodes":[]},"commits":{"nodes":[{"commit":{"status_check_rollup":{"state":"PENDING"}}}]}}
            }}}
            """;

        var statuses = new SimpleJsonSerializer().Deserialize<PullRequestStatusResponse>(json).ByNumber();

        Assert.Equal(new PullRequestStatus(2, ReviewDecision.ChangesRequested, MergeState.Blocked, CheckStatus.Failure), statuses[12].ToStatus());
        Assert.Equal(new PullRequestStatus(0, ReviewDecision.Approved, MergeState.HasHooks, CheckStatus.Success), statuses[13].ToStatus());
        Assert.Equal(new PullRequestStatus(0, null, MergeState.Dirty, CheckStatus.Pending), statuses[14].ToStatus());
    }

    [Theory]
    [InlineData("""{"status_check_rollup":{"state":"ERROR"}}""", CheckStatus.Failure)]
    [InlineData("""{"status_check_rollup":{"state":"EXPECTED"}}""", CheckStatus.Pending)]
    [InlineData("""{"status_check_rollup":null}""", CheckStatus.Success)]
    [InlineData("null", CheckStatus.Unknown)]
    public void Reads_the_head_commits_check_status(string commit, CheckStatus expected)
    {
        var json = """{"data":{"repository":{"pr_1":{"number":1,"commits":{"nodes":[{"commit":""" + commit + """}]}}}}}""";

        Assert.Equal(expected, new SimpleJsonSerializer().Deserialize<PullRequestStatusResponse>(json).ByNumber()[1].ToStatus().CheckStatus);
    }

    [Fact]
    public void Asks_for_each_pull_request_by_number()
    {
        var query = PullRequestStatusResponse.Query([7, 12]);

        Assert.Contains("pr_7: pullRequest(number: 7)", query);
        Assert.Contains("pr_12: pullRequest(number: 12)", query);
    }

    [Fact]
    public void Skips_a_pull_request_GitHub_cannot_find()
    {
        const string json = """{"data":{"repository":{"pr_7":null,"pr_12":{"number":12,"state":"OPEN"}}},"errors":[{"message":"Could not resolve to a PullRequest"}]}""";

        Assert.Equal([12], new SimpleJsonSerializer().Deserialize<PullRequestStatusResponse>(json).ByNumber().Keys);
    }

    [Theory]
    [InlineData("OPEN", true)]
    [InlineData("MERGED", false)]
    [InlineData("CLOSED", false)]
    public void Reports_whether_the_pull_request_is_open(string state, bool expected) =>
        Assert.Equal(expected, PullRequestService.ToStatusModel("owner", "repo", Node($$"""{"number":1,"state":"{{state}}"}"""), "ada").IsOpen);

    [Theory]
    [InlineData("ada", true)]
    [InlineData("octocat", false)]
    public void Only_your_own_pull_request_is_blocked_on_review(string author, bool expected)
    {
        var node = Node($$"""{"number":1,"state":"OPEN","author":{"login":"{{author}}"},"review_decision":"REVIEW_REQUIRED","merge_state_status":"BLOCKED"}""");

        Assert.Equal(expected, PullRequestService.ToStatusModel("owner", "repo", node, "Ada").Blockers.Contains(MergeBlocker.NeedsReview));
    }

    [Fact]
    public void A_draft_is_blocked() =>
        Assert.Contains(MergeBlocker.Draft, PullRequestService.ToStatusModel("owner", "repo", Node("""{"number":1,"state":"OPEN","is_draft":true}"""), "ada").Blockers);

    private static PullRequestStatusNode Node(string json) =>
        new SimpleJsonSerializer().Deserialize<PullRequestStatusResponse>("{\"data\":{\"repository\":{\"pr_1\":" + json + "}}}").ByNumber()[1];

    [Fact]
    public void Reports_nothing_when_GitHub_returns_errors_instead_of_data()
    {
        const string json = """{"data":null,"errors":[{"message":"Could not resolve to a Repository"}]}""";

        var response = new SimpleJsonSerializer().Deserialize<PullRequestStatusResponse>(json);

        Assert.Empty(response.ByNumber());
    }

    [Fact]
    public void Reads_the_merge_context()
    {
        const string json = """{"data":{"repository":{"pull_request":{"number":7,"author":{"login":"ada"},"review_decision":"REVIEW_REQUIRED"}}}}""";

        var pullRequest = new SimpleJsonSerializer().Deserialize<MergeContextResponse>(json).Data!.Repository!.PullRequest!;

        Assert.Equal("ada", pullRequest.Author!.Login);
        Assert.Equal(ReviewDecision.ReviewRequired, pullRequest.ToStatus().ReviewDecision);
    }

    [Fact]
    public void Reads_the_merge_contexts_node_id_and_merge_state()
    {
        const string json = """{"data":{"repository":{"pull_request":{"id":"PR_kwDO","number":7,"merge_state_status":"CLEAN","auto_merge_request":{"enabled_at":"2026-11-20T01:02:03Z"}}}}}""";

        var pullRequest = new SimpleJsonSerializer().Deserialize<MergeContextResponse>(json).Data!.Repository!.PullRequest!;

        Assert.Equal("PR_kwDO", pullRequest.Id);
        Assert.Equal(MergeState.Clean, pullRequest.ToStatus().MergeState);
        Assert.True(pullRequest.ToStatus().AutoMerge);
    }

    [Theory]
    [InlineData("""{"enabled_at":"2026-11-20T01:02:03Z"}""", true)]
    [InlineData("null", false)]
    public void Reads_whether_auto_merge_is_enabled(string autoMergeRequest, bool expected)
    {
        var json = """{"data":{"repository":{"pr_1":{"number":1,"auto_merge_request":""" + autoMergeRequest + """}}}}""";

        Assert.Equal(expected, new SimpleJsonSerializer().Deserialize<PullRequestStatusResponse>(json).ByNumber()[1].ToStatus().AutoMerge);
    }

    [Fact]
    public void Reads_the_errors_enabling_auto_merge()
    {
        const string json = """{"data":{"enable_pull_request_auto_merge":null},"errors":[{"message":"Auto merge is not allowed for this repository"}]}""";

        var response = new SimpleJsonSerializer().Deserialize<EnableAutoMergeResponse>(json);

        Assert.Equal("Auto merge is not allowed for this repository", Assert.Single(response.Errors!).Message);
    }
}
