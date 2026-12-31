const { resolveEmployee, resolveMediator } = require('../services/identityService');
const { isGenuine, partiesOf, recordDispute, settleRaised, settleResolved, catchUp, refuse } = require('../services/contractRecorder');

const MAX_REASON = 2000;
const isTxHash = (value) => typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value);
const send = (res, { status, body }) => res.status(status).json(body);
const failed = (res, error, what) => {
  console.error(`Error ${what}:`, error);
  return res.status(500).json({ success: false, message: `Error ${what}`, error: error.message });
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
        return send(res, refuse({ status: 403, message: 'Only the worker or employer on this contract can raise a dispute' }));
      }
      if (tx_hash !== undefined) {
        if (!isTxHash(tx_hash)) return send(res, refuse({ status: 400, message: 'A valid tx_hash is required' }));
        return send(res, await settleRaised(contract, { txHash: tx_hash, tries: 3 }));
      }

      const worker = await resolveEmployee(req);
      const isWorker = worker && String(worker.id) === String(contract.employee_id);
      const { employerWallet } = await partiesOf(contract);
      if (!isWorker || await isGenuine(contract, employerWallet) !== false) {
        return send(res, refuse({ status: 400, message: 'A valid tx_hash is required' }));
      }
      const text = typeof reason === 'string' ? reason.trim() : '';
      if (!text || text.length > MAX_REASON) {
        return send(res, refuse({ status: 400, message: `Please describe the problem, in up to ${MAX_REASON} characters.` }));
      }
      const outcome = await recordDispute(contract.id, { role: 'employee', reason: text, frozen: false });
      if (outcome.problem) return send(res, refuse(outcome.problem));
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
        return send(res, refuse({ status: 403, message: 'Only the mediator assigned to this contract can resolve its dispute' }));
      }
      if (!isTxHash(req.body.tx_hash)) return send(res, refuse({ status: 400, message: 'A valid tx_hash is required' }));
      return send(res, await settleResolved(contract, { txHash: req.body.tx_hash, tries: 3 }));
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
      return send(res, await (contract.status === 'disputed' ? settleResolved : settleRaised)(contract, { txHash }));
    } catch (error) {
      return failed(res, error, 'checking dispute');
    }
  }

  // Look for anything that happened to this contract that we never heard about. Pages ask this
  // when they open an unfinished contract. The caller says nothing but which contract.
  static async catchUp(req, res) {
    try {
      return send(res, await catchUp(req.resource));
    } catch (error) {
      return failed(res, error, 'checking contract');
    }
  }
}

module.exports = ContractDisputeController;
