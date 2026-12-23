using ExpertBridge.Api.Services;
using ExpertBridge.Contract.Requests.UpdateProfileRequest;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     <c>PUT /api/profiles</c> semantics (#472, #473): an omitted (or null) field is unchanged, an empty string clears
///     an optional field, and <c>skills</c> is replaced only when sent.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class ProfileUpdateSemanticsTests(PostgresFixture database)
{
    [Fact]
    public async Task OmittedFields_AndOmittedSkills_AreUnchanged()
    {
        var id = await SeedAsync();

        var saved = await UpdateAsync(id, new UpdateProfileRequest { FirstName = "Renamed" });

        saved.FirstName.ShouldBe("Renamed");
        saved.JobTitle.ShouldBe("Carpenter");
        saved.Bio.ShouldBe("Oak and walnut.");
        saved.PhoneNumber.ShouldBe(Phone(id));
        saved.Skills.ShouldBe(["joinery", "finishing"], ignoreOrder: true);
    }

    [Fact]
    public async Task EmptyStrings_ClearJobTitleBioAndPhoneNumber()
    {
        var id = await SeedAsync();

        var saved = await UpdateAsync(id, new UpdateProfileRequest { JobTitle = "", Bio = "  ", PhoneNumber = "" });

        saved.JobTitle.ShouldBeNull();
        saved.Bio.ShouldBeNull();
        saved.PhoneNumber.ShouldBeNull();
        saved.Skills.ShouldBe(["joinery", "finishing"], ignoreOrder: true);
    }

    [Fact]
    public async Task EmptySkillList_RemovesAllSkills_AndAListReplacesThem()
    {
        var id = await SeedAsync();

        (await UpdateAsync(id, new UpdateProfileRequest { Skills = ["Turning"] })).Skills.ShouldBe(["turning"]);
        (await UpdateAsync(id, new UpdateProfileRequest { Skills = [] })).Skills.ShouldBeEmpty();
    }

    [Fact]
    public async Task ClearingTheUsername_IsRefusedWithAnExplanation()
    {
        var id = await SeedAsync();

        var error = await Should.ThrowAsync<ValidationException>(() =>
            UpdateAsync(id, new UpdateProfileRequest { Username = "" }));

        error.Errors.ShouldContain(e => e.PropertyName == nameof(UpdateProfileRequest.Username) &&
            e.ErrorMessage.Contains("can't be removed", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A256CharacterSkillSaves()
    {
        var id = await SeedAsync();
        var name = new string('s', 256);

        (await UpdateAsync(id, new UpdateProfileRequest { Skills = [name] })).Skills.ShouldBe([name]);
    }

    private async Task<ExpertBridge.Contract.Responses.ProfileResponse> UpdateAsync(string profileId,
        UpdateProfileRequest request)
    {
        await using var db = database.CreateContext();
        var user = await db.Users.AsTracking().Include(u => u.Profile).SingleAsync(u => u.Profile.Id == profileId);
        var service = new ProfileService(db, NullLogger<ProfileService>.Instance, new UpdateProfileRequestValidator(),
            null!, null!, null!);
        await service.UpdateProfileAsync(user, request);

        await using var read = database.CreateContext();
        var readService = new ProfileService(read, NullLogger<ProfileService>.Instance, null!, null!, null!, null!);
        return await readService.GetProfileResponseByIdAsync(profileId);
    }

    private static string Phone(string id) => "+2010" + (Math.Abs(id.GetHashCode(StringComparison.Ordinal)) % 100000000)
        .ToString("D8", System.Globalization.CultureInfo.InvariantCulture);

    private async Task<string> SeedAsync()
    {
        var id = Guid.NewGuid().ToString("N");
        await using var db = database.CreateContext();
        var user = new User { Id = id + "-user", ProviderId = id, Email = id + "@profile.test", Username = id,
            FirstName = "First", LastName = "Last" };
        var profile = new Profile { Id = id, User = user, Email = user.Email, Username = id, FirstName = "First",
            LastName = "Last", JobTitle = "Carpenter", Bio = "Oak and walnut.", PhoneNumber = Phone(id) };
        db.Add(profile);
        await db.SaveChangesAsync();
        await UpdateAsync(id, new UpdateProfileRequest { Skills = ["Joinery", "Finishing"] });
        return id;
    }
}
