// What a worker signed (#194). Append-only: the database refuses updates and deletes.
module.exports = (sequelize, DataTypes) => sequelize.define('SignedOffer', {
  id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
  job_application_id: { type: DataTypes.BIGINT, allowNull: false },
  job_posting_id: { type: DataTypes.BIGINT, allowNull: false },
  employee_id: { type: DataTypes.BIGINT, allowNull: false },
  message: { type: DataTypes.JSONB, allowNull: false },
  signature: { type: DataTypes.TEXT, allowNull: false },
  signer_address: { type: DataTypes.STRING(42), allowNull: false },
  // What differed from the terms the worker applied on, which they confirmed before signing.
  confirmed_changes: { type: DataTypes.JSONB, allowNull: true },
  signed_at: { type: DataTypes.DATE, allowNull: false }
}, {
  tableName: 'signed_offers',
  timestamps: false
});
