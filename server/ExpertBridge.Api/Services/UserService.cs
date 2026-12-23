using ExpertBridge.Application.Helpers;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Requests.UpdateUserRequest;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using FluentValidation;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace ExpertBridge.Api.Services;

/// <summary>
///     Provides user-related operations for retrieving the current authenticated user and their profile.
/// </summary>
/// <remarks>
///     This service wraps <see cref="AuthorizationHelper" /> to provide convenient methods for accessing
///     the currently authenticated user's information within the HTTP request context.
///     The service requires HttpContext and will not work in background workers.
///     Method selection:
///     - Use <see cref="GetCurrentUserPopulatedModelAsync" /> for full User entity with Profile
///     - Use <see cref="GetCurrentUserProfileIdOrEmptyAsync" /> for optional authentication scenarios
///     - Use <see cref="GetCurrentUserProfileOrThrowAsync" /> for endpoints requiring guaranteed authentication
///     - Use <see cref="UpdateUserAsync" /> to create or update user information
/// </remarks>
public sealed class UserService
{
    /// <summary>
    ///     Provides functionality to assist with user authorization and retrieval of current user information.
    /// </summary>
    private readonly AuthorizationHelper _authHelper;

    /// <summary>
    ///     Represents the database context for accessing and interacting with the ExpertBridge database.
    /// </summary>
    private readonly ExpertBridgeDbContext _dbContext;

    /// <summary>
    ///     Represents the MassTransit publish endpoint used for publishing events to the message bus.
    /// </summary>
    private readonly IPublishEndpoint _publishEndpoint;

    /// <summary>
    ///     Responsible for validating instances of <see cref="UpdateUserRequest" /> to ensure they meet defined rules and
    ///     constraints.
    /// </summary>
    private readonly IValidator<UpdateUserRequest> _updateUserRequestValidator;

    /// <summary>
    ///     Initializes a new instance of the <see cref="UserService" /> class.
    /// </summary>
    /// <param name="authHelper">
    ///     The authorization helper providing authentication context and user retrieval capabilities.
    /// </param>
    /// <param name="dbContext">
    ///     The database context for accessing the ExpertBridge database.
    /// </param>
    /// <param name="publishEndpoint">
    ///     The MassTransit publish endpoint for event publishing.
    /// </param>
    /// <param name="updateUserRequestValidator">
    ///     The validator for validating UpdateUserRequest instances.
    /// </param>
    public UserService(AuthorizationHelper authHelper,
        ExpertBridgeDbContext dbContext,
        IPublishEndpoint publishEndpoint,
        IValidator<UpdateUserRequest> updateUserRequestValidator)
    {
        _authHelper = authHelper;
        _dbContext = dbContext;
        _publishEndpoint = publishEndpoint;
        _updateUserRequestValidator = updateUserRequestValidator;
    }

    /// <summary>
    ///     Retrieves the current authenticated User entity with populated Profile navigation property.
    /// </summary>
    /// <returns>
    ///     The authenticated <see cref="User" /> with Profile, or null if not authenticated.
    /// </returns>
    /// <remarks>
    ///     Use when you need full user data (email, provider ID) in addition to profile information.
    ///     Performs a single database query with eager loading. Never throws exceptions.
    /// </remarks>
    public async Task<User?> GetCurrentUserPopulatedModelAsync()
    {
        return await _authHelper.GetCurrentUserAsync();
    }

    /// <summary>
    ///     Retrieves the Profile ID of the current authenticated user.
    /// </summary>
    /// <returns>
    ///     The Profile ID if authenticated, or <see cref="string.Empty" /> if not authenticated or profile doesn't exist.
    /// </returns>
    /// <remarks>
    ///     Ideal for [AllowAnonymous] endpoints that provide personalized content when authenticated
    ///     but still work for anonymous users. Never throws exceptions.
    /// </remarks>
    public async Task<string> GetCurrentUserProfileIdOrEmptyAsync()
    {
        return await _authHelper.GetCurrentUserProfileIdAsync() ?? string.Empty;
    }

    /// <summary>
    ///     Reads the caller's account binding without writing anything (<c>GET /api/users/binding</c>), so a client
    ///     can confirm a binding after a lost <c>PUT /api/users</c> reply instead of replaying the write.
    /// </summary>
    /// <returns>The binding, with outcome <c>unchanged</c>.</returns>
    /// <exception cref="UnauthorizedException">The request is not authenticated.</exception>
    /// <exception cref="ProfileNotProvisionedException">The session has no bound user with a profile.</exception>
    internal async Task<UserBindingResponse> GetBindingAsync(VerifiedFirebaseIdentity identity)
    {
        ArgumentNullException.ThrowIfNull(identity);

        // Only the exact issuer and subject: an unbound legacy account that merely shares the email is not a binding.
        var user = await AuthorizationHelper.UsersBoundTo(_dbContext, identity)
            .AsNoTracking()
            .Include(u => u.Profile)
            .FirstOrDefaultAsync();
        if (user?.Profile == null)
        {
            throw new ProfileNotProvisionedException();
        }

        return UserBindingResult.Bound(user, UserBindingResponse.Unchanged).ToResponse();
    }

    /// <summary>
    ///     Updates a user entity in the database based on the provided request data.
    /// </summary>
    /// <param name="request">
    ///     The update user request containing the necessary information to update the user.
    /// </param>
    /// <param name="identity">The validated Firebase identity, never request data.</param>
    /// <param name="cancellationToken">The request cancellation token.</param>
    /// <returns>
    ///     The bound user with what this call did (<c>created</c>, <c>updated</c> or <c>unchanged</c>), or the
    ///     <see cref="UserBindingProblemCodes" /> code of the refusal when an account needs reconciliation.
    /// </returns>
    /// <exception cref="System.ArgumentNullException">
    ///     Thrown when the provided request is null.
    /// </exception>
    /// <exception cref="FluentValidation.ValidationException">
    ///     Thrown if the validation of the provided request fails.
    /// </exception>
    [System.Diagnostics.CodeAnalysis.SuppressMessage("Globalization", "CA1304:Specify CultureInfo",
        Justification = "EF translates parameterless ToLower to PostgreSQL lower for detecting legacy case variants.")]
    internal async Task<UserBindingResult> UpdateUserAsync(UpdateUserRequest request, VerifiedFirebaseIdentity identity,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var validationResult = await _updateUserRequestValidator.ValidateAsync(request, cancellationToken);
        if (!validationResult.IsValid)
        {
            throw new ValidationException(validationResult.Errors);
        }

        var email = identity.FirebaseEmail!; // The controller requires a matching, non-empty signed email.
        var boundUsers = AuthorizationHelper.UsersBoundTo(_dbContext, identity).Include(u => u.Profile);
        var existing = await boundUsers.SingleOrDefaultAsync(cancellationToken);
        if (existing != null)
        {
            return await UpdateExistingAsync(existing, request, identity, cancellationToken);
        }

        // An account bound to exactly this identity but soft-deleted is account_deleted, whatever the email is now.
        if (await _dbContext.Users.IgnoreQueryFilters().AnyAsync(u => u.IsDeleted &&
                u.FirebaseIdentityBinding != null &&
                u.FirebaseIdentityBinding.Issuer == identity.FirebaseIssuer &&
                u.FirebaseIdentityBinding.Subject == identity.FirebaseSubject, cancellationToken))
        {
            return UserBindingResult.Refused(UserBindingProblemCodes.AccountDeleted);
        }

        // Historical email and ProviderId can identify a collision, but neither establishes a Firebase binding.
        // Include inactive users and compare case variants conservatively rather than creating replacements.
        var comparableEmail = email.ToLowerInvariant();
        var emailMatches = await _dbContext.Users.IgnoreQueryFilters()
            .Include(u => u.FirebaseIdentityBinding)
            .Where(u => u.Email.ToLower() == comparableEmail)
            .Take(2).ToListAsync(cancellationToken);
        if (emailMatches.Count != 0)
        {
            // Every email-matched path needs a proven address; until then, reveal nothing about the other account's
            // state (deleted, ambiguous or bound elsewhere).
            if (!identity.IsEmailVerified)
            {
                return UserBindingResult.Refused(UserBindingProblemCodes.EmailNotVerified);
            }

            var user = emailMatches[0];
            if (emailMatches.Count != 1 || !string.Equals(user.Email, email, StringComparison.Ordinal))
            {
                return UserBindingResult.Refused(UserBindingProblemCodes.EmailAmbiguous);
            }

            if (user.IsDeleted)
            {
                return UserBindingResult.Refused(UserBindingProblemCodes.AccountDeleted);
            }

            var binding = user.FirebaseIdentityBinding;
            if (binding != null && (binding.Issuer != identity.FirebaseIssuer || binding.Subject != identity.FirebaseSubject))
            {
                return UserBindingResult.Refused(UserBindingProblemCodes.EmailBoundToOtherIdentity);
            }

            // Preserve legacy profile sync with a verified email, but do not change its provider or create a binding.
            await _dbContext.Entry(user).Reference(u => u.Profile).LoadAsync(cancellationToken);
            return await UpdateExistingAsync(user, request, identity, cancellationToken);
        }

        var username = $"{email.Split('@')[0]}_{Guid.NewGuid()}";
        var newUser = new User
        {
            ProviderId = identity.FirebaseSubject,
            FirebaseIdentityBinding = new FirebaseIdentityBinding(identity.FirebaseIssuer, identity.FirebaseSubject),
            IsEmailVerified = identity.IsEmailVerified,
            Email = email,
            FirstName = request.FirstName,
            Username = username,
            LastName = request.LastName,
            PhoneNumber = request.PhoneNumber
        };
        var profile = new Profile
        {
            User = newUser,
            Email = email,
            FirstName = newUser.FirstName,
            LastName = newUser.LastName,
            Username = username,
            PhoneNumber = newUser.PhoneNumber,
            ProfilePictureUrl = request.ProfilePictureUrl
        };
        _dbContext.Profiles.Add(profile);

        try
        {
            // User, profile and verified binding are created in the same database transaction.
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException
            { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "PK_Users" or "IX_Users_Email" or
                "IX_Users_ProviderId" or "IX_FirebaseIdentityBindings_Issuer_Subject" })
        {
            // Concurrent registration or commit retry: resolve only the authenticated pair, never the colliding fields.
            _dbContext.ChangeTracker.Clear();
            existing = await boundUsers.SingleOrDefaultAsync(cancellationToken);
            // A retried commit that had in fact succeeded finds the row this call inserted: that is a creation.
            if (existing != null && existing.Id == newUser.Id)
            {
                return UserBindingResult.Bound(existing, UserBindingResponse.Created);
            }

            return existing == null
                ? UserBindingResult.Refused(identity.IsEmailVerified
                    ? UserBindingProblemCodes.EmailBoundToOtherIdentity
                    : UserBindingProblemCodes.EmailNotVerified)
                : await UpdateExistingAsync(existing, request, identity, cancellationToken);
        }

        // Copy a Google photo into our bucket now rather than at the next 10-hour sweep (#474).
        if (IsGooglePhoto(request.ProfilePictureUrl))
        {
            await _publishEndpoint.Publish(new MoveProfileImageFromGoogleToS3Message { ProfileId = profile.Id },
                cancellationToken);
        }

        return UserBindingResult.Bound(newUser, UserBindingResponse.Created);
    }

    private async Task<UserBindingResult> UpdateExistingAsync(User user, UpdateUserRequest request,
        VerifiedFirebaseIdentity identity, CancellationToken cancellationToken)
    {
        if (user.Profile is null || user.Profile.IsDeleted)
        {
            return UserBindingResult.Refused(UserBindingProblemCodes.ProfileDeleted);
        }

        user.PhoneNumber = request.PhoneNumber ?? user.PhoneNumber;
        user.FirstName = request.FirstName ?? user.FirstName;
        user.LastName = request.LastName ?? user.LastName;
        user.IsEmailVerified = identity.IsEmailVerified;
        var filledGooglePhoto = false;
        if (string.IsNullOrWhiteSpace(user.Profile.ProfilePictureUrl))
        {
            user.Profile.ProfilePictureUrl = request.ProfilePictureUrl;
            filledGooglePhoto = IsGooglePhoto(request.ProfilePictureUrl);
        }

        // A repeat of the same sync writes nothing and says so.
        if (!_dbContext.ChangeTracker.HasChanges())
        {
            return UserBindingResult.Bound(user, UserBindingResponse.Unchanged);
        }

        await _dbContext.SaveChangesAsync(cancellationToken);
        if (filledGooglePhoto)
        {
            await _publishEndpoint.Publish(new MoveProfileImageFromGoogleToS3Message { ProfileId = user.Profile.Id },
                cancellationToken);
        }

        return UserBindingResult.Bound(user, UserBindingResponse.Updated);
    }

    /// <summary>An https URL on Google's photo host, which the worker copies into the platform bucket.</summary>
    private static bool IsGooglePhoto(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
        uri.Scheme == Uri.UriSchemeHttps &&
        (uri.Host.Equals("googleusercontent.com", StringComparison.OrdinalIgnoreCase) ||
            uri.Host.EndsWith(".googleusercontent.com", StringComparison.OrdinalIgnoreCase));

    /// <summary>
    ///     Retrieves the Profile of the current authenticated user, throwing an exception if not authenticated.
    /// </summary>
    /// <returns>
    ///     The authenticated user's <see cref="Profile" />.
    /// </returns>
    /// <exception cref="UnauthorizedException">
    ///     Thrown when the request is not authenticated (answered as a bare 401).
    /// </exception>
    /// <exception cref="ProfileNotProvisionedException">
    ///     Thrown when the session is valid but has no bound user with a profile yet (answered as a coded 409).
    /// </exception>
    /// <remarks>
    ///     Use in [Authorize] endpoints requiring guaranteed authentication (e.g., creating posts, updating profile).
    ///     Validates authentication and profile existence. The returned Profile always belongs to the authenticated user.
    /// </remarks>
    public async Task<Profile> GetCurrentUserProfileOrThrowAsync()
    {
        var user = await _authHelper.GetCurrentUserWithProfileOrThrowAsync();
        return user.Profile;
    }
}
