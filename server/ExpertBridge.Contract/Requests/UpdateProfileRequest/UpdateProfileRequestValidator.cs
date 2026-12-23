// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Text.RegularExpressions;
using ExpertBridge.Core.Entities.Skills;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using FluentValidation;

namespace ExpertBridge.Contract.Requests.UpdateProfileRequest;

/// <summary>
///     Validates UpdateProfileRequest to ensure profile update data meets requirements.
/// </summary>
/// <remarks>
///     Validates optional fields including JobTitle, Bio, FirstName, LastName, Username, PhoneNumber, and Skills.
///     All validations use .When() to only validate when fields are provided (conditional validation).
///     Username includes regex validation for allowed characters. PhoneNumber uses international format validation.
///     Skills collection ensures each skill ID meets length constraints.
///     Includes XSS prevention for JobTitle and Bio fields.
/// </remarks>
public partial class UpdateProfileRequestValidator : AbstractValidator<UpdateProfileRequest>
{
    /// <summary>
    ///     Initializes a new instance of the ValidateUpdateProfileRequest with conditional validation rules.
    /// </summary>
    public UpdateProfileRequestValidator()
    {
        // An empty or whitespace job title, bio or phone number clears the field (#472), so only real values are checked.
        When(x => !string.IsNullOrWhiteSpace(x.JobTitle), () =>
        {
            RuleFor(x => x.JobTitle)
                .MaximumLength(ProfileEntityConstraints.JobTitleMaxLength)
                .WithMessage(
                    $"Job title cannot be longer than {ProfileEntityConstraints.JobTitleMaxLength} characters")
                .Must(title => !ScriptTagRegex().IsMatch(title))
                .WithMessage("Job title cannot contain script tags")
                .Must(title => !DangerousPatternsRegex().IsMatch(title))
                .WithMessage("Job title contains potentially dangerous content");
        });

        When(x => !string.IsNullOrWhiteSpace(x.Bio), () =>
        {
            RuleFor(x => x.Bio)
                .MaximumLength(ProfileEntityConstraints.BioMaxLength)
                .WithMessage($"Bio cannot be longer than {ProfileEntityConstraints.BioMaxLength} characters")
                .Must(bio => !ScriptTagRegex().IsMatch(bio))
                .WithMessage("Bio cannot contain script tags")
                .Must(bio => !DangerousPatternsRegex().IsMatch(bio))
                .WithMessage("Bio contains potentially dangerous content");
        });

        When(x => x.FirstName != null, () =>
        {
            RuleFor(x => x.FirstName)
                .NotEmpty().WithMessage("First name cannot be empty when provided")
                .MaximumLength(UserEntityConstraints.MaxNameLength)
                .WithMessage($"First name cannot be longer than {UserEntityConstraints.MaxNameLength} characters")
                .Must(name => ValidNameRegex().IsMatch(name))
                .WithMessage("First name can only contain letters, spaces, hyphens, and apostrophes");
        });

        When(x => x.LastName != null, () =>
        {
            RuleFor(x => x.LastName)
                .NotEmpty().WithMessage("Last name cannot be empty when provided")
                .MaximumLength(UserEntityConstraints.MaxNameLength)
                .WithMessage($"Last name cannot be longer than {UserEntityConstraints.MaxNameLength} characters")
                .Must(name => ValidNameRegex().IsMatch(name))
                .WithMessage("Last name can only contain letters, spaces, hyphens, and apostrophes");
        });

        When(x => x.Username != null, () =>
        {
            RuleFor(x => x.Username)
                .NotEmpty().WithMessage("Your username can't be removed. Send a new username or leave the field out.")
                .MaximumLength(UserEntityConstraints.MaxUsernameLength)
                .WithMessage($"Username cannot be longer than {UserEntityConstraints.MaxUsernameLength} characters")
                .Matches(@"^[a-zA-Z0-9_.-]+$")
                .WithMessage("Username can only contain letters, numbers, periods, hyphens, and underscores");
        });

        When(x => !string.IsNullOrWhiteSpace(x.PhoneNumber), () =>
        {
            RuleFor(x => x.PhoneNumber)
                .MaximumLength(UserEntityConstraints.MaxPhoneNumberLength)
                .WithMessage(
                    $"Phone number cannot be longer than {UserEntityConstraints.MaxPhoneNumberLength} characters")
                .Matches(@"^\+?[0-9]\d{9,17}$")
                .WithMessage("Phone number must be in a valid international format");
        });

        When(x => x.Skills != null && x.Skills.Count > 0, () =>
        {
            RuleFor(x => x.Skills)
                .NotNull().WithMessage("Skills cannot be null");

            RuleForEach(x => x.Skills)
                .NotNull().WithMessage("Skill name cannot be null")
                .NotEmpty().WithMessage("Skill name cannot be empty")
                .MaximumLength(SkillEntityConstraints.MaxNameLength)
                .WithMessage($"Each skill name cannot be longer than {SkillEntityConstraints.MaxNameLength} characters");
        });
    }

    /// <summary>
    ///     Compiled regex for detecting script tags in user input.
    /// </summary>
    [GeneratedRegex(@"<script[\s\S]*?>[\s\S]*?</script>", RegexOptions.IgnoreCase, 1000)]
    private static partial Regex ScriptTagRegex();

    /// <summary>
    ///     Compiled regex for detecting dangerous patterns (javascript:, data:, on* event handlers).
    /// </summary>
    [GeneratedRegex(@"(javascript:|data:text/html|on\w+\s*=)", RegexOptions.IgnoreCase, 1000)]
    private static partial Regex DangerousPatternsRegex();

    /// <summary>
    ///     Compiled regex for validating names (letters, spaces, hyphens, apostrophes only).
    /// </summary>
    [GeneratedRegex(@"^[a-zA-Z\s'\-]+$", RegexOptions.None, 1000)]
    private static partial Regex ValidNameRegex();
}
