namespace ExpertBridge.Contract.Messages;

/// <summary>Shared lifetime for a revision-scoped moderation delivery. Retries do not extend it.</summary>
public static class AuditedModerationWork
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(30);
}
