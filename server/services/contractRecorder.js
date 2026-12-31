// Records on a contract what the blockchain shows happened to it: a payment, a dispute, a mediator's
// decision or a cancellation. Each returns { status, body } to send to the caller.
const { DeployedContract, DisputeHistory, PaymentTransaction, JobPosting, Employee, Employer, SignedOffer, sequelize } = require('../models');
const { Op } = require('sequelize');
const { logAction } = require('../controllers/auditLogController');
const { madeByOurFactory, isSettled } = require('./contractCheckService');
const { checkPayment } = require('./paymentCheckService');
const { checkDisputeRaised, checkDisputeResolved } = require('./disputeCheckService');
const { findMissed } = require('./missedEventService');
const { closeApplication, updateJobStatusIfAllContractsComplete } = require('./contractLifecycle');
const { FINISHED, paymentProblem, notPaidMessage, disputeProblem, resolutionProblem, outcomeOf, notGenuine } = require('../utils/contractRules');
const { signedTerms } = require('../utils/offerMessage');

const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
const answer = (status, body) => ({ status, body });
const refuse = ({ status, code, message }) => answer(status, { success: false, code, message });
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

const NOTHING_PENDING = { pending_payment_tx: null, pending_dispute_tx: null };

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
const keepWaiting = async (id, problemFor, txHash) => {
  const { contract, problem } = await changeContract(id, problemFor, async (locked, transaction) => {
    await locked.update({ pending_dispute_tx: txHash }, { transaction });
  });
  if (problem) return refuse(problem);
  return answer(202, {
    success: true,
    message: "We couldn't confirm this on the blockchain yet. Please check again in a few minutes.",
    data: { result: 'waiting', contract }
  });
};

// A definite no. Forget the transaction if it was the one we were waiting for.
const notFound = async (id, problemFor, txHash, message) => {
  await changeContract(id, problemFor, async (locked, transaction) => {
    if (same(locked.pending_dispute_tx, txHash)) await locked.update({ pending_dispute_tx: null }, { transaction });
  });
  return refuse({ status: 409, code: 'NOT_FOUND_ON_CHAIN', message });
};

const recordDispute = async (contractId, { role, reason, frozen }) => {
  const { contract, problem, dispute } = await changeContract(contractId, disputeProblem, async (locked, transaction) => {
    await locked.update({ status: 'disputed', ...NOTHING_PENDING }, { transaction });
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

const settleRaised = async (contract, { txHash, tries }) => {
  const { workerWallet, employerWallet } = await partiesOf(contract);
  const genuine = await isGenuine(contract, employerWallet);
  if (genuine === false) {
    return refuse({
      status: 409, code: 'NOT_GENUINE', message: 'This contract does not appear to have been created through Lucid Ledger.'
    });
  }
  const check = await checkDisputeRaised({ contractAddress: contract.contract_address, txHash, tries });
  if (genuine === null || check.result === 'waiting') return keepWaiting(contract.id, disputeProblem, txHash);
  if (check.result === 'not_found') {
    return notFound(contract.id, disputeProblem, txHash, 'That transaction did not raise a dispute on this contract.');
  }

  // The contract lets only its employer or worker raise one, and says which it was.
  const role = same(check.raisedBy, workerWallet) ? 'employee' : 'employer';
  const outcome = await recordDispute(contract.id, { role, reason: check.reason, frozen: true });
  // The same dispute reported twice is not an error.
  if (outcome.problem && outcome.contract.status !== 'disputed') return refuse(outcome.problem);
  return answer(200, { success: true, data: { result: 'disputed', contract: outcome.contract } });
};

const settleResolved = async (contract, { txHash, tries }) => {
  const { workerWallet, employerWallet } = await partiesOf(contract);
  const genuine = await isGenuine(contract, employerWallet);
  if (genuine === false) {
    return refuse({
      status: 409,
      code: 'NOT_GENUINE',
      message: 'This contract does not appear to have been created through Lucid Ledger, so its blockchain record cannot be relied on.'
    });
  }
  const check = await checkDisputeResolved({ contractAddress: contract.contract_address, txHash, tries });
  if (genuine === null || check.result === 'waiting') return keepWaiting(contract.id, resolutionProblem, txHash);
  if (check.result === 'not_found') {
    return notFound(contract.id, resolutionProblem, txHash, 'That transaction did not resolve the dispute on this contract.');
  }

  const { workerAmount, employerAmount, blockNumber } = check;
  const { resolution, ...statuses } = outcomeOf(check);
  const outcome = await changeContract(contract.id, resolutionProblem, async (locked, transaction) => {
    await locked.update({ ...statuses, ...NOTHING_PENDING }, { transaction });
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
    if (!recorded) return refuse(outcome.problem);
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
  return answer(200, { success: true, data: { result: 'resolved', contract: outcome.contract, workerAmount, employerAmount } });
};

// Checks a payment on the blockchain, then records what it found.
//   paid:     the contract is completed and the payment recorded, together
//   waiting:  we couldn't tell, so the contract stays open and either side can check again
//   not paid: the contract stays open
const settlePayment = async (known, { txHash, tries = 1 }) => {
  const { id } = known;
  const alreadyRecorded = () => PaymentTransaction.findOne({
    where: { deployed_contract_id: id, [Op.and]: sequelize.where(sequelize.fn('lower', sequelize.col('tx_hash')), txHash.toLowerCase()) }
  });
  const answerFinished = async (contract, problem) => {
    const payment = contract.status === 'completed' ? await alreadyRecorded() : null;
    return payment
      ? answer(200, { success: true, message: 'Payment already recorded', data: { result: 'paid', contract, payment } })
      : answer(problem.status, { success: false, message: problem.message });
  };

  const early = paymentProblem(known.status);
  if (early) return await answerFinished(known, early);

  const { workerWallet } = await partiesOf(known);
  // Asked before the row is locked, because it can take several seconds.
  const check = await checkPayment({
    contractAddress: known.contract_address,
    workerWallet,
    amount: known.payment_amount,
    txHash,
    tries
  });

  const { contract, problem, payment } = await sequelize.transaction(async (transaction) => {
    const locked = await DeployedContract.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    const late = paymentProblem(locked.status); // it may have changed while we were asking
    if (late) return { contract: locked, problem: late };

    if (check.result !== 'paid') {
      const waiting = check.result === 'waiting';
      if (waiting || same(locked.pending_payment_tx, txHash)) {
        await locked.update({ pending_payment_tx: waiting ? txHash : null }, { transaction });
      }
      return { contract: locked };
    }

    await locked.update({ status: 'completed', verification_status: 'verified', ...NOTHING_PENDING }, { transaction });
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
    return answer(202, {
      success: true,
      message: "We couldn't confirm this payment on the blockchain yet. The contract stays open until we can.",
      data: { result: 'waiting', contract }
    });
  }
  if (check.result === 'not_paid') {
    return answer(409, { success: false, code: 'NOT_PAID', message: notPaidMessage(check.reason) });
  }

  const [job, employer] = await Promise.all([
    JobPosting.findByPk(contract.job_posting_id, { attributes: ['title'] }),
    Employer.findByPk(contract.employer_id, { attributes: ['company_name'] })
  ]);
  const title = job?.title || `Job #${contract.job_posting_id}`;
  await logAction({
    actorType: 'employer',
    actorId: contract.employer_id,
    actorName: employer?.company_name || null,
    actionType: 'payment_processed',
    actionDescription: `Payment of ${payment.amount} USDC processed for "${title}" — contract ${contract.contract_address}`,
    entityType: 'payment_transaction',
    entityId: payment.id,
    entityIdentifier: title,
    newValue: { amount: payment.amount, currency: 'USDC', tx_hash: txHash, status: 'completed' },
    employerId: contract.employer_id,
  });
  await updateJobStatusIfAllContractsComplete(contract.job_posting_id);

  return answer(200, {
    success: true,
    message: 'Contract completed and payment recorded successfully',
    data: { result: 'paid', contract, payment }
  });
};

// The employer took the money back without a dispute. Our app has no way to do this.
const recordCancelled = async (known, { txHash, amount, blockNumber }) => {
  const { employerWallet } = await partiesOf(known);
  const { contract, problem } = await changeContract(known.id, disputeProblem, async (locked, transaction) => {
    await locked.update({
      status: 'refunded', verification_status: 'failed', cancel_tx_hash: txHash, ...NOTHING_PENDING
    }, { transaction });
    await closeApplication(locked, transaction);
    if (Number(amount) > 0) {
      await PaymentTransaction.create({
        deployed_contract_id: locked.id,
        amount,
        currency: 'USDC',
        payment_type: 'refund',
        status: 'completed',
        tx_hash: txHash,
        from_address: locked.contract_address,
        to_address: employerWallet,
        block_number: blockNumber,
        processed_at: new Date()
      }, { transaction });
    }
  });
  if (problem) return refuse(problem);

  const title = await jobTitle(contract);
  await logAction({
    actorType: 'employer',
    actorId: contract.employer_id,
    actorName: null,
    actionType: 'contract_cancelled',
    actionDescription: `Employer cancelled the contract for "${title}" and took back ${amount} USDC`,
    entityType: 'deployed_contract',
    entityId: contract.id,
    entityIdentifier: title,
    newValue: { amount, tx_hash: txHash },
    employerId: contract.employer_id,
  });
  await updateJobStatusIfAllContractsComplete(contract.job_posting_id);
  return answer(200, { success: true, data: { result: 'cancelled', contract } });
};

// Brings an unfinished contract up to date when the blockchain has moved on without us, for example
// because a browser closed before reporting. If we can't tell, nothing changes.
const catchUp = async (contract) => {
  const before = contract.status;
  if (!FINISHED.includes(before)) {
    const missed = await findMissed({ contractAddress: contract.contract_address, status: before });
    const { employerWallet } = await partiesOf(contract);
    // Anyone can write a contract that claims whatever they like, so only ours are believed.
    if (missed.length > 0 && await isGenuine(contract, employerWallet) === true) {
      for (const { event, ...found } of missed) {
        if (event === 'paid') await settlePayment(contract, found);
        if (event === 'disputed') await settleRaised(contract, found);
        if (event === 'resolved') await settleResolved(contract, found);
        if (event === 'cancelled') await recordCancelled(contract, found);
        await contract.reload();
      }
    }
  }
  return answer(200, { success: true, data: { result: contract.status === before ? 'none' : 'updated', contract } });
};

module.exports = { isGenuine, partiesOf, recordDispute, settlePayment, settleRaised, settleResolved, catchUp, refuse };
