const { DisputeHistory, DeployedContract, Employee, Employer, Mediator, JobPosting } = require('../models');
const { scopeToCaller } = require('../middleware/authorize');

// Reading only. Disputes are recorded from the blockchain by contractDisputeController.
class DisputeHistoryController {
  // Get all disputes for an employer (for compliance view)
  // GET /api/dispute-history/employer — disputes on the calling employer's contracts.
  //
  // The employer id came from the path, and the response includes the worker's name and
  // email, so any authenticated caller could read any employer's dispute history along
  // with the workers involved (#152).
  static async getDisputesByEmployer(req, res) {
    try {
      const scope = await scopeToCaller(req, { allowAdmin: false });
      if (!scope) {
        return res.status(403).json({ success: false, message: 'Employer profile not found' });
      }

      const disputes = await DisputeHistory.findAll({
        include: [
          {
            model: DeployedContract,
            as: 'deployedContract',
            where: scope,
            include: [
              { model: JobPosting, as: 'jobPosting', attributes: ['id', 'title'] }
            ]
          },
          {
            model: Employee,
            as: 'raisedByEmployee',
            attributes: ['id', 'first_name', 'last_name', 'email']
          },
          {
            model: Employer,
            as: 'raisedByEmployer',
            attributes: ['id', 'company_name']
          },
          {
            model: Mediator,
            as: 'mediator',
            attributes: ['id', 'first_name', 'last_name', 'email']
          }
        ],
        order: [['raised_at', 'DESC']]
      });

      res.status(200).json({
        success: true,
        data: disputes,
        count: disputes.length
      });
    } catch (error) {
      console.error('Error fetching disputes:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching disputes',
        error: error.message
      });
    }
  }

  // Get dispute by contract ID
  // Disputes on one contract. The guard proved the caller is a party to it.
  static async getDisputesByContract(req, res) {
    try {
      const contractId = req.resource.id;

      const disputes = await DisputeHistory.findAll({
        where: { deployed_contract_id: contractId },
        include: [
          {
            model: Employee,
            as: 'raisedByEmployee',
            attributes: ['id', 'first_name', 'last_name', 'email']
          },
          {
            model: Employer,
            as: 'raisedByEmployer',
            attributes: ['id', 'company_name']
          },
          {
            model: Mediator,
            as: 'mediator',
            attributes: ['id', 'first_name', 'last_name', 'email']
          }
        ],
        order: [['raised_at', 'DESC']]
      });

      res.status(200).json({
        success: true,
        data: disputes,
        count: disputes.length
      });
    } catch (error) {
      console.error('Error fetching disputes for contract:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching disputes',
        error: error.message
      });
    }
  }
}

module.exports = DisputeHistoryController;
