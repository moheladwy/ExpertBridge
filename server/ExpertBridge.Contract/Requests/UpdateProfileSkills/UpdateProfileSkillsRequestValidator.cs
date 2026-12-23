// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities;
using FluentValidation;

using ExpertBridge.Core.Entities.Skills;

namespace ExpertBridge.Contract.Requests.UpdateProfileSkills;

/// <summary>
///     Validates UpdateProfileSkillsRequest to ensure skill IDs are valid.
/// </summary>
/// <remarks>
///     Validates that Skills collection is provided and each skill ID meets constraints.
/// </remarks>
public class UpdateProfileSkillsRequestValidator : AbstractValidator<UpdateProfileSkillsRequest>
{
    /// <summary>
    ///     Initializes a new instance of the UpdateProfileSkillsRequestValidator with validation rules.
    /// </summary>
    public UpdateProfileSkillsRequestValidator()
    {
        RuleFor(x => x.Skills)
            .NotNull().WithMessage("Skills cannot be null");

        RuleForEach(x => x.Skills)
            .NotNull().WithMessage("Skill name cannot be null")
            .NotEmpty().WithMessage("Skill name cannot be empty")
            .MaximumLength(SkillEntityConstraints.MaxNameLength)
            .WithMessage($"Each skill name cannot be longer than {SkillEntityConstraints.MaxNameLength} characters");
    }
}
