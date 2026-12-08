using ExpertBridge.Api.Services;
using ExpertBridge.Application.EmbeddingService;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Services;
using ExpertBridge.Contract.Requests.RegisterUser;
using ExpertBridge.Notifications;
using FluentValidation;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace ExpertBridge.Api.Extensions;

/// <summary>
///     Provides extension methods for registering domain services and their dependencies
///     into the application's dependency injection system.
/// </summary>
internal static class DomainServices
{
    /// <summary>
    ///     Registers domain services and dependencies for the application into the provided <see cref="IServiceCollection" />.
    /// </summary>
    /// <param name="services">The <see cref="IServiceCollection" /> to add the domain services to.</param>
    /// <returns>The <see cref="IServiceCollection" /> with domain services registered.</returns>
    public static IServiceCollection AddDomainServices(this IServiceCollection services)
    {
        services.AddValidatorsFromAssemblyContaining<RegisterUserRequestValidator>()
            .AddScoped<AuthorizationHelper>()
            .AddScoped<INotificationProfileGroupResolver, NotificationProfileGroupResolver>()
            .AddScoped<S3Service>()
            ;

        services.AddSingleton<IEmbeddingService, OllamaEmbeddingService>();
        // Audited deletion timestamps come from the host clock; tests may register a fixed provider first.
        services.TryAddSingleton(TimeProvider.System);
        // Bound from the host configuration ("OwnerDelete" section); the class default applies when the section is absent.
        services.AddOptions<OwnerDeleteOptions>().BindConfiguration(OwnerDeleteOptions.Section);
        services
            .AddScoped<CommentService>()
            .AddScoped<MediaAttachmentService>()
            .AddScoped<TaggingService>()
            .AddScoped<UserService>()
            .AddScoped<OwnerDeleteContentEndpoint>()
            .AddScoped<OwnerDeleteContentCommand>()
            .AddScoped<PostService>()
            .AddScoped<JobPostingService>()
            .AddScoped<ProfileService>()
            .AddScoped<JobService>()
            .AddScoped<MessagingService>()
            .AddScoped<MediaService>()
            .AddScoped<SearchService>()
            .AddScoped<NotificationsService>()
            ;

        return services;
    }
}
