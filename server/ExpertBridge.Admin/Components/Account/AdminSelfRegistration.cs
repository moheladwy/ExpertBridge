namespace ExpertBridge.Admin.Components.Account;

/// <summary>
///     Admin accounts are operator-provisioned. Self-service registration stays off unless an operator explicitly sets
///     <c>AdminIdentity:AllowSelfRegistration=true</c>; even then a new account is unconfirmed and has no dashboard grant.
/// </summary>
internal static class AdminSelfRegistration
{
    internal const string SettingKey = "AdminIdentity:AllowSelfRegistration";

    internal static bool IsAllowed(IConfiguration configuration) => configuration.GetValue(SettingKey, false);
}
