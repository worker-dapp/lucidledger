const { JobApplication, SavedJob, JobPosting, Employee, Employer, SignedOffer } = require('../models');
const { Op } = require('sequelize');
const { sequelize } = require('../config/database');
const { logAction } = require('./auditLogController');
const { scopeToCaller } = require('../middleware/authorize');
const { resolveEmployee, resolveEmployer } = require('../services/identityService');
const { toPublicPosting } = require('../utils/publicPosting');
const { allowedFrom, reapplyProblem, withdrawalReasonProblem } = require('../utils/applicationRules');
const { visibleToRecruiter } = require('../utils/recruiterJobs');
const { walletProblem } = require('../utils/verifiedContact');
const {
  offerTerms, signedTerms, changedTerms, appliedTermsProblem, offerMessage, offerVersion, offerSigner, signatureProblem, changesProblem
} = require('../utils/offerMessage');

// Matches rows whose status is in `statuses`. SQL's IN never matches null, which older
// rows use for "not reviewed yet".
const statusIn = (statuses) => ({
  [Op.or]: [
    { application_status: statuses.filter((s) => s !== null) },
    ...(statuses.includes(null) ? [{ application_status: null }] : [])
  ]
});

class StatusChangedError extends Error {}
class OfferRefusedError extends Error {
  constructor(problem) { super(problem.message); this.problem = problem; }
}
// The posting as it was when the worker signed, for showing on the contract later.
const SNAPSHOT_FIELDS = [
  'title', 'salary', 'currency', 'pay_frequency', 'location', 'location_type', 'job_type',
  'responsibilities', 'description', 'employee_benefits', 'additional_compensation',
  'selected_oracles', 'application_deadline', 'company_name', 'company_description'
];
const STATUS_CHANGED = 'This application has changed since you opened it. Please refresh and try again.';

// Self-dealing: the same person acting as both sides of a contract.
//
// This compared wallet_address, which a user can rewrite through their own profile — so
// the check could be stepped around by changing one editable field. It now compares
// auth_subject, the verified JWT subject, which is written at record creation and is not
// user-editable. Flagged as a known gap in CLAUDE.md; closed here because resolving the
// caller from auth_subject made the durable form free.
// An application that still ties the worker to this posting. Anything outside this set —
// completed, declined, withdrawn, rejected — is finished business: applyToJob resets such a
// row for a fresh application (a rejection stands, see reapplyProblem), and saveJob
// must likewise not treat any of them as a live application.
//
// Hoisted from inside applyToJob, which already had it right. saveJob was the outlier: it
// blocked on the existence of *any* application row, so once a worker completed a contract
// the job could never be saved again, while the job list went on showing Save and Apply
// because its own query excluded those statuses
// (jobPostingController.js:327). The button was unusable by construction.
const ACTIVE_APPLICATION_STATUSES = ['pending', 'applied', 'accepted', 'signed', 'deployed'];

const isSelfDealing = (employee, employer) =>
  !!employee?.auth_subject && employee.auth_subject === employer?.auth_subject;

// Save a job
// POST /api/job-applications/save — save a job for the calling worker.
//
// employee_id used to come from the body, so any authenticated caller could save jobs into
// another worker's account (#149). It is now the verified caller, and the body cannot name
// anyone.
exports.saveJob = async (req, res) => {
  try {
    const { job_posting_id } = req.body;

    const employee = await resolveEmployee(req);
    if (!employee) {
      return res.status(403).json({ success: false, message: 'Employee profile not found' });
    }
    const employee_id = employee.id;

    if (!job_posting_id) {
      return res.status(400).json({
        success: false,
        message: 'Job Posting ID is required'
      });
    }

    const jobRecord = await JobPosting.findByPk(job_posting_id);

    if (!jobRecord) {
      return res.status(404).json({
        success: false,
        message: 'Job posting not found'
      });
    }

    const employerRecord = await Employer.findByPk(jobRecord.employer_id);

    // Always enforced, no demo-mode bypass, to align with smart contract behaviour.
    if (isSelfDealing(employee, employerRecord)) {
      return res.status(403).json({
        success: false,
        message: 'You cannot save your own jobs'
      });
    }

    // Check if user has already applied to this job
    const application = await JobApplication.findOne({
      where: {
        employee_id,
        job_posting_id
      }
    });

    if (application && ACTIVE_APPLICATION_STATUSES.includes(application.application_status)) {
      return res.status(400).json({
        success: false,
        message: 'Cannot save a job you have an active application for'
      });
    }

    // Check if saved job already exists
    let savedJob = await SavedJob.findOne({
      where: {
        employee_id,
        job_posting_id
      }
    });

    if (savedJob) {
      return res.status(200).json({
        success: true,
        message: 'Job already saved',
        data: savedJob
      });
    }

    savedJob = await SavedJob.create({
      employee_id,
      job_posting_id,
      saved_at: new Date()
    });
    res.status(200).json({
      success: true,
      message: 'Job saved successfully',
      data: savedJob
    });
  } catch (error) {
    console.error('❌ Error saving job:', error);
    console.error('Error details:', {
      name: error.name,
      message: error.message,
      sql: error.sql,
      parameters: error.parameters
    });
    res.status(500).json({
      success: false,
      message: 'Failed to save job',
      error: error.message
    });
  }
};

// Unsave a job
// POST /api/job-applications/unsave — unsave one of the caller's own saved jobs.
//
// employee_id came from the body, so any caller could delete another worker's saved jobs
// by naming them (#149).
exports.unsaveJob = async (req, res) => {
  try {
    const { job_posting_id } = req.body;

    const scope = await scopeToCaller(req, { column: 'employee_id', as: 'employee', allowAdmin: false });
    if (!scope) {
      return res.status(403).json({ success: false, message: 'Employee profile not found' });
    }

    if (!job_posting_id) {
      return res.status(400).json({
        success: false,
        message: 'Job Posting ID is required'
      });
    }

    const deleted = await SavedJob.destroy({
      where: {
        ...scope,
        job_posting_id
      }
    });

    if (deleted === 0) {
      return res.status(404).json({
        success: false,
        message: 'Saved job not found'
      });
    }

    res.status(200).json({
      success: true,
      message: 'Job unsaved successfully'
    });
  } catch (error) {
    console.error('Error unsaving job:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to unsave job',
      error: error.message
    });
  }
};

// Apply to a job
// POST /api/job-applications/apply — apply as the calling worker.
//
// employee_id came from the body: any authenticated caller could submit an application in
// another worker's name (#149).
exports.applyToJob = async (req, res) => {
  try {
    const { job_posting_id } = req.body;

    const employee = await resolveEmployee(req);
    if (!employee) {
      return res.status(403).json({
        success: false,
        message: 'Employee profile not found'
      });
    }
    const employee_id = employee.id;

    if (!job_posting_id) {
      return res.status(400).json({
        success: false,
        message: 'Job Posting ID is required'
      });
    }

    const jobRecord = await JobPosting.findByPk(job_posting_id);
    if (!jobRecord) {
      return res.status(404).json({
        success: false,
        message: 'Job posting not found'
      });
    }

    const employerRecord = await Employer.findByPk(jobRecord.employer_id);
    if (!employerRecord) {
      return res.status(404).json({
        success: false,
        message: 'Employer profile not found'
      });
    }

    // Always enforced, no demo-mode bypass: the smart contract prevents employer == worker,
    // so the API must too. Compares auth_subject rather than the editable wallet address.
    if (isSelfDealing(employee, employerRecord)) {
      return res.status(403).json({
        success: false,
        message: 'You cannot sign your own contract'
      });
    }

    // Check if job is closed
    if (jobRecord.status === 'closed') {
      console.log('❌ Job is closed');
      return res.status(400).json({
        success: false,
        message: 'Applications are closed for this job'
      });
    }

    // Check for any existing application for this worker + job
    let application = await JobApplication.findOne({
      where: { employee_id, job_posting_id }
    });

    if (application && ACTIVE_APPLICATION_STATUSES.includes(application.application_status)) {
      console.log('ℹ️ Already has an active application for this job');
      return res.status(400).json({
        success: false,
        message: 'You already have an active application for this job'
      });
    }

    const problem = reapplyProblem(application?.application_status)
      || appliedTermsProblem({ job: jobRecord, version: req.body.terms_version });
    if (problem) {
      const { status, ...body } = problem;
      return res.status(status).json({ success: false, ...body });
    }

    if (application) {
      // Existing completed/declined/withdrawn application — reset it for re-apply.
      // A new INSERT would violate the unique(employee_id, job_posting_id) constraint.
      console.log('💾 Resetting existing application for re-apply...');
      // The status is matched again: a contract may be recorded for it at the same moment.
      const [reset] = await JobApplication.update({
        application_status: 'pending',
        applied_at: new Date(),
        offer_sent_at: null,
        offer_accepted_at: null,
        offer_signature: null,
        offer_signed_at: null,
        blockchain_deployment_status: 'not_deployed',
        contract_snapshot: null,
        applied_terms: offerTerms(jobRecord),
        signed_offer_id: null, // the signed_offers row itself stays
        withdrawn_at: null,
        withdrawal_reason: null,
      }, { where: { id: application.id, ...statusIn([application.application_status]) } });
      if (reset !== 1) return res.status(409).json({ success: false, message: STATUS_CHANGED });
      await application.reload();
      console.log('✅ Application reset for re-apply:', application.id);
    } else {
      // No prior application — create fresh
      console.log('💾 Creating new job application...');
      application = await JobApplication.create({
        employee_id,
        job_posting_id,
        application_status: 'pending',
        applied_at: new Date(),
        applied_terms: offerTerms(jobRecord)
      });
      console.log('✅ Job application created successfully:', application.id);
    }

    // Remove from saved jobs if it was saved
    await SavedJob.destroy({
      where: {
        employee_id,
        job_posting_id
      }
    });

    res.status(201).json({
      success: true,
      message: 'Application submitted successfully',
      data: application
    });
  } catch (error) {
    console.error('❌ Error applying to job:', error);
    console.error('Error details:', {
      name: error.name,
      message: error.message,
      sql: error.sql,
      parameters: error.parameters
    });
    res.status(500).json({
      success: false,
      message: 'Failed to apply to job',
      error: error.message
    });
  }
};

// Get saved jobs for an employee
// GET /api/job-applications/saved — the caller's own saved jobs.
//
// The employee id used to come from the path, so any authenticated user could read any
// worker's saved jobs by changing it (#149). The path segment is gone rather than ignored:
// an ignored parameter reads like a working one.
exports.getSavedJobs = async (req, res) => {
  try {
    const scope = await scopeToCaller(req, { column: 'employee_id', as: 'employee', allowAdmin: false });
    if (!scope) {
      return res.status(403).json({ success: false, message: 'Employee profile not found' });
    }

    const savedJobs = await SavedJob.findAll({
      where: scope,
      include: [
        {
          model: JobPosting,
          as: 'job'
        }
      ],
      order: [['saved_at', 'DESC']]
    });

    // Any worker can save any active posting, so the posting here is only as private
    // as the public advert — return the public shape, not the row (#164).
    res.status(200).json({
      success: true,
      data: savedJobs.map((saved) => ({ ...saved.toJSON(), job: toPublicPosting(saved.job) }))
    });
  } catch (error) {
    console.error('Error fetching saved jobs:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching saved jobs',
      error: error.message
    });
  }
};

// Get applied jobs for an employee
// GET /api/job-applications/applied — the caller's own applications.
exports.getAppliedJobs = async (req, res) => {
  try {
    const scope = await scopeToCaller(req, { column: 'employee_id', as: 'employee', allowAdmin: false });
    if (!scope) {
      return res.status(403).json({ success: false, message: 'Employee profile not found' });
    }

    const applications = await JobApplication.findAll({
      where: scope,
      include: [
        {
          model: JobPosting,
          as: 'job'
        }
      ],
      order: [['applied_at', 'DESC']]
    });

    // Same as getSavedJobs: applying to a posting does not entitle a worker to the
    // employer's recruiter terms (#164).
    res.status(200).json({
      success: true,
      data: applications.map((app) => ({
        ...app.toJSON(),
        job: toPublicPosting(app.job),
        ...(app.application_status === 'accepted' && app.job
          ? { terms_changed: changedTerms(app.applied_terms, offerTerms(app.job)) }
          : {}),
        // Lets the page tell that the terms it is showing are still the ones to sign.
        ...(app.application_status === 'accepted' && app.job && req.user?.smartWallet
          ? { offer_version: offerVersion(offerMessage({ application: app, job: app.job, worker: req.user.smartWallet })) }
          : {})
      }))
    });
  } catch (error) {
    console.error('Error fetching applied jobs:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching applied jobs',
      error: error.message
    });
  }
};

// GET /api/job-applications/:applicationId/offer — the message the worker signs, and the
// terms it was built from.
exports.getOffer = async (req, res) => {
  try {
    const application = req.resource;
    const employee = await resolveEmployee(req);
    if (!employee || String(application.employee_id) !== String(employee.id)) {
      return res.status(403).json({ success: false, message: 'Only the worker can sign this offer' });
    }
    if (application.application_status !== 'accepted') {
      return res.status(409).json({ success: false, message: STATUS_CHANGED });
    }
    const problem = walletProblem(req);
    if (problem) return res.status(problem.status).json({ success: false, message: problem.message });

    const job = await JobPosting.findByPk(application.job_posting_id);
    const offer = offerMessage({ application, job, worker: req.user.smartWallet });
    res.status(200).json({
      success: true,
      data: {
        offer,
        offer_version: offerVersion(offer),
        terms_changed: changedTerms(application.applied_terms, offerTerms(job)),
        job: toPublicPosting(job)
      }
    });
  } catch (error) {
    console.error('Error preparing offer:', error);
    res.status(500).json({ success: false, message: 'Error preparing the offer' });
  }
};

// Record the worker's signature. The message is built again here from the terms as they are
// now, with the rows locked, so the record cannot differ from what the job says.
const signOffer = (req, applicationId, from) => sequelize.transaction(async (transaction) => {
  const application = await JobApplication.findOne({
    where: { id: applicationId, ...statusIn(from) },
    transaction,
    lock: transaction.LOCK.UPDATE
  });
  if (!application) throw new StatusChangedError();
  const job = await JobPosting.findByPk(application.job_posting_id, { transaction, lock: transaction.LOCK.SHARE });

  const { offer_signature: signature, offer_version: version, changes_confirmed: confirmed } = req.body;
  const offer = offerMessage({ application, job, worker: req.user.smartWallet });
  const changes = changedTerms(application.applied_terms, offerTerms(job));
  const problem = signatureProblem({ offer, version, signature, wallets: req.user.signingWallets })
    || changesProblem({ changes, confirmed });
  if (problem) throw new OfferRefusedError(problem);

  // The server's clock, never a date from the request.
  const signedAt = new Date();
  const record = await SignedOffer.create({
    job_application_id: application.id,
    job_posting_id: job.id,
    employee_id: application.employee_id,
    message: offer,
    signature,
    signer_address: offerSigner(offer, signature),
    confirmed_changes: changes.length > 0 ? changes : null,
    signed_at: signedAt
  }, { transaction });

  const snapshot = Object.fromEntries(SNAPSHOT_FIELDS.map((field) => [field, job[field]]));
  await application.update({
    application_status: 'signed',
    offer_accepted_at: signedAt,
    offer_signed_at: signedAt,
    signed_offer_id: record.id,
    contract_snapshot: { ...snapshot, snapshot_taken_at: signedAt.toISOString() }
  }, { transaction });
});

// The worker signs or declines their offer. Employers and recruiters accept or reject
// through the bulk routes below.
// PATCH /api/job-applications/:applicationId/status
//
// authorize('applicationParty') loaded the application and its posting and proved the
// caller is one of the two parties. Which change each may make is applicationRules.js.
exports.updateApplicationStatus = async (req, res) => {
  try {
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({
        success: false,
        message: 'Status is required'
      });
    }

    const application = req.resource;

    const employee = await resolveEmployee(req);
    const isWorker = !!employee && String(application.employee_id) === String(employee.id);
    const from = isWorker ? allowedFrom('worker', status) : null;
    if (!from) {
      return res.status(403).json({ success: false, message: 'You cannot make this change to the application' });
    }
    if (!from.includes(application.application_status)) {
      return res.status(409).json({ success: false, message: STATUS_CHANGED });
    }
    if (status === 'signed') {
      const problem = walletProblem(req);
      if (problem) return res.status(problem.status).json({ success: false, message: problem.message });
      await signOffer(req, application.id, from);
    } else {
      // The status is matched again in the update, so two requests at once cannot both win.
      const [updated] = await JobApplication.update({ application_status: status }, {
        where: { id: application.id, ...statusIn(from) }
      });
      if (updated !== 1) throw new StatusChangedError();
    }
    await application.reload();

    if (status === 'declined') {
      // The posting was already loaded by the route guard to establish ownership.
      const jobForLog = req.resourceParent;
      await logAction({
        actorType: 'employee',
        actorId: employee.id,
        actorName: null,
        actionType: 'offer_declined',
        actionDescription: `Worker declined offer for "${jobForLog?.title || 'job'}"`,
        entityType: 'job_application',
        entityId: application.id,
        entityIdentifier: jobForLog?.title || `Application #${application.id}`,
        newValue: { status },
        employerId: jobForLog?.employer_id || null,
      });
    }

    res.status(200).json({
      success: true,
      message: 'Application status updated successfully',
      data: application
    });
  } catch (error) {
    if (error instanceof StatusChangedError) {
      return res.status(409).json({ success: false, message: STATUS_CHANGED });
    }
    if (error instanceof OfferRefusedError) {
      const { status: code, ...body } = error.problem;
      return res.status(code).json({ success: false, ...body });
    }
    console.error('Error updating application status:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating application status',
      error: error.message
    });
  }
};

// POST /api/job-applications/:applicationId/withdraw — the employer takes back an offer the
// worker has signed, before its contract is funded (#64). The signed offer stays on record.
//
// The guard admits either party; withdrawing is the employer's alone.
exports.withdrawOffer = async (req, res) => {
  try {
    const application = req.resource;
    const job = req.resourceParent;
    const employer = await resolveEmployer(req);
    if (!employer || String(job.employer_id) !== String(employer.id)) {
      return res.status(403).json({ success: false, message: 'Only the employer can withdraw this offer' });
    }
    const problem = withdrawalReasonProblem(req.body.reason);
    if (problem) return res.status(problem.status).json({ success: false, message: problem.message });

    // The status is matched in the update, so this and recording a contract cannot both win.
    const reason = req.body.reason.trim();
    const [updated] = await JobApplication.update(
      { application_status: 'withdrawn', withdrawn_at: new Date(), withdrawal_reason: reason },
      { where: { id: application.id, ...statusIn(allowedFrom('employer', 'withdrawn')) } }
    );
    if (updated !== 1) return res.status(409).json({ success: false, message: STATUS_CHANGED });
    await application.reload();

    await logAction({
      actorType: 'employer',
      actorId: employer.id,
      actorName: null,
      actionType: 'offer_withdrawn',
      actionDescription: `Signed offer withdrawn for "${job.title || 'job'}": ${reason}`,
      entityType: 'job_application',
      entityId: application.id,
      entityIdentifier: job.title || `Application #${application.id}`,
      oldValue: { status: 'signed', signed_offer_id: application.signed_offer_id },
      newValue: { status: 'withdrawn', reason },
      employerId: employer.id,
    });

    res.status(200).json({ success: true, message: 'Offer withdrawn', data: application });
  } catch (error) {
    console.error('Error withdrawing offer:', error);
    res.status(500).json({ success: false, message: 'Error withdrawing the offer' });
  }
};

// Get applications for an employer (filterable)
// GET /api/job-applications/employer — applications to the caller's own postings.
//
// The employer id came from the path, and the response includes full Employee records, so
// any authenticated caller could read every applicant's PII for any employer (#149).
exports.getApplicationsByEmployer = async (req, res) => {
  try {
    const scope = await scopeToCaller(req, { allowAdmin: false });
    if (!scope) {
      return res.status(403).json({ success: false, message: 'Employer profile not found' });
    }
    const { employer_id } = scope;
    const { status, job_posting_id } = req.query;

    const applicationWhere = {};
    if (status) {
      if (status === 'pending') {
        applicationWhere.application_status = {
          [Op.or]: [{ [Op.is]: null }, 'pending']
        };
      } else {
        applicationWhere.application_status = status;
      }
    }
    if (job_posting_id) {
      applicationWhere.job_posting_id = job_posting_id;
    }

    const applications = await JobApplication.findAll({
      where: applicationWhere,
      include: [
        {
          model: JobPosting,
          as: 'job',
          where: { employer_id },
          required: true
        },
        {
          model: Employee,
          as: 'employee'
        }
      ],
      order: [['created_at', 'DESC']]
    });

    // A signed offer waiting for its contract comes with the terms that contract must carry.
    const offerIds = applications.filter((app) => app.application_status === 'signed').map((app) => app.signed_offer_id).filter(Boolean);
    const offers = offerIds.length > 0 ? await SignedOffer.findAll({ where: { id: offerIds } }) : [];
    const termsById = new Map(offers.map((offer) => [String(offer.id), signedTerms(offer.message)]));

    res.status(200).json({
      success: true,
      data: applications.map((app) => ({
        ...app.toJSON(),
        ...(app.application_status === 'signed' ? { signed_terms: termsById.get(String(app.signed_offer_id)) ?? null } : {})
      })),
      count: applications.length
    });
  } catch (error) {
    console.error('Error fetching applications by employer:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching applications',
      error: error.message
    });
  }
};

// Get applications for a recruiter (filterable) — jobs the recruiter has been assigned to
// GET /api/job-applications/recruiter — applications on postings assigned to the caller.
exports.getApplicationsByRecruiter = async (req, res) => {
  try {
    const scope = await scopeToCaller(req, { column: 'recruiter_id', as: 'recruiter', allowAdmin: false });
    if (!scope) {
      return res.status(403).json({ success: false, message: 'Recruiter profile not found' });
    }
    const { recruiter_id } = scope;
    const { status, job_posting_id } = req.query;

    const applicationWhere = {};
    if (status) {
      if (status === 'pending') {
        applicationWhere.application_status = {
          [Op.or]: [{ [Op.is]: null }, 'pending']
        };
      } else {
        applicationWhere.application_status = status;
      }
    }
    if (job_posting_id) {
      applicationWhere.job_posting_id = job_posting_id;
    }

    const applications = await JobApplication.findAll({
      where: applicationWhere,
      include: [
        {
          model: JobPosting,
          as: 'job',
          where: { recruiter_id, ...visibleToRecruiter() },
          required: true,
          include: [{ model: Employer, as: 'employer', attributes: ['id', 'company_name', 'email'] }]
        },
        {
          model: Employee,
          as: 'employee'
        }
      ],
      order: [['created_at', 'DESC']]
    });

    res.status(200).json({
      success: true,
      data: applications,
      count: applications.length
    });
  } catch (error) {
    console.error('Error fetching applications by recruiter:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching applications',
      error: error.message
    });
  }
};

// Bulk update application status (accept/reject)
// Shared implementation for the two bulk-status routes. `scope` names the column on
// JobPosting that must match the caller — employer_id for an employer, recruiter_id for a
// recruiter working the posting.
//
// Previously this updated whatever ids the body named, with no ownership check of any
// kind: any authenticated caller could accept, reject or sign every application on the
// platform in one request (#149). The audit actor was taken from the body too, so the
// resulting log entries could be attributed to anyone.
const bulkUpdateScoped = async (req, res, { column, as, role }) => {
  try {
    const { application_ids, status } = req.body;

    const scope = await scopeToCaller(req, { column, as, allowAdmin: false });
    if (!scope) {
      return res.status(403).json({ success: false, message: `${role} profile not found` });
    }

    if (!Array.isArray(application_ids) || application_ids.length === 0 || !status) {
      return res.status(400).json({
        success: false,
        message: 'application_ids array and status are required'
      });
    }

    // Withdrawing needs a reason, so it has its own route.
    const from = status === 'withdrawn' ? null : allowedFrom(as, status);
    if (!from) {
      return res.status(403).json({ success: false, message: 'You cannot make this change to an application' });
    }

    // Resolve which of the requested applications the caller may actually act on, by
    // joining to the posting that names the owner.
    const owned = await JobApplication.findAll({
      where: { id: application_ids },
      include: [{
        model: JobPosting,
        as: 'job',
        attributes: ['id', 'title', 'employer_id'],
        where: scope,
        required: true
      }]
    });

    // All or nothing. A partial update would silently apply to the subset the caller owns
    // while reporting success, which reads as "it worked" for a request that was partly
    // refused. Refusing outright also tells an enumerating caller nothing about which ids
    // exist — every mixed request gets the same answer.
    if (owned.length !== application_ids.length) {
      return res.status(403).json({
        success: false,
        message: 'One or more applications are not yours to update'
      });
    }

    const updates = { application_status: status };
    if (status === 'accepted') {
      updates.offer_sent_at = new Date();
    }

    // All or nothing here too: if any application is no longer waiting for review, none change.
    const ownedIds = owned.map((app) => app.id);
    const updatedCount = await sequelize.transaction(async (transaction) => {
      const [count] = await JobApplication.update(updates, {
        where: { id: ownedIds, ...statusIn(from) },
        transaction
      });
      if (count !== ownedIds.length) throw new StatusChangedError();
      return count;
    });

    // Log one audit entry per application — only for employer-facing accept/reject
    // decisions. The actor is the verified caller; it is no longer read from the body.
    if (status === 'accepted' || status === 'rejected') {
      const actionType = status === 'accepted' ? 'application_accepted' : 'application_rejected';
      await Promise.all(owned.map((app) =>
        logAction({
          actorType:         as,
          actorId:           scope[column],
          actorName:         null,
          actionType,
          actionDescription: `Application ${status} for "${app.job?.title || 'job'}"`,
          entityType:        'job_application',
          entityId:          app.id,
          entityIdentifier:  app.job?.title || `Application #${app.id}`,
          newValue:          { status },
          employerId:        app.job?.employer_id || null,
        })
      ));
    }

    res.status(200).json({
      success: true,
      message: 'Applications updated successfully',
      updated: updatedCount
    });
  } catch (error) {
    if (error instanceof StatusChangedError) {
      return res.status(409).json({ success: false, message: STATUS_CHANGED });
    }
    console.error('Error bulk updating applications:', error);
    res.status(500).json({
      success: false,
      message: 'Error updating applications',
      error: error.message
    });
  }
};

// POST /api/job-applications/bulk-status — the calling employer's own postings.
exports.bulkUpdateApplicationStatus = (req, res) =>
  bulkUpdateScoped(req, res, { column: 'employer_id', as: 'employer', role: 'Employer' });

// POST /api/job-applications/recruiter/bulk-status — postings assigned to the caller.
//
// These were the same handler on two routes, so the recruiter route ran the employer's
// code path. Split, because the two scope to different columns.
exports.bulkUpdateApplicationStatusAsRecruiter = (req, res) =>
  bulkUpdateScoped(req, res, { column: 'recruiter_id', as: 'recruiter', role: 'Recruiter' });

