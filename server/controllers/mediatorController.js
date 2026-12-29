const { Op } = require('sequelize');
const { Mediator } = require('../models');
const { resolveMediator, resolveRole } = require('../services/identityService');
const { sendMediatorInvitation } = require('../services/emailService');
const { pickAllowedFields } = require('../utils/fields');
const { contactProblem } = require('../utils/verifiedContact');
const { roleProblem, heldRoleFromError } = require('../utils/oneRole');
const {
  INVITATION_DAYS, hashToken, createInvitationToken, invitationUrl
} = require('../utils/invitationToken');

// How a mediator joins (#176):
//   invited               an admin created an invitation; no login is bound
//   pending_confirmation  someone accepted while logged in; that login is bound
//   active                an admin confirmed the login and wallet
//   inactive              revoked, rejected or deactivated
// Every transition below is one conditional UPDATE, so a link cannot be used twice and an
// admin cannot confirm something that changed after they looked at it.

const SELF_FIELDS = ['id', 'email', 'first_name', 'last_name', 'wallet_address', 'status'];
const ADMIN_FIELDS = [...SELF_FIELDS, 'phone_number', 'invited_email', 'invitation_expires_at', 'created_at'];

const selfView = (mediator) => pickAllowedFields(mediator.get({ plain: true }), SELF_FIELDS);
// has_login says whether a login is bound without exposing which one (#150).
const adminView = (mediator) => ({
  ...pickAllowedFields(mediator.get({ plain: true }), ADMIN_FIELDS),
  has_login: !!mediator.auth_subject
});

const cleanName = (value) => (typeof value === 'string' ? value.trim().slice(0, 100) : '');
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const serverError = (res, message, error) => {
  console.error(`${message}:`, error);
  return fail(res, 500, message);
};

const openInvitation = (token) => ({
  invitation_token_hash: hashToken(token),
  status: 'invited',
  invitation_expires_at: { [Op.gt]: new Date() }
});
const INVALID_LINK = 'This invitation link is not valid. It may have expired, been replaced, or already been used.';

// Sends the email if email is configured. The link is returned either way: it is the
// admin's only chance to copy it, since only the token's hash is stored.
const deliver = async (mediator, token) => {
  const url = invitationUrl(token);
  const email = await sendMediatorInvitation({
    to: mediator.invited_email, firstName: mediator.first_name, url, days: INVITATION_DAYS
  });
  return { url, email_sent: email.sent, email_failed: email.reason === 'failed' };
};

class MediatorController {
  // Get all mediators (admin only)
  static async getAllMediators(req, res) {
    try {
      const mediators = await Mediator.findAll({ order: [['created_at', 'DESC']] });
      res.status(200).json({ success: true, data: mediators.map(adminView), count: mediators.length });
    } catch (error) {
      serverError(res, 'Error fetching mediators', error);
    }
  }

  // Invite a new mediator (admin only)
  static async inviteMediator(req, res) {
    try {
      const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+$/.test(email)) return fail(res, 400, 'A valid email is required');

      const { token, hash, expiresAt } = createInvitationToken();
      const mediator = await Mediator.create({
        email,
        invited_email: email,
        first_name: cleanName(req.body.first_name) || null,
        last_name: cleanName(req.body.last_name) || null,
        status: 'invited',
        invitation_token_hash: hash,
        invitation_expires_at: expiresAt
      });
      const invitation = await deliver(mediator, token);
      res.status(201).json({ success: true, data: adminView(mediator), invitation });
    } catch (error) {
      if (error.name === 'SequelizeUniqueConstraintError') {
        return fail(res, 409, 'A mediator with this email already exists. Use "New invitation" on their entry instead.');
      }
      serverError(res, 'Error inviting mediator', error);
    }
  }

  // Send a fresh invitation for an existing entry (admin only). Replaces any earlier link
  // and unbinds the old login, so this is also how a mediator moves to a new login or
  // wallet: they accept again and an admin confirms again.
  static async reinviteMediator(req, res) {
    try {
      const { token, hash, expiresAt } = createInvitationToken();
      const [count, rows] = await Mediator.update({
        status: 'invited',
        auth_subject: null,
        wallet_address: null,
        phone_number: null,
        invited_email: Mediator.sequelize.col('email'),
        invitation_token_hash: hash,
        invitation_expires_at: expiresAt
      }, { where: { id: req.params.id, status: ['invited', 'inactive'] }, returning: true });
      if (!count) return fail(res, 409, 'Only an invited or inactive mediator can be sent a new invitation');

      const invitation = await deliver(rows[0], token);
      res.status(200).json({ success: true, data: adminView(rows[0]), invitation });
    } catch (error) {
      serverError(res, 'Error sending invitation', error);
    }
  }

  // Revoke an open invitation, or reject an accepted one (admin only). The email goes back
  // to the invited address, so a later invitation is not sent to whoever was rejected.
  static async revokeInvitation(req, res) {
    try {
      const { sequelize } = Mediator;
      const [count, rows] = await Mediator.update({
        status: 'inactive',
        email: sequelize.fn('COALESCE', sequelize.col('invited_email'), sequelize.col('email')),
        auth_subject: null,
        wallet_address: null,
        phone_number: null,
        invitation_token_hash: null,
        invitation_expires_at: null
      }, { where: { id: req.params.id, status: ['invited', 'pending_confirmation'] }, returning: true });
      if (!count) return fail(res, 409, 'There is no open invitation to revoke');
      res.status(200).json({ success: true, data: adminView(rows[0]) });
    } catch (error) {
      if (error.name === 'SequelizeUniqueConstraintError') {
        return fail(res, 409, 'The invited email now belongs to another mediator entry. Delete this entry instead.');
      }
      serverError(res, 'Error revoking invitation', error);
    }
  }

  // Confirm the login and wallet that accepted (admin only). The admin sends back the
  // wallet they were shown; a mismatch means the entry changed since, so nothing happens.
  static async confirmMediator(req, res) {
    try {
      const { wallet_address } = req.body;
      if (typeof wallet_address !== 'string' || !wallet_address) {
        return fail(res, 400, 'The wallet address being confirmed is required');
      }
      const [count, rows] = await Mediator.update({ status: 'active' }, {
        where: { id: req.params.id, status: 'pending_confirmation', wallet_address },
        returning: true
      });
      if (!count) return fail(res, 409, 'This mediator changed since you loaded the page. Refresh and check again.');
      res.status(200).json({ success: true, data: adminView(rows[0]) });
    } catch (error) {
      serverError(res, 'Error confirming mediator', error);
    }
  }

  // Edit a name, deactivate, or reactivate (admin only). Email, phone and wallet are not
  // editable: they come from the mediator's own verified login.
  static async updateMediator(req, res) {
    try {
      const updates = pickAllowedFields(req.body, ['first_name', 'last_name', 'status']);
      if (Object.keys(updates).length === 0) return fail(res, 400, 'No valid fields provided for update');

      const where = { id: req.params.id };
      if ('status' in updates) {
        // Reactivation needs a bound login. Revoking or rejecting clears it, so an
        // inactive entry that still has one was confirmed by an admin before.
        if (updates.status === 'active') {
          Object.assign(where, { status: 'inactive', auth_subject: { [Op.ne]: null } });
        } else if (updates.status === 'inactive') {
          where.status = 'active';
        } else {
          return fail(res, 400, 'Status can only be set to active or inactive');
        }
      }

      const [count, rows] = await Mediator.update(updates, { where, returning: true });
      if (!count) return fail(res, 409, 'That change is not possible for this mediator. They may need a new invitation.');
      res.status(200).json({ success: true, data: adminView(rows[0]) });
    } catch (error) {
      serverError(res, 'Error updating mediator', error);
    }
  }

  // Delete mediator (admin only)
  static async deleteMediator(req, res) {
    try {
      const count = await Mediator.destroy({ where: { id: req.params.id } });
      if (!count) return fail(res, 404, 'Mediator not found');
      res.status(200).json({ success: true, message: 'Mediator deleted successfully' });
    } catch (error) {
      if (error.name === 'SequelizeForeignKeyConstraintError') {
        return fail(res, 409, 'This mediator is on past contracts and cannot be deleted. Deactivate them instead.');
      }
      serverError(res, 'Error deleting mediator', error);
    }
  }

  // Show an invitation to whoever holds the link, before they accept
  static async getInvitation(req, res) {
    try {
      const mediator = await Mediator.findOne({ where: openInvitation(req.body.token) });
      if (!mediator) return fail(res, 404, INVALID_LINK);
      const { first_name, last_name, invitation_expires_at } = mediator;
      res.status(200).json({ success: true, data: { first_name, last_name, invitation_expires_at } });
    } catch (error) {
      serverError(res, 'Error loading invitation', error);
    }
  }

  // Accept an invitation. Binds the caller's own login; email, phone and wallet are read
  // from that login by verifyToken. Only the token and the name come from the body.
  static async acceptInvitation(req, res) {
    try {
      const { email, phone, smartWallet } = req.user;
      const first_name = cleanName(req.body.first_name);
      const last_name = cleanName(req.body.last_name);

      if (!req.authSubject) return fail(res, 403, 'Unable to verify user identity');
      const problem = contactProblem(req);
      if (problem) return fail(res, problem.status, problem.message);
      if (!smartWallet) {
        return fail(res, 400, 'Your wallet is still being set up. Wait a few seconds and try again.');
      }
      if (!first_name || !last_name) return fail(res, 400, 'First and last name are required');
      const taken = roleProblem(await resolveRole(req), 'mediator');
      if (taken) return fail(res, taken.status, taken.message);

      const [count, rows] = await Mediator.update({
        status: 'pending_confirmation',
        auth_subject: req.authSubject,
        email,
        phone_number: phone,
        wallet_address: smartWallet,
        first_name,
        last_name,
        invitation_token_hash: null,
        invitation_expires_at: null
      }, { where: openInvitation(req.body.token), returning: true });
      if (!count) return fail(res, 404, INVALID_LINK);

      res.status(200).json({ success: true, data: selfView(rows[0]) });
    } catch (error) {
      const taken = roleProblem(heldRoleFromError(error), 'mediator');
      if (taken) return fail(res, taken.status, taken.message);
      if (error.name === 'SequelizeUniqueConstraintError') {
        return fail(res, 409, 'This login or email already belongs to a mediator. Contact support if that is a mistake.');
      }
      serverError(res, 'Error accepting invitation', error);
    }
  }

  // Is the caller an active mediator? Used by the MediatorResolution page. Someone who has
  // accepted but not been confirmed is told so, and gets nothing else.
  static async getMyMediatorProfile(req, res) {
    try {
      const mediator = await resolveMediator(req);
      if (mediator) {
        return res.status(200).json({ success: true, isMediator: true, data: selfView(mediator) });
      }
      const pending = !!req.authSubject && await Mediator.count({
        where: { auth_subject: req.authSubject, status: 'pending_confirmation' }
      }) > 0;
      if (pending) return res.status(200).json({ success: true, isMediator: false, pending: true });
      res.status(404).json({ success: false, isMediator: false, message: 'Not an approved mediator' });
    } catch (error) {
      serverError(res, 'Error checking mediator status', error);
    }
  }
}

MediatorController.selfView = selfView;

module.exports = MediatorController;
