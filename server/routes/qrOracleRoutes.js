const express = require('express');
const router = express.Router();
const { verifyToken, requireApprovedEmployer, kioskAuth } = require('../middleware/authMiddleware');
const { authorize, declarePolicy } = require('../middleware/authorize');
const { DeployedContract, KioskDevice } = require('../models');
const QrOracleController = require('../controllers/qrOracleController');

const ownKiosk = () => authorize('ownedByEmployer', { model: KioskDevice });

// Worker: generate a QR token for an active contract
router.post('/qr-tokens', verifyToken,
  declarePolicy('handlerEnforced', { reason: 'only the contract\'s own worker: the contract is looked up by its id and the caller\'s together' }),
  QrOracleController.generateToken);

// Kiosk: submit a scan event (kiosk device token auth, not Privy JWT)
router.post('/presence-events', kioskAuth, authorize('kiosk', { allowAdmin: false }),
  QrOracleController.submitPresenceEvent);

// Clock-in history for a contract, which can include GPS: its employer, its worker, its
// assigned mediator, or an admin.
router.get('/presence-events', verifyToken,
  authorize('contractParty', { model: DeployedContract, paramName: 'contract_id', from: 'query' }),
  QrOracleController.getPresenceEvents);

// Employer: kiosk device management
router.post('/kiosk-devices', verifyToken, requireApprovedEmployer, declarePolicy('ownerFromCaller'),
  QrOracleController.registerKiosk);
router.get('/kiosk-devices', verifyToken, requireApprovedEmployer, declarePolicy('scopedList'),
  QrOracleController.getKiosks);
router.patch('/kiosk-devices/:id/suspend', verifyToken, requireApprovedEmployer, ownKiosk(),
  QrOracleController.suspendKiosk);
router.post('/kiosk-devices/:id/regenerate-token', verifyToken, requireApprovedEmployer, ownKiosk(),
  QrOracleController.regenerateKioskToken);
router.delete('/kiosk-devices/:id', verifyToken, requireApprovedEmployer, ownKiosk(),
  QrOracleController.deleteKiosk);

module.exports = router;
