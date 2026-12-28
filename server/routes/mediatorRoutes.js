const express = require('express');
const MediatorController = require('../controllers/mediatorController');
const { verifyToken, verifyAdmin } = require('../middleware/authMiddleware');
const { declarePolicy } = require('../middleware/authorize');

const router = express.Router();

// Is the caller an approved mediator? Used by MediatorResolution page to verify access
router.get('/me', verifyToken,
  declarePolicy('handlerEnforced', { reason: 'returns only the caller\'s own record, resolved by auth subject' }),
  MediatorController.getMyMediatorProfile);

// Invitation links. POST even for the lookup, so the token travels in the body and not in
// a URL that gets logged.
router.post('/invitation/lookup', verifyToken,
  declarePolicy('handlerEnforced', { reason: 'answers only to the holder of an open invitation token' }),
  MediatorController.getInvitation);
router.post('/invitation/accept', verifyToken,
  declarePolicy('handlerEnforced', { reason: 'needs an open invitation token; binds only the caller\'s own auth subject' }),
  MediatorController.acceptInvitation);

// Admin-only routes for mediator management
router.get('/', verifyToken, verifyAdmin, MediatorController.getAllMediators);
router.post('/', verifyToken, verifyAdmin, MediatorController.inviteMediator);
router.post('/:id/invitation', verifyToken, verifyAdmin, MediatorController.reinviteMediator);
router.delete('/:id/invitation', verifyToken, verifyAdmin, MediatorController.revokeInvitation);
router.post('/:id/confirm', verifyToken, verifyAdmin, MediatorController.confirmMediator);
router.put('/:id', verifyToken, verifyAdmin, MediatorController.updateMediator);
router.delete('/:id', verifyToken, verifyAdmin, MediatorController.deleteMediator);

module.exports = router;
