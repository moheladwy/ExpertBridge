using ExpertBridge.Api.Services;
using ExpertBridge.Contract.Requests.UpdateJobStatus;
using ExpertBridge.Contract.Responses;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace ExpertBridge.Api.Controllers;

/// <summary>
///     The JobsController class manages job-related operations including retrieving job details,
///     managing job offers, and updating job statuses for the current user.
/// </summary>
/// <remarks>
///     This controller handles multiple endpoints for job-related functionality, such as
///     getting details of a job, listing jobs for the authenticated user, initiating and managing job offers.
///     Most of the endpoints require authorization as they operate on user-specific data.
/// </remarks>
/// <example>
///     The controller provides various endpoints such as:
///     - Retrieving a specific job by its ID.
///     - Listing jobs associated with the logged-in user.
///     - Creating and managing job offers.
/// </example>
/// <seealso cref="ControllerBase" />
[ApiController]
[Route("api/[controller]")]
[Authorize]
public sealed class JobsController : ControllerBase
{
    /// <summary>
    ///     Provides access to job-related operations and functionalities within the application domain.
    ///     Serves as a service to handle processing and management of job entities.
    /// </summary>
    private readonly JobService _jobService;

    /// <summary>
    ///     Manages user-related operations and functionalities within the application.
    ///     Handles the processing and interaction with user entities.
    /// </summary>
    private readonly UserService _userService;

    /// <summary>
    ///     Handles HTTP requests related to job operations.
    ///     Provides endpoints for managing job-related functionalities,
    ///     such as creating, retrieving, updating, and deleting jobs.
    /// </summary>
    public JobsController(
        UserService userService,
        JobService jobService)
    {
        _userService = userService;
        _jobService = jobService;
    }

    /// <summary>
    ///     Retrieves a job by its unique identifier.
    ///     Fetches the details of a specific job based on the provided job ID.
    /// </summary>
    /// <param name="jobId">The unique identifier of the job to retrieve.</param>
    /// <returns>
    ///     An <see cref="ActionResult{T}" /> containing the job details wrapped in a <see cref="JobResponse" /> object
    ///     upon successful retrieval.
    /// </returns>
    [HttpGet("{jobId}")]
    public async Task<ActionResult<JobResponse>> GetJobById(string jobId)
    {
        var userProfile = await _userService.GetCurrentUserProfileOrThrowAsync();

        var job = await _jobService.GetJobByIdAsync(userProfile, jobId);

        return Ok(job);
    }

    /// <summary>
    ///     Retrieves a list of jobs associated with the currently authenticated user.
    ///     Returns a collection of job responses specific to the user's profile.
    /// </summary>
    /// <returns>
    ///     A collection of job responses associated with the current user wrapped in an HTTP action result.
    /// </returns>
    [HttpGet]
    public async Task<ActionResult<IEnumerable<JobResponse>>> GetJobsForCurrentUser()
    {
        var userProfile = await _userService.GetCurrentUserProfileOrThrowAsync();

        var jobs = await _jobService.GetMyJobsAsync(userProfile);

        return Ok(jobs);
    }

    [HttpPatch("{jobId}/status")]
    public async Task<JobResponse> UpdateJobLifecycleStatus(
        [FromRoute] string jobId, [FromBody] UpdateJobStatusRequest request, CancellationToken ct)
    {
        var user = await _userService.GetCurrentUserProfileOrThrowAsync();
        return await _jobService.UpdateJobLifecycleStatusAsync(user, jobId, request, ct);
    }

    /// <summary>
    ///     Accepts an application for a job.
    ///     Processes the specified application and updates its status to accepted.
    /// </summary>
    /// <param name="applicationId">
    ///     The ID of the application to be accepted.
    /// </param>
    /// <returns>
    ///     A <see cref="JobResponse" /> object containing details of the job associated with the accepted application.
    /// </returns>
    [HttpPatch("applications/{applicationId}/accept")]
    public async Task<ActionResult<JobResponse>> AcceptApplication([FromRoute] string applicationId, CancellationToken ct)
    {
        var user = await _userService.GetCurrentUserProfileOrThrowAsync();
        try
        {
            return await _jobService.AcceptApplicationAsync(user, applicationId, ct);
        }
        catch (JobApplicationConflictException conflict)
        {
            return ApplicationConflict(conflict);
        }
    }

    [HttpPatch("applications/{applicationId}/reject")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> RejectApplication([FromRoute] string applicationId, CancellationToken ct)
    {
        var user = await _userService.GetCurrentUserProfileOrThrowAsync();
        try
        {
            await _jobService.RejectApplicationAsync(user, applicationId, ct);
            return NoContent();
        }
        catch (JobApplicationConflictException conflict)
        {
            return ApplicationConflict(conflict);
        }
    }

    private ObjectResult ApplicationConflict(JobApplicationConflictException conflict) =>
        Problem(detail: conflict.Message, statusCode: StatusCodes.Status409Conflict,
            extensions: new Dictionary<string, object?> { ["code"] = conflict.Code });
}
