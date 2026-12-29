const { Employee } = require('../models');
const { resolveEmployee, resolveRole } = require('../services/identityService');

const { pickAllowedFields } = require('../utils/fields');
const { roleProblem, heldRoleFromError } = require('../utils/oneRole');
const { walletProblem, contactUpdates } = require('../utils/verifiedContact');

// Every field a worker may set on their own profile. Excludes id/created_at/updated_at.
// Email, phone and wallet are absent: they are copied from the verified login.
const ALLOWED_UPDATE_FIELDS = [
  'first_name', 'last_name',
  'street_address', 'street_address2', 'country', 'state', 'zip_code', 'city',
  'country_code', 'skills', 'work_experience', 'primary_language', 'availability',
  'bio', 'willing_to_travel'
];

class EmployeeController {
  // Create a new employee
  static async createEmployee(req, res) {
    try {
      // Workers may have an email or a phone alone, so neither is required here.
      const problem = walletProblem(req);
      if (problem) return res.status(problem.status).json({ success: false, message: problem.message });

      const taken = roleProblem(await resolveRole(req), 'employee');
      if (taken) return res.status(taken.status).json({ success: false, message: taken.message });

      // Bind the new record to the verified identity.
      // Allowlist the body. Spreading req.body directly let a client set ANY column:
      // id and any future privileged column were settable here via the body spread.
      // auth_subject is applied after the allowlist and is not in it, so it can only ever
      // come from the verified token.
      const employee = await Employee.create({
        ...pickAllowedFields(req.body, ALLOWED_UPDATE_FIELDS),
        email: req.user?.email || '', // NOT NULL column; blank for a phone-only login
        phone_number: req.user?.phone || null,
        wallet_address: req.user.smartWallet,
        auth_subject: req.authSubject
      });
      res.status(201).json({
        success: true,
        data: employee,
        message: 'Employee created successfully'
      });
    } catch (error) {
      const taken = roleProblem(heldRoleFromError(error), 'employee');
      if (taken) return res.status(taken.status).json({ success: false, message: taken.message });
      if (error.name === 'SequelizeUniqueConstraintError') {
        const message = 'wallet_address' in (error.fields || {})
          ? 'This wallet already belongs to another profile. Contact support so we can connect you to it.'
          : 'You already have a profile on this login. Refresh the page.';
        return res.status(409).json({ success: false, message });
      }
      console.error('Error creating employee:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating employee',
        error: error.message
      });
    }
  }

  // Update employee
  static async updateEmployee(req, res) {
    try {
      const { id } = req.params;

      // Authorize off the verified identity.
      const callingEmployee = await resolveEmployee(req);
      if (!callingEmployee || String(callingEmployee.id) !== String(id)) {
        return res.status(403).json({
          success: false,
          message: 'You do not have permission to update this employee profile'
        });
      }

      const updates = {
        ...pickAllowedFields(req.body, ALLOWED_UPDATE_FIELDS),
        ...contactUpdates(req)
      };

      const [updatedRowsCount, updatedEmployee] = await Employee.update(updates, {
        where: { id },
        returning: true
      });
      
      if (updatedRowsCount === 0) {
        return res.status(404).json({
          success: false,
          message: 'Employee not found'
        });
      }

      res.status(200).json({
        success: true,
        data: updatedEmployee[0],
        message: 'Employee updated successfully'
      });
    } catch (error) {
      console.error('Error updating employee:', error);
      res.status(500).json({
        success: false,
        message: 'Error updating employee',
        error: error.message
      });
    }
  }

}

module.exports = EmployeeController;
