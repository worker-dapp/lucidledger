const { OracleVerification } = require('../models');
const { sequelize } = require('../config/database');

// Read only. Verification records are written by the kiosk scan handlers, on the server;
// no route lets a client create one, because it would be evidence of work written by
// someone with an interest in it.
class OracleVerificationController {
  // Get all oracle verifications for a contract
  // Verifications for one contract. The guard proved the caller is a party to it.
  static async getOracleVerificationsByContract(req, res) {
    try {
      const verifications = await OracleVerification.findAll({
        where: { deployed_contract_id: req.resource.id },
        order: [['created_at', 'DESC']]
      });

      res.status(200).json({
        success: true,
        data: verifications,
        count: verifications.length
      });
    } catch (error) {
      console.error('Error fetching oracle verifications:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching oracle verifications',
        error: error.message
      });
    }
  }

  // Get latest verification per oracle type for a contract
  // Latest verification per oracle type. The guard proved the caller is a party.
  static async getLatestOracleVerifications(req, res) {
    try {
      const contract_id = req.resource.id;

      const latestRows = await sequelize.query(
        `SELECT DISTINCT ON (oracle_type) *
         FROM oracle_verifications
         WHERE deployed_contract_id = :contractId
         ORDER BY oracle_type, created_at DESC`,
        {
          replacements: { contractId: contract_id },
          type: sequelize.QueryTypes.SELECT
        }
      );

      res.status(200).json({
        success: true,
        data: latestRows,
        count: latestRows.length
      });
    } catch (error) {
      console.error('Error fetching latest oracle verifications:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching latest oracle verifications',
        error: error.message
      });
    }
  }
}

module.exports = OracleVerificationController;
