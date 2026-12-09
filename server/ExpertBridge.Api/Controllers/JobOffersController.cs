using ExpertBridge.Api.Services;
using ExpertBridge.Contract.Requests.CreateJobOffer;
using ExpertBridge.Contract.Requests.UpdateJobStatus;
using ExpertBridge.Contract.Responses;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace ExpertBridge.Api.Controllers;

/// <summary>Handles direct job offer endpoints while retaining the established /api/jobs/offers routes.</summary>
[ApiController]
[Route("api/jobs")]
[Authorize]
public sealed class JobOffersController : ControllerBase
{
    private readonly JobService _jobService;
    private readonly UserService _userService;

    public JobOffersController(UserService userService, JobService jobService)
    {
        _userService = userService;
        _jobService = jobService;
    }

    [HttpPost("offers")]
    public async Task<ActionResult<JobOfferResponse>> InitiateJobOffer([FromBody] CreateJobOfferRequest request)
    {
        var userProfile = await _userService.GetCurrentUserProfileOrThrowAsync();
        return await _jobService.CreateJobOfferAsync(userProfile, request);
    }

    [HttpGet("offers")]
    public async Task<List<JobOfferResponse>> GetMyOffers()
    {
        var userProfile = await _userService.GetCurrentUserProfileOrThrowAsync();
        return await _jobService.GetMyOffersAsync(userProfile);
    }

    [HttpGet("offers/received")]
    public async Task<List<JobOfferResponse>> GetReceivedOffers()
    {
        var userProfile = await _userService.GetCurrentUserProfileOrThrowAsync();
        return await _jobService.GetReceivedOffersAsync(userProfile);
    }

    [HttpPatch("offers/{offerId}/status")]
    public async Task<JobOfferResponse> UpdateJobStatus(
        string offerId, [FromBody] UpdateJobStatusRequest request)
    {
        var user = await _userService.GetCurrentUserProfileOrThrowAsync();
        return await _jobService.UpdateJobOfferStatusAsync(offerId, user, request);
    }

    [HttpDelete("offers/{offerId}")]
    public async Task<IActionResult> WithdrawOffer([FromRoute] string offerId, CancellationToken ct)
    {
        var user = await _userService.GetCurrentUserProfileOrThrowAsync();
        await _jobService.WithdrawOfferAsync(user, offerId, ct);
        return NoContent();
    }

    [HttpPatch("offers/{offerId}/accept")]
    public async Task<JobResponse> AcceptOffer([FromRoute] string offerId, CancellationToken ct)
    {
        var user = await _userService.GetCurrentUserProfileOrThrowAsync();
        return await _jobService.AcceptOfferAsync(user, offerId, ct);
    }
}
