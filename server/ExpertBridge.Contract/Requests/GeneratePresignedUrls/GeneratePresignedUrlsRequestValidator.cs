// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Text.RegularExpressions;
using ExpertBridge.Contract.Requests.MediaObject;
using FluentValidation;

namespace ExpertBridge.Contract.Requests.GeneratePresignedUrls;

/// <summary>
///     Validates GeneratePresignedUrlsRequest to ensure file metadata is valid.
/// </summary>
/// <remarks>
///     Validates that Files collection is provided and contains valid file metadata.
///     Content types and the size limit come from <see cref="MediaUploadPolicy" />, shared with the attach
///     validator and the presigner. Also prevents path traversal.
/// </remarks>
public partial class GeneratePresignedUrlsRequestValidator : AbstractValidator<GeneratePresignedUrlsRequest>
{
    /// <summary>
    ///     Initializes a new instance of the GeneratePresignedUrlsRequestValidator with validation rules.
    /// </summary>
    public GeneratePresignedUrlsRequestValidator()
    {
        RuleFor(x => x.Files)
            .NotNull().WithMessage("Files cannot be null")
            .NotEmpty().WithMessage("At least one file must be provided")
            .Must(files => files.Count <= 10)
            .WithMessage("Cannot upload more than 10 files at once");

        RuleForEach(x => x.Files)
            .ChildRules(file =>
            {
                file.RuleFor(f => f.ContentType)
                    .NotNull().WithMessage("ContentType cannot be null")
                    .NotEmpty().WithMessage("ContentType cannot be empty")
                    // Only what can be attached later, so an upload is never orphaned (#477).
                    .Must(MediaUploadPolicy.IsAttachable)
                    .WithMessage(MediaUploadPolicy.UnsupportedTypeMessage);

                file.RuleFor(f => f.Type)
                    .NotNull().WithMessage("Type cannot be null")
                    .NotEmpty().WithMessage("Type cannot be empty");

                file.RuleFor(f => f.Name)
                    .NotNull().WithMessage("Name cannot be null")
                    .NotEmpty().WithMessage("Name cannot be empty")
                    .Must(name => !PathTraversalRegex().IsMatch(name))
                    .WithMessage("File name contains invalid path traversal characters");

                file.RuleFor(f => f.Size)
                    .GreaterThan(0).WithMessage("Size must be greater than 0")
                    .LessThanOrEqualTo(MediaUploadPolicy.MaxFileSizeBytes)
                    .WithMessage($"File size cannot exceed {MediaUploadPolicy.MaxFileSizeBytes / (1024 * 1024)} MB");

                file.RuleFor(f => f.Extension)
                    .NotNull().WithMessage("Extension cannot be null")
                    .NotEmpty().WithMessage("Extension cannot be empty")
                    .Must(ext => !PathTraversalRegex().IsMatch(ext))
                    .WithMessage("Extension contains invalid characters");
            });
    }

    /// <summary>
    ///     Compiled regex for detecting path traversal patterns (../, ..\, etc.).
    /// </summary>
    [GeneratedRegex(@"(\.\.[/\\]|[<>:""|?*])", RegexOptions.None, 1000)]
    private static partial Regex PathTraversalRegex();
}
