using System.Text.Json;
using Asm.Wrangler.Api.Models;
using Asm.Wrangler.Api.Models.Dashboard;
using Asm.Wrangler.Api.Services;
using Octokit;
using Xunit;

namespace Asm.Wrangler.Tests;

public class CacheSerialisationTests
{
    [Theory]
    [InlineData("failure", "completed", WorkflowStatus.Red)]
    [InlineData(null, "in_progress", WorkflowStatus.Running)]
    public void WorkflowRunModel_round_trips_through_the_cache(string? conclusion, string status, WorkflowStatus expected)
    {
        WorkflowRunModel run = new()
        {
            Id = 1,
            WorkflowId = 2,
            NodeId = "node1",
            Conclusion = conclusion is null ? (StringEnum<WorkflowRunConclusion>?)null : new StringEnum<WorkflowRunConclusion>(conclusion),
            HeadBranch = "main",
            Event = "push",
            RunNumber = 3,
            Status = new StringEnum<WorkflowRunStatus>(status),
            CreatedAt = DateTimeOffset.Parse("2026-11-30T00:00:00Z"),
            UpdatedAt = DateTimeOffset.Parse("2026-11-30T00:05:00Z"),
            HtmlUrl = "https://github.com/owner/repo/actions/runs/1",
        };

        var json = JsonSerializer.Serialize<IEnumerable<WorkflowRunModel>>([run], GitHubService.CacheJsonOptions);
        var restored = Assert.Single(JsonSerializer.Deserialize<IEnumerable<WorkflowRunModel>>(json, GitHubService.CacheJsonOptions)!);

        Assert.Equal(run, restored);
        Assert.Equal(expected, restored.WorkflowStatus);
    }
}
