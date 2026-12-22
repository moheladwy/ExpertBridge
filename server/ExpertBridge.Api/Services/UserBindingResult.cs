using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Users;

namespace ExpertBridge.Api.Services;

/// <summary>What <see cref="UserService.UpdateUserAsync" /> did: a bound user and an outcome, or a refusal code.</summary>
/// <param name="User">The bound user, when not refused.</param>
/// <param name="Outcome">A <see cref="UserBindingResponse" /> outcome, when not refused.</param>
/// <param name="Refusal">A <see cref="UserBindingProblemCodes" /> code, when refused.</param>
internal sealed record UserBindingResult(User? User, string? Outcome, string? Refusal)
{
    /// <summary>A bound user and what the call did to it.</summary>
    public static UserBindingResult Bound(User user, string outcome) => new(user, outcome, null);

    /// <summary>A refusal with its problem code.</summary>
    public static UserBindingResult Refused(string code) => new(null, null, code);

    /// <summary>The response DTO for a bound result.</summary>
    /// <exception cref="InvalidOperationException">The result is a refusal.</exception>
    public UserBindingResponse ToResponse()
    {
        if (User?.Profile is null || Outcome is null)
            throw new InvalidOperationException("A refused binding has no response body.");

        return new UserBindingResponse
        {
            Outcome = Outcome,
            UserId = User.Id,
            ProfileId = User.Profile.Id,
            Email = User.Email,
            IsEmailVerified = User.IsEmailVerified,
            IsOnboarded = User.IsOnboarded
        };
    }
}
