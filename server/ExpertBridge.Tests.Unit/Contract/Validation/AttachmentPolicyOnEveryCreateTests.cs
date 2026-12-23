using ExpertBridge.Contract.Requests.CreateComment;
using ExpertBridge.Contract.Requests.CreateJobPosting;
using ExpertBridge.Contract.Requests.MediaObject;

namespace ExpertBridge.Tests.Unit.Contract.Validation;

/// <summary>Comments and job postings attach media under the same shared policy as posts (#477).</summary>
public sealed class AttachmentPolicyOnEveryCreateTests
{
    [Theory]
    [InlineData("video/quicktime", false)]
    [InlineData("text/plain", false)]
    [InlineData("image/png", true)]
    public async Task CommentMedia_UsesTheSharedPolicy(string type, bool valid)
    {
        var request = new CreateCommentRequest
        {
            PostId = "a3f1c0de-0000-4000-8000-000000000001", Content = "A helpful answer",
            Media = [new MediaObjectRequest { Key = "k", Type = type }]
        };

        var result = await new CreateCommentRequestValidator().TestValidateAsync(request);

        result.Errors.Any(e => e.PropertyName == "Media[0].Type").ShouldBe(!valid);
    }

    [Theory]
    [InlineData("video/quicktime", false)]
    [InlineData("application/msword", false)]
    [InlineData("application/pdf", true)]
    public async Task JobPostingMedia_UsesTheSharedPolicy(string type, bool valid)
    {
        var request = new CreateJobPostingRequest
        {
            Title = "Build a website", Content = "We need a site", Area = "Cairo", Budget = 100,
            Media = [new MediaObjectRequest { Key = "k", Type = type }]
        };

        var result = await new CreateJobPostingRequestValidator().TestValidateAsync(request);

        result.Errors.Any(e => e.PropertyName == "Media[0].Type").ShouldBe(!valid);
    }
}
