const { DeployedContract, JobPosting, Employee, Employer, Mediator, PaymentTransaction, JobApplication, SignedOffer, RecruiterFeePayment, Recruiter, sequelize } = require('../models');
const { Op } = require('sequelize');
const { logAction } = require('./auditLogController');
const { resolveEmployee, resolveEmployer, resolveMediator, isAdminRequest } = require('../services/identityService');
const { scopeToCaller, scopeProblem } = require('../middleware/authorize');
const { toPublicPosting } = require('../utils/publicPosting');
const { contractProblem, mediatorProblem } = require('../utils/applicationRules');
const { signedTerms } = require('../utils/offerMessage');
const { checkContract } = require('../services/contractCheckService');
const { checkPayment } = require('../services/paymentCheckService');
const { FINISHED, paymentProblem, notPaidMessage } = require('../utils/contractRules');

// What the people on a contract see of each other. The profile rows also carry street
// address, phone, the login subject and, for employers, the admin's approval record —
// none of which showing or settling a contract needs, and all of which went out with
// every contract read and write. Mediator views already used exactly these fields.
const PARTY_EMPLOYEE_FIELDS = ['id', 'first_name', 'last_name', 'email', 'wallet_address'];
const PARTY_EMPLOYER_FIELDS = ['id', 'company_name', 'wallet_address'];
const MEDIATOR_FIELDS = ['id', 'first_name', 'last_name', 'email', 'wallet_address'];

// A contract as its worker or mediator sees it. They are on the contract but not party to
// the employer's agreement with its recruiter, so the posting goes out in its public
// shape and the recruiter fee payments are left off (#164).
const withoutRecruiterFees = (contract) => {
  const { recruiterFeePayments, ...rest } = contract.toJSON();
  return { ...rest, jobPosting: toPublicPosting(contract.jobPosting) };
};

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

const pickAllowedFields = (payload, allowedFields) => {
  return Object.keys(payload).reduce((acc, key) => {
    if (allowedFields.includes(key)) {
      acc[key] = payload[key];
    }
    return acc;
  }, {});
};

// Checks a recorded contract against what the worker signed, and saves the answer. The contract
// is already on record and probably funded (#61), so this never throws.
const checkRecordedContract = async (contract, { tries = 1 } = {}) => {
  try {
    const [signedOffer, employer, job] = await Promise.all([
      contract.signed_offer_id ? SignedOffer.findByPk(contract.signed_offer_id) : null,
      Employer.findByPk(contract.employer_id, { attributes: ['wallet_address'] }),
      JobPosting.findByPk(contract.job_posting_id, { attributes: ['title'] })
    ]);
    const { result, details, amount } = await checkContract({
      offer: signedOffer?.message,
      employerWallet: employer?.wallet_address,
      contractAddress: contract.contract_address,
      txHash: contract.deployment_tx_hash,
      tries
    });
    await contract.update({
      terms_check: result,
      terms_check_details: details,
      terms_checked_at: new Date(),
      ...(amount ? { payment_amount: amount } : {}) // what the contract really holds
    });
    if (result === 'differs') {
      await logAction({
        actorType: 'system',
        actorId: null,
        actorName: null,
        actionType: 'contract_terms_differ',
        actionDescription: `Contract for "${job?.title || 'job'}" does not match the signed offer: ${details.differences.map((d) => d.field).join(', ')}`,
        entityType: 'deployed_contract',
        entityId: contract.id,
        entityIdentifier: job?.title || `Contract #${contract.id}`,
        newValue: { contract_address: contract.contract_address, ...details },
        employerId: contract.employer_id,
      });
    }
  } catch (error) {
    console.error('Error checking contract against the signed offer:', error);
  }
};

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

const sameTx = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// Checks a payment on the blockchain, then records the answer and sends it to the caller.
//   paid:     the contract is completed and the payment recorded, together
//   waiting:  we couldn't tell, so the contract stays open and either side can check again
//   not paid: the contract stays open
const settlePayment = async (req, res, { txHash, tries = 1 }) => {
  const { id } = req.resource;
  const alreadyRecorded = () => PaymentTransaction.findOne({
    where: { deployed_contract_id: id, [Op.and]: sequelize.where(sequelize.fn('lower', sequelize.col('tx_hash')), txHash.toLowerCase()) }
  });
  const answerFinished = async (contract, problem) => {
    const payment = contract.status === 'completed' ? await alreadyRecorded() : null;
    return payment
      ? res.status(200).json({ success: true, message: 'Payment already recorded', data: { result: 'paid', contract, payment } })
      : res.status(problem.status).json({ success: false, message: problem.message });
  };

  try {
    const early = paymentProblem(req.resource.status);
    if (early) return await answerFinished(req.resource, early);

    const [offer, worker] = await Promise.all([
      req.resource.signed_offer_id ? SignedOffer.findByPk(req.resource.signed_offer_id) : null,
      Employee.findByPk(req.resource.employee_id, { attributes: ['wallet_address'] })
    ]);
    // Asked before the row is locked, because it can take several seconds.
    const check = await checkPayment({
      contractAddress: req.resource.contract_address,
      workerWallet: offer ? signedTerms(offer.message).worker : worker?.wallet_address,
      amount: req.resource.payment_amount,
      txHash,
      tries
    });

    const { contract, problem, payment } = await sequelize.transaction(async (transaction) => {
      const locked = await DeployedContract.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      const late = paymentProblem(locked.status); // it may have changed while we were asking
      if (late) return { contract: locked, problem: late };

      if (check.result !== 'paid') {
        const waiting = check.result === 'waiting';
        if (waiting || sameTx(locked.pending_payment_tx, txHash)) {
          await locked.update({ pending_payment_tx: waiting ? txHash : null }, { transaction });
        }
        return { contract: locked };
      }

      await locked.update({ status: 'completed', verification_status: 'verified', pending_payment_tx: null }, { transaction });
      await closeApplication(locked, transaction);
      return {
        contract: locked,
        payment: await PaymentTransaction.create({
          deployed_contract_id: id,
          amount: check.amount,
          currency: 'USDC',
          payment_type: 'final',
          status: 'completed',
          tx_hash: txHash,
          from_address: check.from,
          to_address: check.to,
          block_number: check.blockNumber,
          processed_at: new Date()
        }, { transaction })
      };
    });

    if (problem) return await answerFinished(contract, problem);
    if (check.result === 'waiting') {
      return res.status(202).json({
        success: true,
        message: "We couldn't confirm this payment on the blockchain yet. The contract stays open until we can.",
        data: { result: 'waiting', contract }
      });
    }
    if (check.result === 'not_paid') {
      return res.status(409).json({ success: false, code: 'NOT_PAID', message: notPaidMessage(check.reason) });
    }

    const [job, employer] = await Promise.all([
      JobPosting.findByPk(contract.job_posting_id, { attributes: ['title'] }),
      Employer.findByPk(contract.employer_id, { attributes: ['company_name'] })
    ]);
    const jobTitle = job?.title || `Job #${contract.job_posting_id}`;
    await logAction({
      actorType: 'employer',
      actorId: contract.employer_id,
      actorName: employer?.company_name || null,
      actionType: 'payment_processed',
      actionDescription: `Payment of ${payment.amount} USDC processed for "${jobTitle}" — contract ${contract.contract_address}`,
      entityType: 'payment_transaction',
      entityId: payment.id,
      entityIdentifier: jobTitle,
      newValue: { amount: payment.amount, currency: 'USDC', tx_hash: txHash, status: 'completed' },
      employerId: contract.employer_id,
    });
    await updateJobStatusIfAllContractsComplete(contract.job_posting_id);

    return res.status(200).json({
      success: true,
      message: 'Contract completed and payment recorded successfully',
      data: { result: 'paid', contract, payment }
    });
  } catch (error) {
    console.error('Error recording payment:', error);
    return res.status(500).json({ success: false, message: 'Error recording payment', error: error.message });
  }
};

class ContractRefusedError extends Error {
  constructor({ status, message }) {
    super(message);
    this.status = status;
  }
}

class DeployedContractController {
  // Create a deployed contract record
  static async createDeployedContract(req, res) {
    try {
      const {
        job_posting_id,
        employee_id,
        contract_address,
        payment_amount
      } = req.body;
      // The contract's employer is the caller, never one named in the body.
      const employer_id = req.employer.id;

      if (!job_posting_id || !employee_id || !contract_address || payment_amount === undefined) {
        return res.status(400).json({
          success: false,
          message: 'job_posting_id, employee_id, contract_address, and payment_amount are required'
        });
      }

      const allowedCreateFields = [
        'job_posting_id',
        'employee_id',
        'contract_address',
        'payment_amount',
        'payment_currency',
        'payment_frequency',
        'status',
        'selected_oracles',
        'contract_version',
        'oracle_addresses',
        'verification_status',
        'deployment_tx_hash',
        'deployed_at',
        'started_at',
        'expected_end_date',
        'actual_end_date',
        'last_payment_date',
        'next_payment_date',
        'total_paid'
      ];

      const createPayload = { ...pickAllowedFields(req.body, allowedCreateFields), employer_id };
      if (createPayload.status && createPayload.status !== 'active') {
        return res.status(403).json({
          success: false,
          message: 'A new contract starts as active'
        });
      }
      if (createPayload.verification_status && createPayload.verification_status !== 'pending') {
        return res.status(403).json({
          success: false,
          message: 'A new contract starts with its verification pending'
        });
      }

      // Copy the snapshot captured at signing time from job_applications.
      // This is the source of truth — it reflects what the worker saw when they signed,
      // not the current state of the job posting (which may have changed since).
      //
      // The signed application is locked, then moved to 'deployed' with the contract, so one
      // signed offer yields one contract even if two requests arrive together.
      const [job, employerParty, employeeParty] = await Promise.all([
        JobPosting.findByPk(job_posting_id, { attributes: ['id', 'title', 'employer_id'] }),
        Employer.findByPk(employer_id, { attributes: ['id', 'auth_subject'] }),
        Employee.findByPk(employee_id, { attributes: ['id', 'auth_subject'] })
      ]);

      const deployedContract = await sequelize.transaction(async (transaction) => {
        const application = await JobApplication.findOne({
          // An offer withdrawn while its contract was being funded still counts: the money is
          // already locked in it, so it must be on record (#61). It is flagged below.
          where: { job_posting_id, employee_id, application_status: ['signed', 'withdrawn'] },
          transaction,
          lock: transaction.LOCK.UPDATE
        });

        const problem = contractProblem({ job, employer: employerParty, employee: employeeParty, application });
        if (problem) throw new ContractRefusedError(problem);

        if (application.contract_snapshot) {
          createPayload.contract_snapshot = application.contract_snapshot;
        }
        createPayload.signed_offer_id = application.signed_offer_id;
        createPayload.terms_check = 'unchecked'; // until checkRecordedContract below
        createPayload.offer_withdrawn_at = application.withdrawn_at;
        // The terms on record are the signed ones, not what the request says.
        const signedOffer = application.signed_offer_id
          ? await SignedOffer.findByPk(application.signed_offer_id, { transaction })
          : null;
        if (signedOffer) {
          const terms = signedTerms(signedOffer.message);
          Object.assign(createPayload, {
            payment_amount: terms.amount ?? payment_amount,
            payment_frequency: terms.payFrequency,
            selected_oracles: terms.verification.join(',') || 'manual_verification',
            oracle_addresses: terms.verification.join(',') || null
          });
        }
        const created = await DeployedContract.create(createPayload, { transaction });
        await application.update({ application_status: 'deployed' }, { transaction });
        return created;
      });

      await checkRecordedContract(deployedContract, { tries: 3 });

      const jobTitleForLog = job.title || `Job #${job_posting_id}`;

      await logAction({
        actorType: 'employer',
        actorId: employer_id,
        actorName: null,
        actionType: 'contract_deployed',
        actionDescription: `Contract deployed for "${jobTitleForLog}" — ${deployedContract.contract_address} (${deployedContract.payment_amount} ${deployedContract.payment_currency || 'USDC'})${deployedContract.offer_withdrawn_at ? ', after the offer was withdrawn' : ''}`,
        entityType: 'deployed_contract',
        entityId: deployedContract.id,
        entityIdentifier: jobTitleForLog,
        newValue: {
          contract_address: deployedContract.contract_address,
          payment_amount: deployedContract.payment_amount,
          payment_currency: deployedContract.payment_currency || 'USDC',
          status: 'active',
        },
        employerId: employer_id,
      });

      // Check if all positions are now filled → set job to in_progress
      await updateJobStatusIfAllContractsComplete(job_posting_id);

      res.status(201).json({
        success: true,
        data: deployedContract,
        message: 'Deployed contract created successfully'
      });
    } catch (error) {
      if (error instanceof ContractRefusedError) {
        return res.status(error.status).json({ success: false, message: error.message });
      }
      if (error.name === 'SequelizeUniqueConstraintError') {
        return res.status(409).json({ success: false, message: 'This contract is already recorded' });
      }
      console.error('Error creating deployed contract:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating deployed contract',
        error: error.message
      });
    }
  }

  // Check again a contract that could not be checked, or was recorded before checks existed.
  // A definite answer is kept: the blockchain record it came from cannot change.
  // The guard proved the caller is its employer, worker or assigned mediator, or an admin.
  static async checkContractTerms(req, res) {
    const contract = req.resource;
    if (!['matches', 'differs'].includes(contract.terms_check)) await checkRecordedContract(contract);
    const { id, payment_amount, terms_check, terms_check_details, terms_checked_at } = contract;
    res.status(200).json({ success: true, data: { id, payment_amount, terms_check, terms_check_details, terms_checked_at } });
  }

  // Get deployed contracts for an employer (optionally filtered by status)
  static async getDeployedContractsByEmployer(req, res) {
    try {
      const { status } = req.query;

      const scope = await scopeToCaller(req);
      if (!scope) {
        const problem = scopeProblem(req, 'Employer profile not found');
        return res.status(problem.status).json({ success: false, message: problem.message });
      }

      // An admin has no contracts of their own, so they say whose they want.
      const employerId = scope.employer_id ?? req.query.employer_id;
      if (!employerId) {
        return res.status(400).json({
          success: false,
          message: 'employer_id is required'
        });
      }

      const whereClause = { employer_id: employerId };
      if (status && status !== 'all') {
        // "terminated" filter includes both terminated and refunded statuses
        if (status === 'terminated') {
          whereClause.status = { [Op.in]: ['terminated', 'refunded'] };
        } else {
          whereClause.status = status;
        }
      }

      const deployedContracts = await DeployedContract.findAll({
        where: whereClause,
        include: [
          { model: JobPosting, as: 'jobPosting' },
          { model: Employee, as: 'employee', attributes: PARTY_EMPLOYEE_FIELDS },
          {
            model: RecruiterFeePayment,
            as: 'recruiterFeePayments',
            include: [{ model: Recruiter, as: 'recruiter', attributes: ['id', 'first_name', 'last_name', 'agency_name'] }]
          }
        ],
        order: [['created_at', 'DESC']]
      });

      res.status(200).json({
        success: true,
        data: deployedContracts,
        count: deployedContracts.length
      });
    } catch (error) {
      console.error('Error fetching deployed contracts:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching deployed contracts',
        error: error.message
      });
    }
  }

  // Get deployed contracts for an employee (optionally filtered by status)
  static async getDeployedContractsByEmployee(req, res) {
    try {
      const { employee_id } = req.params; // the guard proved it is the caller's own, or an admin asked
      const { status } = req.query;

      const whereClause = { employee_id };
      if (status && status !== 'all') {
        // "terminated" filter includes both terminated and refunded statuses
        if (status === 'terminated') {
          whereClause.status = { [Op.in]: ['terminated', 'refunded'] };
        } else {
          whereClause.status = status;
        }
      }

      const deployedContracts = await DeployedContract.findAll({
        where: whereClause,
        include: [
          { model: JobPosting, as: 'jobPosting' },
          { model: Employee, as: 'employee', attributes: PARTY_EMPLOYEE_FIELDS },
          { model: Employer, as: 'employer', attributes: PARTY_EMPLOYER_FIELDS }
        ],
        order: [['created_at', 'DESC']]
      });

      res.status(200).json({
        success: true,
        data: deployedContracts.map(withoutRecruiterFees),
        count: deployedContracts.length
      });
    } catch (error) {
      console.error('Error fetching deployed contracts by employee:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching deployed contracts',
        error: error.message
      });
    }
  }

  // Get a single deployed contract by ID
  // The guard proved the caller is its employer, worker or assigned mediator, or an admin.
  static async getDeployedContractById(req, res) {
    try {
      const deployedContract = await req.resource.reload({
        include: [
          { model: JobPosting, as: 'jobPosting' },
          { model: Employee, as: 'employee', attributes: PARTY_EMPLOYEE_FIELDS },
          { model: Employer, as: 'employer', attributes: PARTY_EMPLOYER_FIELDS },
          {
            model: RecruiterFeePayment,
            as: 'recruiterFeePayments',
            include: [{ model: Recruiter, as: 'recruiter', attributes: ['id', 'first_name', 'last_name', 'agency_name'] }]
          }
        ]
      });

      // The employer (and an admin) see the contract whole. The worker and the mediator do not
      // see what the employer pays its recruiter.
      const callerEmployer = await resolveEmployer(req);
      const isEmployer = !!callerEmployer && String(deployedContract.employer_id) === String(callerEmployer.id);
      const seesAll = isEmployer || isAdminRequest(req);
      res.status(200).json({
        success: true,
        data: seesAll ? deployedContract : withoutRecruiterFees(deployedContract)
      });
    } catch (error) {
      console.error('Error fetching deployed contract:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching deployed contract',
        error: error.message
      });
    }
  }

  // Update deployed contract status. This is the only route that sets a contract's status
  // (a confirmed payment aside, see settlePayment), because a terminal status has side effects: the worker's
  // application is closed so they can re-apply, and the job posting's status moves on. The
  // generic PUT used to write status too and skipped both, which left workers locked out of
  // a job after a mediator resolved their dispute (#166).
  // Authorization: employer, employee, or assigned mediator (with role-based status restrictions)
  static async updateDeployedContractStatus(req, res) {
    try {
      const { status } = req.body;

      if (!status) {
        return res.status(400).json({
          success: false,
          message: 'status is required'
        });
      }

      // Fetch contract with related employee and employer records
      const deployedContract = await req.resource.reload({
        include: [
          { model: Employee, as: 'employee', attributes: PARTY_EMPLOYEE_FIELDS },
          { model: Employer, as: 'employer', attributes: PARTY_EMPLOYER_FIELDS }
        ]
      });

      // The guard proved the caller is on this contract. Which side they are on decides what
      // they may set.
      const [callerEmployer, callerEmployee, callerMediator] = await Promise.all([
        resolveEmployer(req),
        resolveEmployee(req),
        resolveMediator(req)
      ]);
      const isEmployer = callerEmployer && String(deployedContract.employer_id) === String(callerEmployer.id);
      const isEmployee = callerEmployee && String(deployedContract.employee_id) === String(callerEmployee.id);
      const isMediator = callerMediator && deployedContract.mediator_id && String(deployedContract.mediator_id) === String(callerMediator.id);

      // Validate status transitions based on role
      // Admin: none. The blockchain decides the outcome, not a person's say-so.
      // Mediator: can resolve a disputed contract to 'completed' or 'terminated'
      // Employer: can update to 'disputed'. Only a confirmed payment completes a contract.
      // Employee: can update to 'disputed'
      const mediatorAllowedStatuses = ['completed', 'terminated'];
      const employerAllowedStatuses = ['disputed'];
      const employeeAllowedStatuses = ['disputed'];

      // A mediator acting as mediator is resolving a dispute; one who is also a party is
      // held to that party's limits instead.
      const isResolving = isMediator && !isEmployer && !isEmployee;

      if (!isEmployer && !isEmployee && !isMediator) {
        // Their role changed after the guard ran, such as a mediator just deactivated.
        return res.status(403).json({ success: false, message: 'Forbidden' });
      }
      if (isResolving) {
        if (!mediatorAllowedStatuses.includes(status)) {
          return res.status(403).json({
            success: false,
            message: `Mediators can only set status to: ${mediatorAllowedStatuses.join(', ')}`
          });
        }
        if (deployedContract.status !== 'disputed') {
          return res.status(400).json({
            success: false,
            message: 'Only a disputed contract can be resolved'
          });
        }
      } else if (isEmployer && !employerAllowedStatuses.includes(status)) {
        return res.status(403).json({
          success: false,
          message: `Employers can only set status to: ${employerAllowedStatuses.join(', ')}`
        });
      } else if (isEmployee && !isEmployer && !employeeAllowedStatuses.includes(status)) {
        return res.status(403).json({
          success: false,
          message: `Employees can only set status to: ${employeeAllowedStatuses.join(', ')}`
        });
      }

      const oldStatus = deployedContract.status;
      const statusUpdate = { status };
      // The resolution decides whether the work counts as verified. The client used to send
      // this alongside the status through the generic PUT.
      if (isResolving) {
        statusUpdate.verification_status = status === 'completed' ? 'verified' : 'failed';
      }
      await deployedContract.update(statusUpdate);

      const jobPostingForLog = await JobPosting.findByPk(deployedContract.job_posting_id, { attributes: ['title'] });
      const jobTitleForLog = jobPostingForLog?.title || `Job #${deployedContract.job_posting_id}`;

      await logAction({
        actorType: isEmployer ? 'employer' : isEmployee ? 'employee' : 'mediator',
        actorId: isEmployer ? deployedContract.employer_id : isEmployee ? deployedContract.employee_id : callerMediator.id,
        actorName: isEmployer ? deployedContract.employer?.company_name : null,
        actionType: 'contract_status_changed',
        actionDescription: `Contract status changed from '${oldStatus}' to '${status}' for "${jobTitleForLog}"`,
        entityType: 'deployed_contract',
        entityId: deployedContract.id,
        entityIdentifier: jobTitleForLog,
        oldValue: { status: oldStatus },
        newValue: { status },
        employerId: deployedContract.employer_id,
      });

      // If contract moved to terminal state, mark the application as completed
      // so the worker can re-apply to the same job if positions remain open
      if (FINISHED.includes(status)) {
        await closeApplication(deployedContract);

        await updateJobStatusIfAllContractsComplete(deployedContract.job_posting_id);
      }

      res.status(200).json({
        success: true,
        data: deployedContract,
        message: 'Deployed contract updated successfully'
      });
    } catch (error) {
      console.error('Error updating deployed contract:', error);
      res.status(500).json({
        success: false,
        message: 'Error updating deployed contract',
        error: error.message
      });
    }
  }

  // Get disputed contracts assigned to a specific mediator
  static async getDisputedContractsByMediator(req, res) {
    try {
      const { mediatorId } = req.params; // the guard proved it is the caller's own, or an admin asked

      const contracts = await DeployedContract.findAll({
        where: {
          mediator_id: mediatorId,
          status: 'disputed'
        },
        include: [
          {
            model: Employee,
            as: 'employee',
            attributes: PARTY_EMPLOYEE_FIELDS
          },
          {
            model: Employer,
            as: 'employer',
            attributes: PARTY_EMPLOYER_FIELDS
          },
          {
            model: JobPosting,
            as: 'jobPosting',
            attributes: ['id', 'title', 'description']
          }
        ],
        order: [['created_at', 'DESC']]
      });

      res.status(200).json({
        success: true,
        data: contracts,
        count: contracts.length
      });
    } catch (error) {
      console.error('Error fetching disputed contracts by mediator:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching disputed contracts',
        error: error.message
      });
    }
  }

  // Admin: Get all disputed contracts
  static async getDisputedContractsForAdmin(req, res) {
    try {
      const contracts = await DeployedContract.findAll({
        where: {
          status: 'disputed'
        },
        include: [
          {
            model: Employee,
            as: 'employee',
            attributes: PARTY_EMPLOYEE_FIELDS
          },
          {
            model: Employer,
            as: 'employer',
            attributes: PARTY_EMPLOYER_FIELDS
          },
          {
            model: JobPosting,
            as: 'jobPosting',
            attributes: ['id', 'title', 'description']
          },
          {
            model: Mediator,
            as: 'mediator',
            attributes: MEDIATOR_FIELDS
          }
        ],
        order: [['created_at', 'DESC']]
      });

      res.status(200).json({
        success: true,
        data: contracts,
        count: contracts.length
      });
    } catch (error) {
      console.error('Error fetching disputed contracts for admin:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching disputed contracts',
        error: error.message
      });
    }
  }

  // Admin: Assign mediator to disputed deployed contract
  static async assignMediatorToDeployedContract(req, res) {
    try {
      const { id } = req.params;
      const { mediator_id } = req.body;

      if (!mediator_id) {
        return res.status(400).json({
          success: false,
          message: 'mediator_id is required'
        });
      }

      // Fetch contract with employee and employer to check for conflicts
      const deployedContract = await DeployedContract.findByPk(id, {
        include: [
          { model: Employee, as: 'employee', attributes: PARTY_EMPLOYEE_FIELDS },
          { model: Employer, as: 'employer', attributes: PARTY_EMPLOYER_FIELDS }
        ]
      });

      if (!deployedContract) {
        return res.status(404).json({
          success: false,
          message: 'Deployed contract not found'
        });
      }

      if (deployedContract.status !== 'disputed') {
        return res.status(400).json({
          success: false,
          message: 'Mediator can only be assigned to disputed contracts'
        });
      }

      if (deployedContract.mediator_id) {
        return res.status(400).json({
          success: false,
          message: 'Mediator already assigned'
        });
      }

      const mediator = await Mediator.findByPk(mediator_id);
      if (!mediator || mediator.status !== 'active') {
        return res.status(400).json({
          success: false,
          message: 'Mediator is not active or does not exist'
        });
      }

      if (!mediator.wallet_address) {
        return res.status(400).json({
          success: false,
          message: 'Mediator does not have a wallet address on file'
        });
      }

      // Conflict check: mediator cannot be a party to the contract. Looked up apart from
      // deployedContract, which goes back in the response and must not carry auth_subject.
      const partyFields = { attributes: ['auth_subject', 'wallet_address'] };
      const [employeeParty, employerParty] = await Promise.all([
        Employee.findByPk(deployedContract.employee_id, partyFields),
        Employer.findByPk(deployedContract.employer_id, partyFields)
      ]);
      const conflict = mediatorProblem({ mediator, employee: employeeParty, employer: employerParty });
      if (conflict) {
        return res.status(conflict.status).json({ success: false, message: conflict.message });
      }

      await deployedContract.update({ mediator_id });

      res.status(200).json({
        success: true,
        message: 'Mediator assigned successfully',
        data: deployedContract
      });
    } catch (error) {
      console.error('Error assigning mediator to deployed contract:', error);
      res.status(500).json({
        success: false,
        message: 'Error assigning mediator',
        error: error.message
      });
    }
  }

  // The employer says they paid, and which transaction it was. The contract is completed only if
  // the blockchain agrees. The guard proved the caller is its employer, or an admin.
  static async completeContractWithPayment(req, res) {
    const { tx_hash } = req.body;
    if (typeof tx_hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(tx_hash)) {
      return res.status(400).json({ success: false, message: 'A valid tx_hash is required to record a payment' });
    }
    return settlePayment(req, res, { txHash: tx_hash, tries: 3 });
  }

  // Look again at a reported payment that couldn't be confirmed.
  // The guard proved the caller is its employer, worker or assigned mediator, or an admin.
  static async checkPendingPayment(req, res) {
    const txHash = req.resource.pending_payment_tx;
    if (txHash) return settlePayment(req, res, { txHash });

    // The other side may have checked first, while this page was open. Say how it ended.
    const contract = req.resource;
    try {
      const payment = contract.status === 'completed'
        ? await PaymentTransaction.findOne({ where: { deployed_contract_id: contract.id }, order: [['id', 'DESC']] })
        : null;
      return res.status(200).json({ success: true, data: { result: payment ? 'paid' : 'none', contract, payment } });
    } catch (error) {
      console.error('Error checking payment:', error);
      return res.status(500).json({ success: false, message: 'Error checking payment', error: error.message });
    }
  }
}

module.exports = DeployedContractController;
