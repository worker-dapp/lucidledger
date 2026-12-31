const express = require('express');
const DisputeHistoryController = require('../controllers/disputeHistoryController');
const { DeployedContract } = require('../models');
const { verifyToken } = require('../middleware/authMiddleware');
const { authorize, declarePolicy } = require('../middleware/authorize');

const router = express.Router();

// Reading only: contractDisputeController records disputes from the blockchain. A dispute has no
// party columns of its own, so these are guarded against its contract (#152, GHSA-9vpg).
router.get('/employer', verifyToken, declarePolicy('scopedList'),
  DisputeHistoryController.getDisputesByEmployer);

router.get('/contract/:contractId', verifyToken,
  authorize('contractParty', { model: DeployedContract, paramName: 'contractId' }),
  DisputeHistoryController.getDisputesByContract);

module.exports = router;
