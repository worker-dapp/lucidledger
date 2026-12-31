const express = require('express');
const DeployedContractController = require('../controllers/deployedContractController');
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

// The guard admits any party to the contract; the handler decides which statuses each may set.
// Admins are left out: an outcome comes from the blockchain, never set by hand.
router.patch('/:id/status', verifyToken,
  authorize('contractParty', { model: DeployedContract, allowAdmin: false }),
  DeployedContractController.updateDeployedContractStatus);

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
