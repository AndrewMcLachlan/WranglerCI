using Asm.Wrangler.Api.Commands;
using Asm.Wrangler.Api.Models.PullRequests;
using Asm.Wrangler.Api.Services;
using Postie.Cqrs.Queries;

namespace Asm.Wrangler.Api.Queries;

/// <summary>
/// Request for the current status of specific pull requests.
/// </summary>
public record PullRequestStatuses : IQuery<IEnumerable<PullRequestStatusModel>>
{
    /// <summary>
    /// The pull requests to report on. Any that GitHub can't report are left out of the result.
    /// </summary>
    public IReadOnlyList<ApprovePullRequests.PullRequestReference> PullRequests { get; init; } = [];
}

internal class PullRequestStatusesHandler(IPullRequestService service) : IQueryHandler<PullRequestStatuses, IEnumerable<PullRequestStatusModel>>
{
    public ValueTask<IEnumerable<PullRequestStatusModel>> Handle(PullRequestStatuses query, CancellationToken cancellationToken) =>
        new(service.GetPullRequestStatusesAsync(query, cancellationToken));
}
