using System.Linq.Expressions;
using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Admin.Services;

/// <summary>Ordinary Admin screens see the same effective visibility as other public readers.</summary>
internal static class AdminPublicComments
{
    internal static async Task<List<CommentResponse>> ReadAsync(ExpertBridgeDbContext db,
        Expression<Func<Comment, bool>>? thread = null)
    {
        var query = db.PublicComments().Where(c => c.ParentCommentId == null || c.ParentComment!.ParentCommentId == null);
        if (thread is not null) query = query.Where(thread);
        var rows = await query.OrderBy(c => c.CreatedAt).ThenBy(c => c.Id).SelectFlatCommentResponse(null).ToListAsync();
        var replies = rows.Where(c => c.ParentCommentId is not null).ToLookup(c => c.ParentCommentId);
        return rows.Where(c => c.ParentCommentId is null)
            .Select(c => c with { Replies = replies[c.Id].ToList() }).ToList();
    }
}
