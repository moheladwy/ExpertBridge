// Loopback-only test host, no Firebase, database, broker or external storage.
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Amazon.Runtime;
using Amazon.S3;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities;
using ExpertBridge.Extensions.AWS;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Messaging;
using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;

const string origin = "http://127.0.0.1:3478";
const string chat = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
// Production presigner settings (AwsS3__CacheControl, AwsS3__MaxFileSize) with local credentials.
var aws = new AwsSettings
{
    Region = "us-east-1",
    BucketName = "eb413-media",
    AwsKey = "loopback",
    AwsSecret = "loopback-secret",
    CacheControl = "public,max-age=31536000",
    MaxFileSize = 157286400,
};
var signer = new S3Service(
    new AmazonS3Client(new BasicAWSCredentials(aws.AwsKey, aws.AwsSecret), new AmazonS3Config
    {
        ServiceURL = origin,
        ForcePathStyle = true,
        AuthenticationRegion = aws.Region,
    }),
    new Settings(aws));
var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseUrls(origin);
builder.Logging.ClearProviders();
builder.Services.AddSignalR();
builder.Services.AddAuthorization();
builder.Services.AddSingleton<INotificationProfileGroupResolver, DelayedJoin>();
var app = builder.Build();
// Recognize WebSocket upgrade credentials before the test-only identity filter.
app.UseWebSockets();
app.Use(async (http, next) =>
{
    if (http.Request.Host.Value != "127.0.0.1:3478" || (http.Request.Headers.Origin.Count > 0 && http.Request.Headers.Origin != origin))
    {
        http.Response.StatusCode = 403;
        return;
    }
    if (http.Request.Path.StartsWithSegments("/api"))
    {
        var ticket = http.Request.Headers.Authorization.ToString();
        if (http.WebSockets.IsWebSocketRequest) ticket = "Bearer " + http.Request.Query["access_token"];
        if (ticket is not ("Bearer local-one" or "Bearer local-two")) { http.Response.StatusCode = 401; return; }
        http.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Name, "worker")], "loopback"));
    }
    await next();
});
app.UseAuthorization();
app.MapHub<MessagingHub>("/api/messagingHub");
app.MapHub<NotificationsHub>("/api/notificationsHub");
app.MapGet("/", () => Results.Content("<!doctype html><title>Local transport tests</title>", "text/html"));
var notes = new List<NotificationResponse>();
var messages = new List<Message>();
app.MapGet("/api/notifications", () => { lock (notes) return notes.ToArray(); });
app.MapGet("/api/messages", (string chatId) => { lock (messages) return messages.Where(m => m.ChatId == chatId).ToArray(); });
app.MapPost("/publish/{id}", async (string id, IHubContext<NotificationsHub, INotificationClient> inbox, IHubContext<MessagingHub, IMessagingClient> room) =>
{
    var note = new NotificationResponse { Id = id, Message = id, RecipientId = "worker", CreatedAt = DateTime.UtcNow };
    var item = new Message { Id = id, SenderId = "hirer", ReceiverId = "worker", ChatId = chat, Content = id, CreatedAt = DateTime.UtcNow };
    lock (notes) notes.Add(note);
    lock (messages) messages.Add(item);
    await inbox.Clients.Group("worker").ReceiveNotification(note);
    await room.Clients.Group("worker").ReceiveMessage(item);
});
var uploads = new Dictionary<Guid, byte[]>();
app.MapPost("/api/media/generate-urls", async (Batch batch) =>
{
    var result = new List<object>();
    foreach (var file in batch.Files)
    {
        var signed = await signer.GetPresignedPutUrlAsync(file);
        lock (uploads) uploads[Guid.Parse(signed.Key)] = [];
        // The SDK presigns https URLs; this host serves the same URL over loopback HTTP. The scheme
        // is not part of the SigV4 canonical request, so the signature is unchanged.
        var url = new UriBuilder(signed.Url) { Scheme = "http", Port = 3478 }.Uri.AbsoluteUri;
        result.Add(new { key = signed.Key, url });
    }
    return result;
});
// S3 semantics for a presigned PUT: every signed header must carry the signed value.
app.MapPut("/eb413-media/{key:guid}", async (Guid key, HttpRequest request) =>
{
    if (request.Headers.ContainsKey("Authorization") || request.ContentLength is null or > 1000000) return Results.BadRequest();
    if (!SigV4.Verify(request, aws.AwsSecret, aws.Region)) return Results.StatusCode(403);
    using var data = new MemoryStream();
    await request.Body.CopyToAsync(data);
    lock (uploads)
    {
        if (!uploads.ContainsKey(key))
        {
            return Results.NotFound();
        }
        uploads[key] = data.ToArray();
    }
    return Results.Ok();
});
app.MapGet("/eb413-media/{key:guid}", (Guid key) => { lock (uploads) return uploads.TryGetValue(key, out var data) && data.Length > 0 ? Results.Bytes(data) : Results.NotFound(); });
app.MapDelete("/eb413-media/{key:guid}", (Guid key) => { lock (uploads) return uploads.Remove(key); });
app.Run();

sealed record Batch(List<FileMetadata> Files);

sealed class Settings(AwsSettings value) : IOptionsSnapshot<AwsSettings>
{
    public AwsSettings Value => value;
    public AwsSettings Get(string? name) => value;
}

/// <summary>AWS Signature Version 4 check for query-presigned S3 requests (UNSIGNED-PAYLOAD).</summary>
static class SigV4
{
    public static bool Verify(HttpRequest request, string secret, string region)
    {
        var raw = request.QueryString.Value?.TrimStart('?') ?? "";
        var pairs = raw.Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(p => p.Split('=', 2))
            .Select(p => (Name: p[0], Value: p.Length > 1 ? p[1] : ""))
            .ToList();
        string Param(string name) => Uri.UnescapeDataString(pairs.FirstOrDefault(p => p.Name == name).Value ?? "");
        var signature = Param("X-Amz-Signature");
        var date = Param("X-Amz-Date");
        var scope = Param("X-Amz-Credential").Split('/', 2).ElementAtOrDefault(1) ?? "";
        var names = Param("X-Amz-SignedHeaders").Split(';', StringSplitOptions.RemoveEmptyEntries);
        if (signature.Length == 0 || date.Length != 16 || names.Length == 0 || !scope.EndsWith($"/{region}/s3/aws4_request")) return false;
        var started = DateTime.ParseExact(date, "yyyyMMdd'T'HHmmss'Z'", null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal);
        if (DateTime.UtcNow > started.AddSeconds(int.Parse(Param("X-Amz-Expires")))) return false;
        var query = string.Join('&', pairs.Where(p => p.Name != "X-Amz-Signature").OrderBy(p => p.Name, StringComparer.Ordinal).Select(p => p.Name + "=" + p.Value));
        var headers = new StringBuilder();
        foreach (var name in names)
        {
            var value = name == "host" ? request.Host.Value : request.Headers[name].ToString();
            headers.Append(name).Append(':').Append(string.Join(' ', (value ?? "").Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries))).Append('\n');
        }
        var canonical = $"PUT\n{request.Path.Value}\n{query}\n{headers}\n{string.Join(';', names)}\nUNSIGNED-PAYLOAD";
        var toSign = $"AWS4-HMAC-SHA256\n{date}\n{scope}\n{Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(canonical)))}";
        var key = Encoding.UTF8.GetBytes("AWS4" + secret);
        foreach (var part in new[] { date[..8], region, "s3", "aws4_request" }) key = HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(part));
        var expected = Convert.ToHexStringLower(HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(toSign)));
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(expected), Encoding.ASCII.GetBytes(signature));
    }
}

sealed class DelayedJoin : INotificationProfileGroupResolver
{
    public async Task<string?> GetProfileIdAsync(ClaimsPrincipal principal, CancellationToken token)
    {
        await Task.Delay(900, token);
        return principal.Identity?.Name;
    }
}
