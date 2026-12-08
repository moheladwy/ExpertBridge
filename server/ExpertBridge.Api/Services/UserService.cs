using ExpertBridge.Application.Helpers;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Requests.UpdateUserRequest;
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
    ///     Updates a user entity in the database based on the provided request data.
    /// </summary>
    /// <param name="request">
    ///     The update user request containing the necessary information to update the user.
    /// </param>
    /// <param name="identity">The validated Firebase identity, never request data.</param>
    /// <param name="cancellationToken">The request cancellation token.</param>
    /// <returns>
    ///     The updated user entity, or null if an ambiguous or unavailable account needs reconciliation.
    /// </returns>
    /// <exception cref="System.ArgumentNullException">
    ///     Thrown when the provided request is null.
    /// </exception>
    /// <exception cref="FluentValidation.ValidationException">
    ///     Thrown if the validation of the provided request fails.
    /// </exception>
    [System.Diagnostics.CodeAnalysis.SuppressMessage("Globalization", "CA1304:Specify CultureInfo",
        Justification = "EF translates parameterless ToLower to PostgreSQL lower for detecting legacy case variants.")]
    internal async Task<User?> UpdateUserAsync(UpdateUserRequest request, VerifiedFirebaseIdentity identity,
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

        // Historical email and ProviderId can identify a collision, but neither establishes a Firebase binding.
        // Include inactive users and compare case variants conservatively rather than creating replacements.
        var comparableEmail = email.ToLowerInvariant();
        var emailMatches = await _dbContext.Users.IgnoreQueryFilters()
            .Include(u => u.FirebaseIdentityBinding)
            .Where(u => u.Email.ToLower() == comparableEmail)
            .Take(2).ToListAsync(cancellationToken);
        if (emailMatches.Count != 0)
        {
            var user = emailMatches[0];
            if (emailMatches.Count != 1 || user.IsDeleted || !string.Equals(user.Email, email, StringComparison.Ordinal))
            {
                return null;
            }

            var binding = user.FirebaseIdentityBinding;
            if (binding != null && (binding.Issuer != identity.FirebaseIssuer || binding.Subject != identity.FirebaseSubject))
            {
                return null;
            }

            if (binding == null && !identity.IsEmailVerified)
            {
                return null;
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
            { SqlState: PostgresErrorCodes.UniqueViolation, ConstraintName: "IX_Users_Email" or "IX_Users_ProviderId" or
                "IX_FirebaseIdentityBindings_Issuer_Subject" })
        {
            // Concurrent registration or commit retry: resolve only the authenticated pair, never the colliding fields.
            _dbContext.ChangeTracker.Clear();
            existing = await boundUsers.SingleOrDefaultAsync(cancellationToken);
            return existing == null ? null : await UpdateExistingAsync(existing, request, identity, cancellationToken);
        }

        if (string.IsNullOrWhiteSpace(request.ProfilePictureUrl))
        {
            await _publishEndpoint.Publish(new MoveProfileImageFromGoogleToS3Message { ProfileId = profile.Id },
                cancellationToken);
        }

        return newUser;
    }

    private async Task<User?> UpdateExistingAsync(User user, UpdateUserRequest request, VerifiedFirebaseIdentity identity,
        CancellationToken cancellationToken)
    {
        if (user.Profile is null || user.Profile.IsDeleted)
        {
            return null;
        }

        user.PhoneNumber = request.PhoneNumber ?? user.PhoneNumber;
        user.FirstName = request.FirstName ?? user.FirstName;
        user.LastName = request.LastName ?? user.LastName;
        user.IsEmailVerified = identity.IsEmailVerified;
        if (string.IsNullOrWhiteSpace(user.Profile.ProfilePictureUrl))
        {
            user.Profile.ProfilePictureUrl = request.ProfilePictureUrl;
        }

        await _dbContext.SaveChangesAsync(cancellationToken);
        return user;
    }

    /// <summary>
    ///     Retrieves the Profile of the current authenticated user, throwing an exception if not authenticated.
    /// </summary>
    /// <returns>
    ///     The authenticated user's <see cref="Profile" />.
    /// </returns>
    /// <exception cref="UnauthorizedException">
    ///     Thrown when the user is not authenticated or has no associated profile.
    /// </exception>
    /// <exception cref="UserNotFoundException">
    ///     Thrown when the profile is not found in the database (data integrity issue).
    /// </exception>
    /// <remarks>
    ///     Use in [Authorize] endpoints requiring guaranteed authentication (e.g., creating posts, updating profile).
    ///     Validates authentication and profile existence. The returned Profile always belongs to the authenticated user.
    /// </remarks>
    public async Task<Profile> GetCurrentUserProfileOrThrowAsync()
    {
        var user = await _authHelper.GetCurrentUserAsync();

        if (user == null)
        {
            throw new UnauthorizedException("User is not authenticated.");
        }

        if (string.IsNullOrEmpty(user.Profile?.Id))
        {
            // This case implies a data integrity issue or incomplete user setup
            // Log this as a server-side issue
            // Serilog.Log.Error("Authenticated user {UserId} has no associated ProfileId.", user.Id);
            throw new UnauthorizedException("User profile identifier is missing.");
        }

        if (user.Profile == null)
        {
            // Serilog.Log.Error("Profile not found in database for ProfileId {ProfileId} associated with User {UserId}.", user.Profile.Id, user.Id);
            throw new UserNotFoundException(
                $"User profile with id={user.Profile.Id} was not found."); // Or a generic Unauthorized
        }

        return user.Profile;
    }
}
