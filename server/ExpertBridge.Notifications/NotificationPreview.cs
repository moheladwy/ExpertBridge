// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Buffers;
using System.Globalization;
using System.Text;
using ExpertBridge.Core.Entities.Notifications;

namespace ExpertBridge.Notifications;

/// <summary>Bounds notification previews without cutting a text element.</summary>
public static class NotificationPreview
{
    /// <summary>Formats a preview within the notification message budget.</summary>
    public static string Format(string text) => Format(text, "");

    // The offer template's fixed, short currency suffix must survive truncation.
    internal static string Format(string text, string suffix)
    {
        ArgumentNullException.ThrowIfNull(text);
        text = Normalize(text);
        var budget = Notification.MaxMessageLength - suffix.Length;
        if (text.Length <= budget)
        {
            return text + suffix;
        }

        var end = 0;
        while (end < budget - 1)
        {
            var next = StringInfo.GetNextTextElementLength(text.AsSpan(end));
            if (end + next >= budget)
            {
                break;
            }

            end += next;
        }

        return string.Concat(text.AsSpan(0, end), "…", suffix);
    }

    /// <summary>Drops an optional icon that exceeds the inbox column's Unicode character limit.</summary>
    public static string? FitOptionalIcon(string? icon)
    {
        if (icon is null || icon.Length <= Notification.MaxIconUrlLength)
        {
            return icon;
        }

        var characters = 0;
        foreach (var _ in icon.EnumerateRunes())
        {
            if (++characters > Notification.MaxIconUrlLength)
            {
                return null;
            }
        }

        return icon;
    }

    private static string Normalize(string text)
    {
        char[]? repaired = null;
        var index = 0;
        while (index < text.Length)
        {
            if (Rune.DecodeFromUtf16(text.AsSpan(index), out var rune, out var units) == OperationStatus.Done &&
                rune.Value != 0)
            {
                index += units;
                continue;
            }

            repaired ??= text.ToCharArray();
            repaired[index] = '\uFFFD';
            index++;
        }

        return repaired is null ? text : new string(repaired);
    }
}
