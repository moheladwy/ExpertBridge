// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Contract.Requests.UpdateUserRequest;
using ExpertBridge.Contract.Responses;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace ExpertBridge.Api.Controllers;

/// <summary>
///     Provides API endpoints for user account management and authentication.
/// </summary>
[ApiController]
[Route("api/[controller]")]
[Authorize]
public sealed class UsersController : ControllerBase
{
    /// <summary>
    ///     Represents the service for handling user-related operations and business logic.
    /// </summary>
    private readonly UserService _userService;

    /// <summary>
    ///     Provides API endpoints for user account management and authentication.
    /// </summary>
    public UsersController(UserService userService)
    {
        _userService = userService;
    }

    /// <summary>
    ///     Provisions the application account for the caller's Firebase identity, or syncs an existing one.
    /// </summary>
    /// <param name="request">The update request containing the user's new information.</param>
    /// <param name="cancellationToken">The request cancellation token.</param>
    /// <returns>
    ///     The binding, with <c>outcome</c> <c>created</c>, <c>updated</c> or <c>unchanged</c>. Repeating the same
    ///     request is <c>unchanged</c> and writes nothing.
    /// </returns>
    /// <exception cref="ArgumentNullException">Thrown when the request parameter is null.</exception>
    /// <response code="200">The account is bound; see <c>outcome</c>.</response>
    /// <response code="401">The token is missing or invalid, or its email/subject do not match the request.</response>
    /// <response code="409">
    ///     The account cannot be bound. The problem <c>code</c> says why: <c>email_bound_to_other_identity</c>,
    ///     <c>email_ambiguous</c>, <c>account_deleted</c>, <c>email_not_verified</c> or <c>profile_deleted</c>.
    /// </response>
    /// <remarks>
    ///     This endpoint also creates an associated profile for new users. It is exempt from the email-verified gate.
    /// </remarks>
    [HttpPut]
    public async Task<ActionResult<UserBindingResponse>> Update([FromBody] UpdateUserRequest request,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var identity = VerifiedFirebaseIdentity.FromPrincipal(User);
        if (identity is null || string.IsNullOrWhiteSpace(identity.FirebaseEmail) ||
            !string.Equals(identity.FirebaseEmail, request.Email, StringComparison.Ordinal) ||
            (request.ProviderId != null && !string.Equals(identity.FirebaseSubject, request.ProviderId, StringComparison.Ordinal)))
        {
            return Unauthorized();
        }

        var result = await _userService.UpdateUserAsync(request, identity, cancellationToken);
        if (result.Refusal is { } code)
        {
            var problem = new ProblemDetails
            {
                Status = StatusCodes.Status409Conflict,
                Title = "The account cannot be bound to this sign-in.",
                Detail = RefusalDetail(code)
            };
            problem.Extensions["code"] = code;
            return Conflict(problem);
        }

        return result.ToResponse();
    }

    /// <summary>
    ///     Reads the caller's account binding without writing (for example after a lost <c>PUT</c> reply).
    /// </summary>
    /// <returns>The binding with outcome <c>unchanged</c>.</returns>
    /// <response code="200">The caller's identity is bound to an account with a profile.</response>
    /// <response code="401">The token is missing or invalid.</response>
    /// <response code="409">No account is bound yet: problem <c>code</c> <c>profile_not_provisioned</c>.</response>
    /// <remarks>Exempt from the email-verified gate, like the <c>PUT</c>.</remarks>
    [HttpGet("binding")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<ActionResult<UserBindingResponse>> GetBinding()
    {
        var identity = VerifiedFirebaseIdentity.FromPrincipal(User);
        if (identity is null)
        {
            return Unauthorized();
        }

        return await _userService.GetBindingAsync(identity);
    }

    private static string RefusalDetail(string code) => code switch
    {
        UserBindingProblemCodes.EmailBoundToOtherIdentity => "This email is linked to another sign-in method.",
        UserBindingProblemCodes.EmailAmbiguous => "More than one account matches this email. Contact support.",
        UserBindingProblemCodes.AccountDeleted => "The account for this email has been deleted.",
        UserBindingProblemCodes.EmailNotVerified => "Verify your email address, then try again.",
        UserBindingProblemCodes.ProfileDeleted => "The profile for this account has been deleted.",
        _ => "The account cannot be bound to this sign-in."
    };
}
