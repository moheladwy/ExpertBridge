using ExpertBridge.Contract.Messages;

namespace ExpertBridge.Tests.Unit.Contract;

/// <summary>The host rule shared by the API and the worker for Google photo moves (#474).</summary>
public sealed class GooglePhotoUrlTests
{
    [Theory]
    [InlineData("https://lh3.googleusercontent.com/a/photo=s96-c", true)]
    [InlineData("https://googleusercontent.com/a.png", true)]
    [InlineData("http://lh3.googleusercontent.com/a.png", false)]
    [InlineData("https://googleusercontent.com.evil.test/a.png", false)]
    [InlineData("https://evil.test/googleusercontent.com/a.png", false)]
    [InlineData("https://evil.test/?u=https://lh3.googleusercontent.com/a", false)]
    [InlineData("https://lh3.googleusercontent.com@evil.test/a.png", false)]
    [InlineData("https://user@lh3.googleusercontent.com/a.png", false)]
    [InlineData("lh3.googleusercontent.com/a.png", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void OnlyHttpsUrlsOnGooglesPhotoHostQualify(string? url, bool expected) =>
        GooglePhotoUrl.IsGooglePhoto(url).ShouldBe(expected);
}
