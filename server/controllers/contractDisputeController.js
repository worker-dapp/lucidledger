const { DeployedContract, DisputeHistory, PaymentTransaction, JobPosting, Employee, Employer, SignedOffer, sequelize } = require('../models');
const { logAction } = require('./auditLogController');
const { resolveEmployee, resolveMediator } = require('../services/identityService');
const { madeByOurFactory, isSettled } = require('../services/contractCheckService');
const { checkDisputeRaised, checkDisputeResolved } = require('../services/disputeCheckService');
const { closeApplication, updateJobStatusIfAllContractsComplete } = require('../services/contractLifecycle');
const { disputeProblem, resolutionProblem, outcomeOf, notGenuine } = require('../utils/contractRules');
const { signedTerms } = require('../utils/offerMessage');

const MAX_REASON = 2000;
const isTxHash = (value) => typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value);
const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
const refuse = (res, { status, code, message }) => res.status(status).json({ success: false, code, message });
const failed = (res, error, what) => {
  console.error(`Error ${what}:`, error);
  return res.status(500).json({ success: false, message: `Error ${what}`, error: error.message });
};

// The wallets on this contract. The worker's comes from the offer they signed, where there is one.
const partiesOf = async (contract) => {
  const [offer, worker, employer] = await Promise.all([
    contract.signed_offer_id ? SignedOffer.findByPk(contract.signed_offer_id) : null,
    Employee.findByPk(contract.employee_id, { attributes: ['wallet_address'] }),
    Employer.findByPk(contract.employer_id, { attributes: ['wallet_address'] })
  ]);
  return {
    workerWallet: offer ? signedTerms(offer.message).worker : worker?.wallet_address,
    employerWallet: employer?.wallet_address
  };
};

// true, false, or null when we couldn't tell. A finished terms check has already answered this.
const isGenuine = async (contract, employerWallet) => {
  if (notGenuine(contract)) return false;
  if (['matches', 'differs'].includes(contract.terms_check)) return true;
  const ours = await madeByOurFactory({ contractAddress: contract.contract_address, employerWallet });
  return ours === false && !isSettled(contract) ? null : ours;
};

const jobTitle = async (contract) => {
  const job = await JobPosting.findByPk(contract.job_posting_id, { attributes: ['title'] });
  return job?.title || `Job #${contract.job_posting_id}`;
};

// Runs `change` on the locked contract unless `problemFor` its status refuses. The status may have
// moved while we were asking the blockchain.
const changeContract = (id, problemFor, change) => sequelize.transaction(async (transaction) => {
  const contract = await DeployedContract.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  const problem = problemFor(contract.status);
  return problem ? { contract, problem } : { contract, ...(await change(contract, transaction)) };
});

// We couldn't tell. Keep the transaction so anyone on the contract can check again.
const keepWaiting = async (res, id, problemFor, txHash) => {
  const { contract, problem } = await changeContract(id, problemFor, async (locked, transaction) => {
    await locked.update({ pending_dispute_tx: txHash }, { transaction });
  });
  if (problem) return refuse(res, problem);
  return res.status(202).json({
    success: true,
    message: "We couldn't confirm this on the blockchain yet. Please check again in a few minutes.",
    data: { result: 'waiting', contract }
  });
};

// A definite no. Forget the transaction if it was the one we were waiting for.
const notFound = async (res, id, problemFor, txHash, message) => {
  await changeContract(id, problemFor, async (locked, transaction) => {
    if (same(locked.pending_dispute_tx, txHash)) await locked.update({ pending_dispute_tx: null }, { transaction });
  });
  return refuse(res, { status: 409, code: 'NOT_FOUND_ON_CHAIN', message });
};

const recordDispute = async (contractId, { role, reason, frozen }) => {
  const { contract, problem, dispute } = await changeContract(contractId, disputeProblem, async (locked, transaction) => {
    await locked.update({ status: 'disputed', pending_dispute_tx: null }, { transaction });
    return {
      dispute: await DisputeHistory.create({
        deployed_contract_id: contractId,
        raised_by_role: role,
        raised_by_employee_id: role === 'employee' ? locked.employee_id : null,
        raised_by_employer_id: role === 'employer' ? locked.employer_id : null,
        reason,
        raised_at: new Date()
      }, { transaction })
    };
  });
  if (problem) return { contract, problem };

  const title = await jobTitle(contract);
  await logAction({
    actorType: role,
    actorId: role === 'employee' ? contract.employee_id : contract.employer_id,
    actorName: null,
    actionType: 'dispute_created',
    actionDescription: `${frozen ? 'Dispute raised' : 'Contract reported as not genuine'} by ${role} for "${title}": "${reason}"`,
    entityType: 'dispute',
    entityId: dispute.id,
    entityIdentifier: title,
    newValue: { reason, raised_by_role: role, deployed_contract_id: contract.id, money_frozen: frozen },
    employerId: contract.employer_id,
  });
  return { contract, dispute };
};

const settleRaised = async (res, contract, { txHash, tries }) => {
  const { workerWallet, employerWallet } = await partiesOf(contract);
  const genuine = await isGenuine(contract, employerWallet);
  if (genuine === false) {
    return refuse(res, {
      status: 409, code: 'NOT_GENUINE', message: 'This contract does not appear to have been created through Lucid Ledger.'
    });
  }
  const check = await checkDisputeRaised({ contractAddress: contract.contract_address, txHash, tries });
  if (genuine === null || check.result === 'waiting') return keepWaiting(res, contract.id, disputeProblem, txHash);
  if (check.result === 'not_found') {
    return notFound(res, contract.id, disputeProblem, txHash, 'That transaction did not raise a dispute on this contract.');
  }

  // The contract lets only its employer or worker raise one, and says which it was.
  const role = same(check.raisedBy, workerWallet) ? 'employee' : 'employer';
  const outcome = await recordDispute(contract.id, { role, reason: check.reason, frozen: true });
  // The same dispute reported twice is not an error.
  if (outcome.problem && outcome.contract.status !== 'disputed') return refuse(res, outcome.problem);
  return res.status(200).json({ success: true, data: { result: 'disputed', contract: outcome.contract } });
};

const settleResolved = async (res, contract, { txHash, tries }) => {
  const { workerWallet, employerWallet } = await partiesOf(contract);
  const genuine = await isGenuine(contract, employerWallet);
  if (genuine === false) {
    return refuse(res, {
      status: 409,
      code: 'NOT_GENUINE',
      message: 'This contract does not appear to have been created through Lucid Ledger, so its blockchain record cannot be relied on.'
    });
  }
  const check = await checkDisputeResolved({ contractAddress: contract.contract_address, txHash, tries });
  if (genuine === null || check.result === 'waiting') return keepWaiting(res, contract.id, resolutionProblem, txHash);
  if (check.result === 'not_found') {
    return notFound(res, contract.id, resolutionProblem, txHash, 'That transaction did not resolve the dispute on this contract.');
  }

  const { workerAmount, employerAmount, blockNumber } = check;
  const { resolution, ...statuses } = outcomeOf(check);
  const outcome = await changeContract(contract.id, resolutionProblem, async (locked, transaction) => {
    await locked.update({ ...statuses, pending_dispute_tx: null }, { transaction });
    await closeApplication(locked, transaction);
    const payment = (payment_type, amount, to_address) => Number(amount) > 0 && PaymentTransaction.create({
      deployed_contract_id: locked.id,
      amount,
      currency: 'USDC',
      payment_type,
      status: 'completed',
      tx_hash: txHash,
      from_address: locked.contract_address,
      to_address,
      block_number: blockNumber,
      processed_at: new Date()
    }, { transaction });
    await payment('final', workerAmount, workerWallet);
    await payment('refund', employerAmount, employerWallet);

    const dispute = await DisputeHistory.findOne({
      where: { deployed_contract_id: locked.id, resolved_at: null }, order: [['id', 'DESC']], transaction
    });
    await dispute?.update({
      mediator_id: locked.mediator_id,
      resolved_at: new Date(),
      resolution,
      resolution_tx_hash: txHash,
      resolution_notes: `Worker received ${workerAmount} USDC, employer received ${employerAmount} USDC.`
    }, { transaction });
    return { dispute };
  });
  // The other side's check may have recorded it first.
  if (outcome.problem) {
    const recorded = await DisputeHistory.count({ where: { deployed_contract_id: contract.id, resolution_tx_hash: txHash } });
    if (!recorded) return refuse(res, outcome.problem);
  } else {
    const title = await jobTitle(outcome.contract);
    await logAction({
      actorType: 'mediator',
      actorId: outcome.contract.mediator_id,
      actorName: null,
      actionType: 'dispute_resolved',
      actionDescription: `Dispute resolved for "${title}": ${resolution.replace(/_/g, ' ')} — worker ${workerAmount} USDC, employer ${employerAmount} USDC`,
      entityType: 'dispute',
      entityId: outcome.dispute?.id ?? null,
      entityIdentifier: title,
      newValue: { resolution, worker_amount: workerAmount, employer_amount: employerAmount, resolution_tx_hash: txHash },
      employerId: outcome.contract.employer_id,
    });
    await updateJobStatusIfAllContractsComplete(outcome.contract.job_posting_id);
  }
  return res.status(200).json({ success: true, data: { result: 'resolved', contract: outcome.contract, workerAmount, employerAmount } });
};

class ContractDisputeController {
  // Raise a dispute. The browser sends the transaction that froze the money; the reason and who
  // raised it are read from the blockchain.
  //
  // A contract our factory didn't make can't be trusted to freeze anything, so its worker reports
  // it with a reason alone.
  static async raiseDispute(req, res) {
    try {
      const contract = req.resource;
      const { tx_hash, reason } = req.body;

      const mediator = contract.mediator_id && await resolveMediator(req);
      if (mediator && String(mediator.id) === String(contract.mediator_id)) {
        return refuse(res, { status: 403, message: 'Only the worker or employer on this contract can raise a dispute' });
      }
      if (tx_hash !== undefined) {
        if (!isTxHash(tx_hash)) return refuse(res, { status: 400, message: 'A valid tx_hash is required' });
        return await settleRaised(res, contract, { txHash: tx_hash, tries: 3 });
      }

      const worker = await resolveEmployee(req);
      const isWorker = worker && String(worker.id) === String(contract.employee_id);
      const { employerWallet } = await partiesOf(contract);
      if (!isWorker || await isGenuine(contract, employerWallet) !== false) {
        return refuse(res, { status: 400, message: 'A valid tx_hash is required' });
      }
      const text = typeof reason === 'string' ? reason.trim() : '';
      if (!text || text.length > MAX_REASON) {
        return refuse(res, { status: 400, message: `Please describe the problem, in up to ${MAX_REASON} characters.` });
      }
      const outcome = await recordDispute(contract.id, { role: 'employee', reason: text, frozen: false });
      if (outcome.problem) return refuse(res, outcome.problem);
      return res.status(200).json({ success: true, data: { result: 'reported', contract: outcome.contract } });
    } catch (error) {
      return failed(res, error, 'recording dispute');
    }
  }

  // Record the assigned mediator's decision. The amounts are read from the blockchain.
  static async resolveDispute(req, res) {
    try {
      const contract = req.resource;
      const mediator = await resolveMediator(req);
      if (!mediator || contract.mediator_id == null || String(mediator.id) !== String(contract.mediator_id)) {
        return refuse(res, { status: 403, message: 'Only the mediator assigned to this contract can resolve its dispute' });
      }
      if (!isTxHash(req.body.tx_hash)) return refuse(res, { status: 400, message: 'A valid tx_hash is required' });
      return await settleResolved(res, contract, { txHash: req.body.tx_hash, tries: 3 });
    } catch (error) {
      return failed(res, error, 'recording resolution');
    }
  }

  // Look again at a dispute or decision that couldn't be confirmed.
  // The guard proved the caller is the contract's employer, worker or assigned mediator, or an admin.
  static async checkPendingDispute(req, res) {
    try {
      const contract = req.resource;
      const txHash = contract.pending_dispute_tx;
      // The other side may have checked first, while this page was open. Say how it ended.
      if (!txHash) return res.status(200).json({ success: true, data: { result: 'none', contract } });
      return await (contract.status === 'disputed' ? settleResolved : settleRaised)(res, contract, { txHash });
    } catch (error) {
      return failed(res, error, 'checking dispute');
    }
  }
}

module.exports = ContractDisputeController;
