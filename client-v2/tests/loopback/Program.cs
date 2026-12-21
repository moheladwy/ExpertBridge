// Loopback-only test host, no Firebase, database, broker or external storage.
using System.Security.Claims;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Messaging;
using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.SignalR;

const string origin = "http://127.0.0.1:3478";
const string chat = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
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
app.MapPost("/api/media/generate-urls", () => {
    var key = Guid.NewGuid();
    lock (uploads) uploads[key] = [];
    return new[] { new { key, url = $"{origin}/objects/{key}?local=put" } };
});
app.MapPut("/objects/{key:guid}", async (Guid key, HttpRequest request) => {
    if (request.Headers.ContainsKey("Authorization") || request.Query["local"] != "put" || request.ContentLength is null or > 1000000) return Results.BadRequest();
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
    return Results.NoContent();
});
app.MapGet("/objects/{key:guid}", (Guid key) => { lock (uploads) return uploads.TryGetValue(key,out var data) ? Results.Bytes(data) : Results.NotFound(); });
app.MapDelete("/objects/{key:guid}", (Guid key) => { lock (uploads) return uploads.Remove(key); });
app.Run();

sealed class DelayedJoin : INotificationProfileGroupResolver
{
    public async Task<string?> GetProfileIdAsync(ClaimsPrincipal principal, CancellationToken token)
    {
        await Task.Delay(900, token);
        return principal.Identity?.Name;
    }
}
