const { DeployedContract, JobPosting, Employee, Employer, Mediator, PaymentTransaction, JobApplication, RecruiterFeePayment, Recruiter, sequelize } = require('../models');
const { Op } = require('sequelize');
const { logAction } = require('./auditLogController');
const { resolveEmployee, resolveEmployer, resolveMediator, isAdminRequest } = require('../services/identityService');
const { toPublicPosting } = require('../utils/publicPosting');
const { contractProblem, mediatorProblem } = require('../utils/applicationRules');

// What the people on a contract see of each other. The profile rows also carry street
// address, phone, the login subject and, for employers, the admin's approval record —
// none of which showing or settling a contract needs, and all of which went out with
// every contract read and write. Mediator views already used exactly these fields.
const PARTY_EMPLOYEE_FIELDS = ['id', 'first_name', 'last_name', 'email', 'wallet_address'];
const PARTY_EMPLOYER_FIELDS = ['id', 'company_name', 'wallet_address'];
const MEDIATOR_FIELDS = ['id', 'first_name', 'last_name', 'email', 'wallet_address'];

// A contract as its worker sees it. The worker is a party to the contract but not to
// the employer's agreement with its recruiter, so the posting goes out in its public
// shape and the recruiter fee payments are left off (#164).
const workerView = (contract) => {
  const { recruiterFeePayments, ...rest } = contract.toJSON();
  return { ...rest, jobPosting: toPublicPosting(contract.jobPosting) };
};

// Terminal contract statuses (contract lifecycle is complete)
const TERMINAL_CONTRACT_STATUSES = ['completed', 'refunded', 'terminated'];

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
    const activeContracts = allContracts.filter(c => !TERMINAL_CONTRACT_STATUSES.includes(c.status));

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
        employer_id,
        contract_address,
        payment_amount,
        ...payload
      } = req.body;

      if (!job_posting_id || !employee_id || !employer_id || !contract_address || payment_amount === undefined) {
        return res.status(400).json({
          success: false,
          message: 'job_posting_id, employee_id, employer_id, contract_address, and payment_amount are required'
        });
      }

      // Authorize off the verified identity.
      const isAdmin = isAdminRequest(req);

      if (!isAdmin) {
        const employer = await resolveEmployer(req);
        if (!employer || String(employer.id) !== String(employer_id)) {
          return res.status(403).json({
            success: false,
            message: 'You do not have permission to create contracts for this employer'
          });
        }
      }

      const allowedCreateFields = [
        'job_posting_id',
        'employee_id',
        'employer_id',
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

      const createPayload = pickAllowedFields({ ...req.body, ...payload }, allowedCreateFields);
      if (!isAdmin) {
        if (createPayload.status && createPayload.status !== 'active') {
          return res.status(403).json({
            success: false,
            message: 'Only admin can set non-active status on creation'
          });
        }
        if (createPayload.verification_status && createPayload.verification_status !== 'pending') {
          return res.status(403).json({
            success: false,
            message: 'Only admin can set non-pending verification status on creation'
          });
        }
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
          where: { job_posting_id, employee_id, application_status: 'signed' },
          transaction,
          lock: transaction.LOCK.UPDATE
        });

        const problem = contractProblem({ job, employer: employerParty, employee: employeeParty, application });
        if (problem) throw new ContractRefusedError(problem);

        if (application.contract_snapshot) {
          createPayload.contract_snapshot = application.contract_snapshot;
        }
        createPayload.signed_offer_id = application.signed_offer_id;
        const created = await DeployedContract.create(createPayload, { transaction });
        await application.update({ application_status: 'deployed' }, { transaction });
        return created;
      });

      const jobTitleForLog = job.title || `Job #${job_posting_id}`;

      await logAction({
        actorType: 'employer',
        actorId: employer_id,
        actorName: null,
        actionType: 'contract_deployed',
        actionDescription: `Contract deployed for "${jobTitleForLog}" — ${deployedContract.contract_address} (${deployedContract.payment_amount} ${deployedContract.payment_currency || 'USDC'})`,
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
      console.error('Error creating deployed contract:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating deployed contract',
        error: error.message
      });
    }
  }

  // Get deployed contracts for an employer (optionally filtered by status)
  static async getDeployedContractsByEmployer(req, res) {
    try {
      const { employer_id, status } = req.query;

      const isAdmin = isAdminRequest(req);
      let effectiveEmployerId = employer_id;

      if (!isAdmin) {
        const employer = await resolveEmployer(req);
        if (!employer) {
          return res.status(403).json({
            success: false,
            message: 'Employer account not found. Please ensure your wallet is connected.'
          });
        }
        effectiveEmployerId = String(employer.id);
        if (employer_id && String(employer_id) !== String(employer.id)) {
          return res.status(403).json({
            success: false,
            message: 'You do not have permission to access these contracts'
          });
        }
      }

      if (!effectiveEmployerId) {
        return res.status(400).json({
          success: false,
          message: 'employer_id is required'
        });
      }

      const whereClause = { employer_id: effectiveEmployerId };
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
      const { employee_id } = req.params;
      const { status } = req.query;

      const isAdmin = isAdminRequest(req);
      let effectiveEmployeeId = employee_id;

      if (!isAdmin) {
        const employee = await resolveEmployee(req);
        if (!employee) {
          return res.status(403).json({
            success: false,
            message: 'Employee account not found. Please ensure your wallet is connected.'
          });
        }
        effectiveEmployeeId = String(employee.id);
        if (employee_id && String(employee_id) !== String(employee.id)) {
          return res.status(403).json({
            success: false,
            message: 'You do not have permission to access these contracts'
          });
        }
      }

      const whereClause = { employee_id: effectiveEmployeeId };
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
        data: deployedContracts.map(workerView),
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
  static async getDeployedContractById(req, res) {
    try {
      const { id } = req.params;

      const deployedContract = await DeployedContract.findByPk(id, {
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

      if (!deployedContract) {
        return res.status(404).json({
          success: false,
          message: 'Deployed contract not found'
        });
      }

      // Authorize off the verified identity: resolve the caller's own employer/
      // employee record and compare by id against the contract's parties.
      const isAdmin = isAdminRequest(req);
      const [callerEmployer, callerEmployee] = await Promise.all([resolveEmployer(req), resolveEmployee(req)]);
      const isEmployerParty = callerEmployer && String(deployedContract.employer_id) === String(callerEmployer.id);
      const isEmployeeParty = callerEmployee && String(deployedContract.employee_id) === String(callerEmployee.id);

      if (!isAdmin && !isEmployerParty && !isEmployeeParty) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to access this contract'
        });
      }

      // The employer (and an admin) see the contract whole; the worker does not see
      // what the employer pays its recruiter.
      res.status(200).json({
        success: true,
        data: (isAdmin || isEmployerParty) ? deployedContract : workerView(deployedContract)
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
  // (complete-with-payment aside), because a terminal status has side effects: the worker's
  // application is closed so they can re-apply, and the job posting's status moves on. The
  // generic PUT used to write status too and skipped both, which left workers locked out of
  // a job after a mediator resolved their dispute (#166).
  // Authorization: Admin, employer, employee, or assigned mediator (with role-based status restrictions)
  static async updateDeployedContractStatus(req, res) {
    try {
      const { id } = req.params;
      const { status } = req.body;

      if (!status) {
        return res.status(400).json({
          success: false,
          message: 'status is required'
        });
      }

      // Fetch contract with related employee and employer records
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

      // Authorize off the verified identity: resolve the caller's own records
      // (all by auth_subject) and compare by
      // id against the contract's parties.
      const isAdmin = isAdminRequest(req);
      const [callerEmployer, callerEmployee, callerMediator] = await Promise.all([
        resolveEmployer(req),
        resolveEmployee(req),
        resolveMediator(req)
      ]);
      const isEmployer = callerEmployer && String(deployedContract.employer_id) === String(callerEmployer.id);
      const isEmployee = callerEmployee && String(deployedContract.employee_id) === String(callerEmployee.id);
      const isMediator = callerMediator && deployedContract.mediator_id && String(deployedContract.mediator_id) === String(callerMediator.id);

      if (!isAdmin && !isEmployer && !isEmployee && !isMediator) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to modify this contract'
        });
      }

      // Validate status transitions based on role
      // Admin: can update to any status
      // Mediator: can resolve a disputed contract to 'completed' or 'terminated'
      // Employer: can update to 'completed', 'disputed'
      // Employee: can update to 'disputed'
      const mediatorAllowedStatuses = ['completed', 'terminated'];
      const employerAllowedStatuses = ['completed', 'disputed'];
      const employeeAllowedStatuses = ['disputed'];

      // A mediator acting as mediator is resolving a dispute; one who is also a party is
      // held to that party's limits instead.
      const isResolving = !isAdmin && isMediator && !isEmployer && !isEmployee;

      if (!isAdmin) {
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
        actorType: isEmployer ? 'employer' : isEmployee ? 'employee' : isResolving ? 'mediator' : 'admin',
        actorId: isEmployer ? deployedContract.employer_id : isEmployee ? deployedContract.employee_id : isResolving ? callerMediator.id : null,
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
      if (TERMINAL_CONTRACT_STATUSES.includes(status)) {
        await JobApplication.update(
          { application_status: 'completed' },
          {
            where: {
              job_posting_id: deployedContract.job_posting_id,
              employee_id: deployedContract.employee_id,
              application_status: { [Op.notIn]: ['completed', 'declined', 'rejected'] },
            },
          }
        );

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
      const { mediatorId } = req.params;

      // Authorize off the verified identity: match the mediator by auth_subject.
      if (!isAdminRequest(req)) {
        const mediator = await resolveMediator(req);
        if (!mediator || String(mediator.id) !== String(mediatorId)) {
          return res.status(403).json({
            success: false,
            message: 'Access denied for this mediator'
          });
        }
      }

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

  // Update a deployed contract (general update): admin corrections only. Status is not
  // writable here — it goes through PATCH /:id/status, which owns the transition and its
  // side effects (#166).
  // Authorization: Admin, employer, employee, or assigned mediator
  static async updateDeployedContract(req, res) {
    try {
      const { id } = req.params;
      const updates = req.body;

      // Reject attempts to modify identity fields — these are set at creation and must never change
      const IMMUTABLE_FIELDS = ['contract_address', 'employer_id', 'employee_id', 'job_posting_id', 'payment_amount'];
      const attempted = IMMUTABLE_FIELDS.filter(f => f in updates);
      if (attempted.length > 0) {
        return res.status(400).json({
          success: false,
          message: `The following fields cannot be modified: ${attempted.join(', ')}`
        });
      }

      if ('status' in updates) {
        return res.status(400).json({
          success: false,
          message: 'Contract status is set through PATCH /api/deployed-contracts/:id/status'
        });
      }

      // Fetch contract with related employee, employer, and mediator records
      const deployedContract = await DeployedContract.findByPk(id, {
        include: [
          { model: Employee, as: 'employee', attributes: PARTY_EMPLOYEE_FIELDS },
          { model: Employer, as: 'employer', attributes: PARTY_EMPLOYER_FIELDS },
          { model: Mediator, as: 'mediator', attributes: MEDIATOR_FIELDS }
        ]
      });

      if (!deployedContract) {
        return res.status(404).json({
          success: false,
          message: 'Deployed contract not found'
        });
      }

      // Authorize off the verified identity: resolve the caller's own records
      // (all by auth_subject) and compare by
      // id against the contract's parties.
      const isAdmin = isAdminRequest(req);
      const [callerEmployer, callerEmployee, callerMediator] = await Promise.all([
        resolveEmployer(req),
        resolveEmployee(req),
        resolveMediator(req)
      ]);
      const isEmployer = callerEmployer && String(deployedContract.employer_id) === String(callerEmployer.id);
      const isEmployee = callerEmployee && String(deployedContract.employee_id) === String(callerEmployee.id);
      const isMediator = callerMediator && deployedContract.mediator_id && String(deployedContract.mediator_id) === String(callerMediator.id);

      if (!isAdmin && !isEmployer && !isEmployee && !isMediator) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to modify this contract'
        });
      }

      // Parties have nothing left to write here: status moved to PATCH /:id/status, and
      // verification_status is now set by the server when a mediator resolves a dispute.
      // Left writable, it would let either party mark their own contract verified.
      const baseUpdateFields = [];

      // Fields admins can update for corrections
      const adminUpdateFields = [
        ...baseUpdateFields,
        'verification_status',
        'payment_amount',
        'started_at',
        'expected_end_date',
        'actual_end_date',
        'last_payment_date',
        'next_payment_date',
        'total_paid'
      ];

      const allowedUpdateFields = isAdmin ? adminUpdateFields : baseUpdateFields;
      const filteredUpdates = pickAllowedFields(updates, allowedUpdateFields);

      if (Object.keys(filteredUpdates).length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No updatable fields provided'
        });
      }

      await deployedContract.update(filteredUpdates);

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

  // Complete contract and record payment atomically
  // This ensures both the contract status update and payment record are created together
  static async completeContractWithPayment(req, res) {
    const transaction = await sequelize.transaction();

    try {
      const { id } = req.params;
      const { tx_hash, amount, currency, from_address, to_address, block_number } = req.body;

      if (!tx_hash) {
        await transaction.rollback();
        return res.status(400).json({
          success: false,
          message: 'tx_hash is required to record payment'
        });
      }

      // Fetch contract with related records
      const deployedContract = await DeployedContract.findByPk(id, {
        include: [
          { model: Employee, as: 'employee', attributes: PARTY_EMPLOYEE_FIELDS },
          { model: Employer, as: 'employer', attributes: PARTY_EMPLOYER_FIELDS }
        ],
        transaction
      });

      if (!deployedContract) {
        await transaction.rollback();
        return res.status(404).json({
          success: false,
          message: 'Deployed contract not found'
        });
      }

      // Authorize off the verified identity. Pass the open transaction: without it this
      // lookup takes a SECOND pool connection while the transaction holds the first, so
      // N concurrent completions need 2N connections against a pool of 10 — they deadlock
      // and stall until the 30s acquire timeout.
      const isAdmin = isAdminRequest(req);
      const callerEmployer = await resolveEmployer(req, { transaction });
      const isEmployer = callerEmployer && String(deployedContract.employer_id) === String(callerEmployer.id);

      if (!isAdmin && !isEmployer) {
        await transaction.rollback();
        return res.status(403).json({
          success: false,
          message: 'Only the employer or admin can complete a contract'
        });
      }

      // Prevent completing already completed contracts
      if (deployedContract.status === 'completed') {
        await transaction.rollback();
        return res.status(400).json({
          success: false,
          message: 'Contract is already completed'
        });
      }

      // Check if payment transaction already exists (idempotency)
      const existingPayment = await PaymentTransaction.findOne({
        where: { tx_hash },
        transaction
      });

      if (existingPayment) {
        await transaction.rollback();
        return res.status(200).json({
          success: true,
          message: 'Payment already recorded',
          data: {
            contract: deployedContract,
            payment: existingPayment
          }
        });
      }

      // Update contract status to completed
      await deployedContract.update({
        status: 'completed',
        verification_status: 'verified'
      }, { transaction });

      // Mark the application as completed so the worker can re-apply for remaining positions
      await JobApplication.update(
        { application_status: 'completed' },
        {
          where: {
            job_posting_id: deployedContract.job_posting_id,
            employee_id: deployedContract.employee_id,
          },
          transaction
        }
      );

      // Create payment transaction record
      const paymentTransaction = await PaymentTransaction.create({
        deployed_contract_id: deployedContract.id,
        amount: amount || deployedContract.payment_amount,
        currency: currency || deployedContract.payment_currency || 'USDC',
        payment_type: 'final',
        status: 'completed',
        tx_hash,
        from_address,
        to_address,
        block_number,
        processed_at: new Date()
      }, { transaction });

      // Commit the transaction
      await transaction.commit();

      const jobPostingForLog = await JobPosting.findByPk(deployedContract.job_posting_id, { attributes: ['title'] });
      const jobTitleForLog = jobPostingForLog?.title || `Job #${deployedContract.job_posting_id}`;

      await logAction({
        actorType: 'employer',
        actorId: deployedContract.employer_id,
        actorName: deployedContract.employer?.company_name || null,
        actionType: 'payment_processed',
        actionDescription: `Payment of ${amount || deployedContract.payment_amount} ${currency || deployedContract.payment_currency || 'USDC'} processed for "${jobTitleForLog}" — contract ${deployedContract.contract_address}`,
        entityType: 'payment_transaction',
        entityId: paymentTransaction.id,
        entityIdentifier: jobTitleForLog,
        newValue: {
          amount: amount || deployedContract.payment_amount,
          currency: currency || deployedContract.payment_currency || 'USDC',
          tx_hash,
          status: 'completed',
        },
        employerId: deployedContract.employer_id,
      });

      // Update job status if all contracts are complete (non-critical, outside transaction)
      await updateJobStatusIfAllContractsComplete(deployedContract.job_posting_id);

      res.status(200).json({
        success: true,
        message: 'Contract completed and payment recorded successfully',
        data: {
          contract: deployedContract,
          payment: paymentTransaction
        }
      });
    } catch (error) {
      await transaction.rollback();
      console.error('Error completing contract with payment:', error);
      res.status(500).json({
        success: false,
        message: 'Error completing contract',
        error: error.message
      });
    }
  }
}

module.exports = DeployedContractController;
