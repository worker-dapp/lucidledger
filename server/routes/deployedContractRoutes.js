const express = require('express');
const DeployedContractController = require('../controllers/deployedContractController');
const ContractDisputeController = require('../controllers/contractDisputeController');
const { DeployedContract } = require('../models');
const { verifyToken, verifyAdmin, requireApprovedEmployer } = require('../middleware/authMiddleware');
const { authorize, declarePolicy } = require('../middleware/authorize');

const router = express.Router();

// A worker's or mediator's own contracts. The id in the address must be the caller's.
router.get('/employee/:employee_id', verifyToken,
  authorize('self', { as: 'employee', paramName: 'employee_id' }),
  DeployedContractController.getDeployedContractsByEmployee);
router.get('/mediator/:mediatorId/disputed', verifyToken,
  authorize('self', { as: 'mediator', paramName: 'mediatorId' }),
  DeployedContractController.getDisputedContractsByMediator);

router.get('/disputed', verifyToken, verifyAdmin, DeployedContractController.getDisputedContractsForAdmin);

// An employer's own contracts. An admin names the employer.
router.get('/', verifyToken, declarePolicy('scopedList'),
  DeployedContractController.getDeployedContractsByEmployer);

// The handler assigns employer_id from the verified caller; the body cannot name an owner.
router.post('/', verifyToken, requireApprovedEmployer, declarePolicy('ownerFromCaller'),
  DeployedContractController.createDeployedContract);

router.patch('/:id/mediator', verifyToken, verifyAdmin, DeployedContractController.assignMediatorToDeployedContract);

// Disputes. No one sets a contract's status directly: these say which transaction to look at, and
// the server records what it finds. Admins can look again, but not raise or resolve.
router.post('/:id/dispute', verifyToken,
  authorize('contractParty', { model: DeployedContract, allowAdmin: false }),
  ContractDisputeController.raiseDispute);
router.post('/:id/resolve', verifyToken,
  authorize('contractParty', { model: DeployedContract, allowAdmin: false }),
  ContractDisputeController.resolveDispute);
router.post('/:id/check-dispute', verifyToken,
  authorize('contractParty', { model: DeployedContract }),
  ContractDisputeController.checkPendingDispute);

router.post('/:id/catch-up', verifyToken,
  authorize('contractParty', { model: DeployedContract }),
  ContractDisputeController.catchUp);

router.post('/:id/check-terms', verifyToken,
  authorize('contractParty', { model: DeployedContract }),
  DeployedContractController.checkContractTerms);

// Paying is the employer's act alone, so this asks who owns the contract, not who is party to it.
router.post('/:id/complete-with-payment', verifyToken,
  authorize('ownedByEmployer', { model: DeployedContract }),
  DeployedContractController.completeContractWithPayment);
router.post('/:id/check-payment', verifyToken,
  authorize('contractParty', { model: DeployedContract }),
  DeployedContractController.checkPendingPayment);

router.get('/:id', verifyToken,
  authorize('contractParty', { model: DeployedContract }),
  DeployedContractController.getDeployedContractById);

module.exports = router;
