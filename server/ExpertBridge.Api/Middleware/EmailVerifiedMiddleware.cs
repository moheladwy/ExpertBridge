// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Application.Helpers;
using ExpertBridge.Core.Exceptions;

namespace ExpertBridge.Api.Middleware;

public sealed class EmailVerifiedMiddleware
{
    private readonly RequestDelegate _next;

    public EmailVerifiedMiddleware(RequestDelegate next)
    {
        _next = next;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        // Allow initial creation for non email-verified users, and the read-only binding check that confirms it.
        if (IsAccountBindingRequest(context.Request))
        {
            await _next(context);
        }
        else
        {
            var isAuth = context.User?.Identity?.IsAuthenticated ?? false;

            if (isAuth)
            {
                var isEmailVerified = VerifiedFirebaseIdentity.FromPrincipal(context.User)?.IsEmailVerified == true;
                if (!isEmailVerified)
                {
                    throw new UnauthorizedException("Email not verified");
                }
            }

            await _next(context);
        }
    }

    private static bool IsAccountBindingRequest(HttpRequest request)
    {
        // Routing ignores a trailing slash, so the exemption must too.
        var path = request.Path.Value?.TrimEnd('/');
        if (string.IsNullOrEmpty(path))
        {
            return false;
        }

        return (HttpMethods.IsPut(request.Method) &&
                path.EndsWith("/api/users", StringComparison.OrdinalIgnoreCase)) ||
            (HttpMethods.IsGet(request.Method) &&
                path.EndsWith("/api/users/binding", StringComparison.OrdinalIgnoreCase));
    }
}
