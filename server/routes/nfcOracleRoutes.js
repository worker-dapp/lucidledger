const express = require('express');
const router = express.Router();
const { verifyToken, requireApprovedEmployer, kioskAuth } = require('../middleware/authMiddleware');
const { NfcBadge } = require('../models');
const { authorize, declarePolicy } = require('../middleware/authorize');
const NfcOracleController = require('../controllers/nfcOracleController');

const ownBadge = () => authorize('ownedByEmployer', { model: NfcBadge });

// Employer: NFC badge management
router.post('/nfc-badges', verifyToken, requireApprovedEmployer, declarePolicy('ownerFromCaller'),
  NfcOracleController.registerBadge);
router.get('/nfc-badges', verifyToken, requireApprovedEmployer, declarePolicy('scopedList'),
  NfcOracleController.listBadges);
router.patch('/nfc-badges/:id/assign', verifyToken, requireApprovedEmployer, ownBadge(),
  NfcOracleController.assignBadge);
router.patch('/nfc-badges/:id/suspend', verifyToken, requireApprovedEmployer, ownBadge(),
  NfcOracleController.suspendBadge);
router.delete('/nfc-badges/:id', verifyToken, requireApprovedEmployer, ownBadge(),
  NfcOracleController.deleteBadge);

// Kiosk: submit an NFC badge scan (kiosk device token auth, not Privy JWT)
router.post('/nfc-scans', kioskAuth, authorize('kiosk', { allowAdmin: false }),
  NfcOracleController.submitNfcScan);

module.exports = router;
