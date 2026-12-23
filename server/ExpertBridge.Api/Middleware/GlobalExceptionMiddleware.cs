// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Diagnostics;
using ExpertBridge.Core.Exceptions;
using FluentValidation;
using Serilog;
using Serilog.Context;

namespace ExpertBridge.Api.Middleware;

internal sealed class GlobalExceptionMiddleware
{
    /// <summary>Seconds a client should wait before retrying after <c>profile_not_provisioned</c>.</summary>
    internal const string ProfileNotProvisionedRetryAfterSeconds = "2";

    private readonly RequestDelegate _next;

    public GlobalExceptionMiddleware(RequestDelegate next)
    {
        _next = next;
    }

    public async Task InvokeAsync(HttpContext httpContext)
    {
        try
        {
            using (LogContext.PushProperty("CorrelationId", httpContext.TraceIdentifier))
            {
                await _next(httpContext);
                Log.Information(
                    "Request {Endpoint} with TraceId: {TraceId} has been processed successfully.",
                    httpContext.GetEndpoint()?.DisplayName,
                    Activity.Current?.Id
                );
            }
        }
        catch (HttpNotFoundException ex)
        {
            Log.Error(
                ex,
                "Could not process the request with TraceId: {TraceId}\n" +
                "Endpoint: {Endpoint}\n" +
                "Exception: {Exception}\n" +
                "TargetSite: {TargetSite}",
                Activity.Current?.Id,
                httpContext.GetEndpoint()?.DisplayName,
                ex.Message,
                ex.TargetSite);

            await Results.NotFound(ex.Message)
                .ExecuteAsync(httpContext);
        }
        catch (ProfileNotProvisionedException ex)
        {
            // An account state, not an authentication failure: the token is valid, so this is never a 401 (#476).
            Log.Warning(
                "Request {Endpoint} with TraceId: {TraceId} has a valid session without a provisioned profile.",
                httpContext.GetEndpoint()?.DisplayName,
                Activity.Current?.Id);

            httpContext.Response.Headers.RetryAfter = ProfileNotProvisionedRetryAfterSeconds;
            await Results.Problem(
                    ex.Message,
                    title: "Profile not provisioned.",
                    statusCode: StatusCodes.Status409Conflict,
                    extensions: new Dictionary<string, object?>
                    {
                        { "code", ProfileNotProvisionedException.Code }, { "traceId", Activity.Current?.Id }
                    }
                )
                .ExecuteAsync(httpContext);
        }
        catch (UnauthorizedException ex)
        {
            Log.Error(
                ex,
                "Could not process the request with TraceId: {TraceId}\n" +
                "Endpoint: {Endpoint}\n" +
                "Exception: {Exception}\n" +
                "TargetSite: {TargetSite}",
                Activity.Current?.Id,
                httpContext.GetEndpoint()?.DisplayName,
                ex.Message,
                ex.TargetSite);

            await Results.Unauthorized()
                .ExecuteAsync(httpContext);
        }
        catch (ForbiddenAccessException ex)
        {
            Log.Error(
                ex,
                "Could not process the request with TraceId: {TraceId}\n" +
                "Endpoint: {Endpoint}\n" +
                "Exception: {Exception}\n" +
                "TargetSite: {TargetSite}",
                Activity.Current?.Id,
                httpContext.GetEndpoint()?.DisplayName,
                ex.Message,
                ex.TargetSite);

            await Results.Forbid()
                .ExecuteAsync(httpContext);
        }
        catch (ValidationException validationEx)
        {
            var errors = validationEx.Errors
                .GroupBy(e => e.PropertyName)
                .ToDictionary(
                    g => g.Key,
                    g => g.Select(e => e.ErrorMessage).ToArray()
                );

            Log.Error(
                validationEx,
                "Could not process the request with TraceId: {TraceId}\n" +
                "Endpoint: {Endpoint}\n" +
                "Exception: {Exception}\n" +
                "TargetSite: {TargetSite}",
                Activity.Current?.Id,
                httpContext.GetEndpoint()?.DisplayName,
                validationEx.Message,
                validationEx.TargetSite);

            await Results.ValidationProblem(
                    errors,
                    title: "Validation Failed",
                    statusCode: StatusCodes.Status400BadRequest,
                    extensions: new Dictionary<string, object?> { { "traceId", httpContext.TraceIdentifier } }
                )
                .ExecuteAsync(httpContext);
        }
        catch (Exception ex)
        {
            Log.Error(
                ex,
                "Could not process the request with TraceId: {TraceId}\n" +
                "Endpoint: {Endpoint}\n" +
                "Exception: {Exception}\n" +
                "TargetSite: {TargetSite}",
                Activity.Current?.Id,
                httpContext.GetEndpoint()?.DisplayName,
                ex.Message,
                ex.TargetSite);

            await Results.Problem(
                    title: "An error occurred while processing your request.",
                    statusCode: StatusCodes.Status400BadRequest,
                    extensions: new Dictionary<string, object?>
                    {
                        { "traceId", Activity.Current?.Id },
                        { "Endpoint", httpContext.GetEndpoint()?.DisplayName },
                        { "message", ex.Message }
                    }
                )
                .ExecuteAsync(httpContext);
        }
    }
}
