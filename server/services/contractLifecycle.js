// What follows for the worker's application and the job when a contract's status changes.
const { DeployedContract, JobPosting, JobApplication } = require('../models');
const { Op } = require('sequelize');
const { FINISHED } = require('../utils/contractRules');

// A finished contract ends the worker's application, so they can apply for the job again.
const closeApplication = ({ job_posting_id, employee_id }, transaction) => JobApplication.update(
  { application_status: 'completed' },
  {
    where: {
      job_posting_id,
      employee_id,
      application_status: { [Op.notIn]: ['completed', 'declined', 'rejected', 'withdrawn'] },
    },
    transaction
  }
);

/**
 * Update job status based on the current state of its deployed contracts.
 * Called after a contract status changes.
 *
 * Job status flow:
 * - 'active' -> 'in_progress' when active contracts fill all positions_available
 * - 'in_progress' -> 'active' when a contract completes/terminates and a slot opens up
 * - 'active'/'in_progress' -> 'closed' only when employer explicitly closes
 *   (jobs no longer auto-complete so workers can re-apply for freed slots)
 */
const updateJobStatusIfAllContractsComplete = async (jobPostingId) => {
  if (!jobPostingId) return;

  try {
    // Get all deployed contracts for this job
    const allContracts = await DeployedContract.findAll({
      where: { job_posting_id: jobPostingId },
      attributes: ['id', 'status']
    });

    // If no contracts, nothing to do
    if (allContracts.length === 0) return;

    // Get the job to check positions_available and current status
    const job = await JobPosting.findByPk(jobPostingId, {
      attributes: ['id', 'status', 'positions_available']
    });
    if (!job) return;

    // Don't reopen explicitly closed or deleted jobs
    if (['closed', 'deleted'].includes(job.status)) return;

    const positionsAvailable = job.positions_available || 1;

    // Only count active (non-terminal) contracts — completed/refunded/terminated slots are freed
    const activeContracts = allContracts.filter(c => !FINISHED.includes(c.status));

    if (activeContracts.length >= positionsAvailable) {
      // All slots occupied by active contracts — mark in_progress
      await JobPosting.update(
        { status: 'in_progress' },
        { where: { id: jobPostingId } }
      );
      console.log(`Job ${jobPostingId} set to 'in_progress' (${activeContracts.length}/${positionsAvailable} slots active)`);
    } else {
      // At least one slot is free — reopen so workers can apply (or re-apply)
      await JobPosting.update(
        { status: 'active' },
        { where: { id: jobPostingId } }
      );
      console.log(`Job ${jobPostingId} reopened to 'active' (${activeContracts.length}/${positionsAvailable} slots active)`);
    }
  } catch (error) {
    // Log but don't throw - this is a secondary operation
    console.error('Error updating job status:', error.message);
  }
};

module.exports = { closeApplication, updateJobStatusIfAllContractsComplete };
