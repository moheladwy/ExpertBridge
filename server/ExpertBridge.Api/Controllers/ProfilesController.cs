using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Settings;
using ExpertBridge.Contract.Requests.OnboardUser;
using ExpertBridge.Contract.Requests.ProfileHistory;
using ExpertBridge.Contract.Requests.UpdateProfileRequest;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Exceptions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace ExpertBridge.Api.Controllers;

/// <summary>
///     Provides API endpoints for profile management, including retrieval, updates, onboarding, and skill management.
/// </summary>
[ApiController]
[Route("api/[controller]")]
[Authorize]
public sealed class ProfilesController : ControllerBase
{
    private readonly AuthorizationHelper _authHelper;
    private readonly ProfileService _profileService;
    private readonly UserService _userService;

    /// <summary>
    ///     Initializes a new instance of the <see cref="ProfilesController" /> class.
    /// </summary>
    /// <param name="authHelper">Helper for user authorization operations.</param>
    /// <param name="userService">Service for user-related operations.</param>
    /// <param name="profileService">Service for profile management operations.</param>
    public ProfilesController(
        AuthorizationHelper authHelper,
        UserService userService,
        ProfileService profileService)
    {
        _authHelper = authHelper;
        _userService = userService;
        _profileService = profileService;
    }

    /// <summary>
    ///     Retrieves the profile of the currently authenticated user.
    /// </summary>
    /// <returns>The <see cref="ProfileResponse" />for the authenticated user.</returns>
    /// <response code="200">Returns the user's profile.</response>
    /// <response code="401">If the request is not authenticated (missing, invalid or expired token).</response>
    /// <response code="409">
    ///     If the session is valid but has no provisioned profile yet: problem <c>code</c>
    ///     <c>profile_not_provisioned</c>, with <c>Retry-After</c>. Provision with <c>PUT /api/users</c>, then retry.
    /// </response>
    /// <exception cref="UnauthorizedException">Thrown when the request is not authenticated.</exception>
    /// <exception cref="ProfileNotProvisionedException">Thrown when the session has no provisioned profile yet.</exception>
    /// <exception cref="OperationCanceledException">Thrown when the operation is canceled via the cancellation token.</exception>
    [HttpGet]
    public async Task<ProfileResponse> GetProfile(CancellationToken cancellationToken = default)
    {
        return await _profileService.GetCurrentProfileResponseAsync(cancellationToken);
    }

    /// <summary>
    ///     Retrieves a profile by its ID with current visible contribution counts.
    /// </summary>
    /// <param name="id">The ID of the profile to retrieve.</param>
    /// <param name="cancellationToken">Cancellation token for the operation.</param>
    /// <returns>
    ///     The public view of the profile (<see cref="PublicProfileResponse" />): no email, phone number or user ID.
    ///     The owner reads their own contact data from <c>GET /api/profiles</c>.
    /// </returns>
    /// <response code="200">Returns the profile with the specified ID.</response>
    /// <response code="404">If the profile is not found.</response>
    /// <exception cref="ArgumentException">Thrown when profileId is null or empty.</exception>
    /// <exception cref="ProfileNotFoundException">Thrown when the profile with the specified ID is not found.</exception>
    /// <exception cref="OperationCanceledException">Thrown when the operation is canceled via the cancellation token.</exception>
    [AllowAnonymous]
    [HttpGet("{id}")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<PublicProfileResponse> GetProfile(
        [FromRoute] string id,
        CancellationToken cancellationToken = default)
    {
        return await _profileService.GetPublicProfileResponseByIdAsync(id, cancellationToken);
    }

    /// <summary>Gets a page of public posts by profile ID. Defaults to page 1, 20 items, createdAt descending.</summary>
    /// <remarks>Sort by createdAt, updatedAt or popularity (net votes); order asc or desc. ID ascending breaks ties.
    /// UpdatedAt uses PostgreSQL null ordering. Personalized vote state is never shared cached.</remarks>
    [AllowAnonymous]
    [HttpGet("{profileId}/posts/paged")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    [ProducesResponseType(typeof(PagedResponse<PostResponse>), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<PagedResponse<PostResponse>> GetPostsPage(
        [FromRoute] string profileId,
        [FromQuery] ProfileHistoryRequest request,
        CancellationToken cancellationToken = default)
    {
        var viewerId = await _authHelper.GetCurrentUserProfileIdAsync();
        return await _profileService.GetPostsPageAsync(profileId, viewerId, request, cancellationToken);
    }

    /// <summary>Gets a flat page of top-level comment history by profile ID, including comments on job postings.</summary>
    /// <remarks>Uses the same pagination and sorting as posts. PostTitle is null when the associated post is unavailable.</remarks>
    [AllowAnonymous]
    [HttpGet("{profileId}/comments/paged")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    [ProducesResponseType(typeof(PagedResponse<ProfileCommentResponse>), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<PagedResponse<ProfileCommentResponse>> GetCommentsPage(
        [FromRoute] string profileId,
        [FromQuery] ProfileHistoryRequest request,
        CancellationToken cancellationToken = default)
    {
        var viewerId = await _authHelper.GetCurrentUserProfileIdAsync();
        return await _profileService.GetCommentsPageAsync(profileId, viewerId, request, cancellationToken);
    }

    /// <summary>
    ///     Onboards a user by setting their interests and marking them as onboarded.
    /// </summary>
    /// <param name="request">The onboarding request containing the user's interest tags.</param>
    /// <param name="cancellationToken">Cancellation token for the operation.</param>
    /// <returns>The updated <see cref="ProfileResponse" /> after onboarding.</returns>
    /// <response code="200">Returns the updated profile after successful onboarding.</response>
    /// <response code="400">If the request validation fails.</response>
    /// <response code="401">If the user is not authenticated.</response>
    /// <response code="404">If the user's profile is not found.</response>
    /// <exception cref="UnauthorizedAccessException">Thrown when the user is not authenticated.</exception>
    [HttpPost("onboard")]
    public async Task<ProfileResponse> OnboardUser(
        [FromBody] OnboardUserRequest request,
        CancellationToken cancellationToken)
    {
        var user = await _authHelper.GetCurrentUserAsync();
        if (user is null)
        {
            throw new UnauthorizedAccessException("The user is not authorized.");
        }

        return await _profileService.OnboardUserAsync(user, request, cancellationToken);
    }

    /// <summary>
    ///     Updates the authenticated user's profile information including personal details and skills.
    /// </summary>
    /// <param name="request">The profile update request containing new field values.</param>
    /// <param name="cancellationToken">Cancellation token for the operation.</param>
    /// <returns>The updated <see cref="ProfileResponse" />.</returns>
    /// <response code="200">Returns the updated profile.</response>
    /// <response code="400">If the request validation fails or username/phone number already exists.</response>
    /// <response code="401">If the user is not authenticated.</response>
    /// <response code="404">If the user's profile is not found.</response>
    /// <exception cref="UnauthorizedAccessException">Thrown when the user is not authenticated.</exception>
    [Authorize]
    [HttpPut]
    public async Task<ProfileResponse> UpdateProfile(
        [FromBody] UpdateProfileRequest request,
        CancellationToken cancellationToken)
    {
        var user = await _userService.GetCurrentUserPopulatedModelAsync();
        if (user is null)
        {
            throw new UnauthorizedAccessException("The user is not authorized.");
        }

        var profileResponse = await _profileService.UpdateProfileAsync(
            user,
            request,
            cancellationToken);

        return profileResponse;
    }

    /// <summary>
    ///     Checks if a username is available for use by the authenticated user.
    /// </summary>
    /// <param name="username">The username to check availability for.</param>
    /// <param name="cancellationToken">Cancellation token for the operation.</param>
    /// <returns>True if the username is available, false if it's already taken or is the current user's username.</returns>
    /// <response code="200">Returns true if the username is available, false otherwise.</response>
    /// <response code="400">If the username is null, empty, or whitespace.</response>
    /// <response code="401">If the user is not authenticated.</response>
    /// <exception cref="UnauthorizedAccessException">Thrown when the user is not authenticated.</exception>
    [Authorize]
    [HttpGet("is-username-available/{username}")]
    public async Task<bool> IsUsernameAvailable(
        [FromRoute] string username,
        CancellationToken cancellationToken = default)
    {
        var user = await _authHelper.GetCurrentUserAsync();
        if (user is null)
        {
            throw new UnauthorizedAccessException("The user is not authorized.");
        }

        return await _profileService.IsUsernameAvailableAsync(username, user.Profile, cancellationToken);
    }

    /// <summary>
    ///     Retrieves profiles similar to the current user based on AI vector embeddings.
    ///     For anonymous users, returns random suggestions.
    /// </summary>
    /// <param name="limit">The maximum number of profiles to return. Defaults to 5 if not specified.</param>
    /// <param name="cancellationToken">Cancellation token for the operation.</param>
    /// <returns>A list of suggested public profiles (<see cref="PublicProfileResponse" />).</returns>
    /// <response code="200">Returns a list of suggested profiles.</response>
    /// <remarks>
    ///     Uses cosine distance between UserInterestEmbedding vectors for authenticated users.
    ///     Generates random embedding for anonymous users to provide diverse suggestions.
    /// </remarks>
    [AllowAnonymous]
    [HttpGet("suggested")]
    public async Task<List<PublicProfileResponse>> GetSuggestedProfiles(
        [FromQuery] int? limit,
        CancellationToken cancellationToken = default)
    {
        var user = await _userService.GetCurrentUserPopulatedModelAsync();

        var profiles = await _profileService.GetSimilarProfilesAsync(
            user?.Profile,
            limit ?? 5,
            cancellationToken);

        return profiles;
    }

    /// <summary>
    ///     Retrieves profiles with the highest reputation scores.
    ///     Excludes the current user's profile if authenticated.
    /// </summary>
    /// <param name="limit">The maximum number of profiles to return. Defaults to 5 if not specified.</param>
    /// <param name="cancellationToken">Cancellation token for the operation.</param>
    /// <returns>Top public profiles (<see cref="PublicProfileResponse" />) ordered by reputation score descending.</returns>
    /// <response code="200">Returns a list of top reputation profiles.</response>
    /// <remarks>
    ///     Reputation is derived from upvotes, completed jobs, ratings, and community contributions.
    ///     The current user's profile is excluded from results when authenticated.
    /// </remarks>
    [AllowAnonymous]
    [HttpGet("top-reputation")]
    public async Task<List<PublicProfileResponse>> GetTopReputationProfiles(
        [FromQuery] int? limit,
        CancellationToken cancellationToken = default)
    {
        var user = await _userService.GetCurrentUserPopulatedModelAsync();

        var profiles = await _profileService.GetTopReputationProfilesAsync(
            user?.Profile,
            limit ?? 5,
            cancellationToken);

        return profiles;
    }

    /// <summary>
    ///     Retrieves the skills associated with the authenticated user's profile.
    /// </summary>
    /// <param name="cancellationToken">Cancellation token for the operation.</param>
    /// <returns>A list of skill names associated with the user's profile.</returns>
    /// <response code="200">Returns a list of skill names.</response>
    /// <response code="401">If the user is not authenticated.</response>
    /// <exception cref="UnauthorizedAccessException">Thrown when the user is not authenticated.</exception>
    [Authorize]
    [HttpGet("skills")]
    public async Task<List<string>> GetCurrentUserSkills(CancellationToken cancellationToken = default)
    {
        var user = await _userService.GetCurrentUserPopulatedModelAsync();
        if (user is null)
        {
            throw new UnauthorizedAccessException("The user is not authorized.");
        }

        return await _profileService.GetProfileSkillsByProfileIdAsync(user.Profile.Id, cancellationToken);
    }

    /// <summary>
    ///     Retrieves the skills associated with a specific profile by profile ID.
    /// </summary>
    /// <param name="profileId">The ID of the profile whose skills to retrieve.</param>
    /// <param name="cancellationToken">Cancellation token for the operation.</param>
    /// <returns>A list of skill names associated with the specified profile.</returns>
    /// <response code="200">Returns a list of skill names.</response>
    /// <response code="400">If the profileId is null or empty.</response>
    [AllowAnonymous]
    [HttpGet("{profileId}/skills")]
    public async Task<List<string>> GetProfileSkills(
        [FromRoute] string profileId,
        CancellationToken cancellationToken = default)
    {
        return await _profileService.GetProfileSkillsByProfileIdAsync(profileId, cancellationToken);
    }
}
