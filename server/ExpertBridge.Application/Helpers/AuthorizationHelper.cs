using System.Security.Claims;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Application.Helpers;

/// <summary>
///     Provides helper methods for authorization and user context management in API requests.
/// </summary>
/// <remarks>
///     This helper class simplifies accessing the currently authenticated user from the HTTP context
///     throughout the application layer, particularly in domain services that need user context.
///     <code>
/// public class PostService
/// {
///     private readonly AuthorizationHelper _authHelper;
///
///     public async Task&lt;Post&gt; GetMyPostAsync(string postId)
///     {
///         var currentUser = await _authHelper.GetCurrentUserAsync();
///         if (currentUser == null) throw new UnauthorizedException();
///
///         var post = await _dbContext.Posts.FindAsync(postId);
///         if (post.AuthorId != currentUser.Profile.Id)
///             throw new ForbiddenException();
///
///         return post;
///     }
/// }
/// </code>
///     Should be registered as scoped service to match HTTP request lifetime.
/// </remarks>
public sealed class AuthorizationHelper
{
    /// <summary>
    ///     The database context for querying user entities.
    /// </summary>
    private readonly ExpertBridgeDbContext _dbContext;

    /// <summary>
    ///     The HTTP context accessor for retrieving authentication claims from the current request.
    /// </summary>
    private readonly IHttpContextAccessor _httpContextAccessor;

    /// <summary>
    ///     Initializes a new instance of the <see cref="AuthorizationHelper" /> class with database context and HTTP context
    ///     accessor.
    /// </summary>
    /// <param name="dbContext">
    ///     The database context for loading user entities.
    /// </param>
    /// <param name="httpContextAccessor">
    ///     The HTTP context accessor for accessing authentication claims from the current request.
    /// </param>
    /// <remarks>
    ///     Both dependencies are injected as scoped services, ensuring they're tied to the HTTP request lifetime.
    ///     IHttpContextAccessor must be registered in DI: services.AddHttpContextAccessor()
    /// </remarks>
    public AuthorizationHelper(
        ExpertBridgeDbContext dbContext,
        IHttpContextAccessor httpContextAccessor)
    {
        _dbContext = dbContext;
        _httpContextAccessor = httpContextAccessor;
    }

    /// <summary>
    ///     Retrieves the currently authenticated user from the database with the Profile navigation property populated.
    /// </summary>
    /// <returns>
    ///     A task representing the asynchronous operation, containing:
    ///     - The <see cref="User" /> entity with Profile loaded if the user is authenticated
    ///     - null if no user is authenticated or authentication validation failed
    /// </returns>
    public async Task<User?> GetCurrentUserAsync()
    {
        var user = await UsersForPrincipal(_dbContext, _httpContextAccessor.HttpContext?.User)
            .Include(u => u.Profile)
            .FirstOrDefaultAsync();
        return user;
    }

    /// <summary>
    ///     Retrieves the current user and their profile, or explains why there is none.
    /// </summary>
    /// <returns>The current <see cref="User" />, with a non-null <see cref="User.Profile" />.</returns>
    /// <exception cref="UnauthorizedException">The request is not authenticated (no or invalid token).</exception>
    /// <exception cref="ProfileNotProvisionedException">
    ///     The session is valid but resolves to no user with a profile yet (an account state, answered as 409).
    /// </exception>
    public async Task<User> GetCurrentUserWithProfileOrThrowAsync()
    {
        if (_httpContextAccessor.HttpContext?.User.Identity?.IsAuthenticated != true)
        {
            throw new UnauthorizedException("User is not authenticated.");
        }

        var user = await GetCurrentUserAsync();
        if (user?.Profile == null)
        {
            throw new ProfileNotProvisionedException();
        }

        return user;
    }

    /// <summary>
    ///     Retrieves only the profile ID of the currently authenticated user.
    /// </summary>
    /// <returns>
    ///     The profile ID, or <see langword="null" /> if no user is authenticated, the user doesn't exist, or the
    ///     user has no (non-deleted) profile.
    /// </returns>
    /// <remarks>
    ///     Selects a single column instead of materializing the <see cref="User" /> and its profile (including the
    ///     profile's embedding vector), which matters on hot anonymous-friendly read endpoints.
    /// </remarks>
    public async Task<string?> GetCurrentUserProfileIdAsync()
    {
        return await UsersForPrincipal(_dbContext, _httpContextAccessor.HttpContext?.User)
            .AsNoTracking()
            .Select(u => u.Profile != null ? u.Profile.Id : null)
            .FirstOrDefaultAsync();
    }

    /// <summary>Looks up only the exact validated pair. Never falls back to email or a legacy provider ID.</summary>
    public static IQueryable<User> UsersBoundTo(ExpertBridgeDbContext db, VerifiedFirebaseIdentity identity) =>
        db.Users.Where(u => u.FirebaseIdentityBinding != null &&
            u.FirebaseIdentityBinding.Issuer == identity.FirebaseIssuer &&
            u.FirebaseIdentityBinding.Subject == identity.FirebaseSubject);

    /// <summary>Resolves ordinary profile access, keeping email-only compatibility only for unbound legacy users.</summary>
    public static IQueryable<User> UsersForPrincipal(ExpertBridgeDbContext db, ClaimsPrincipal? principal)
    {
        if (principal?.Identity?.IsAuthenticated != true)
        {
            return db.Users.Where(_ => false);
        }

        var identity = VerifiedFirebaseIdentity.FromPrincipal(principal);
        if (identity == null)
        {
            var email = principal.FindFirstValue(ClaimTypes.Email);
            return db.Users.Where(u => u.FirebaseIdentityBinding == null && u.Email == email);
        }

        var boundUsers = UsersBoundTo(db, identity);
        if (!identity.IsEmailVerified || string.IsNullOrEmpty(identity.FirebaseEmail))
        {
            return boundUsers;
        }

        return db.Users.Where(u => (u.FirebaseIdentityBinding != null &&
                    u.FirebaseIdentityBinding.Issuer == identity.FirebaseIssuer &&
                    u.FirebaseIdentityBinding.Subject == identity.FirebaseSubject) ||
                (u.FirebaseIdentityBinding == null && u.Email == identity.FirebaseEmail))
            .OrderByDescending(u => u.FirebaseIdentityBinding != null);
    }
}
