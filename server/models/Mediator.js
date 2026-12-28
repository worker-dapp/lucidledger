module.exports = (sequelize, DataTypes) => {
  const Mediator = sequelize.define('Mediator', {
    id: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      autoIncrement: true
    },
    // The verified login (JWT `sub`), bound when an invitation is accepted. Identity;
    // email and phone are contact details.
    auth_subject: {
      type: DataTypes.STRING(255),
      allowNull: true,
      unique: true
    },
    email: {
      type: DataTypes.STRING(255),
      allowNull: false,
      unique: true
    },
    phone_number: {
      type: DataTypes.STRING(30),
      allowNull: true
    },
    first_name: {
      type: DataTypes.STRING(100),
      allowNull: true
    },
    last_name: {
      type: DataTypes.STRING(100),
      allowNull: true
    },
    wallet_address: {
      type: DataTypes.STRING(100),
      allowNull: true
    },
    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'invited'
    },
    invited_email: {
      type: DataTypes.STRING(255),
      allowNull: true
    },
    invitation_token_hash: {
      type: DataTypes.STRING(64),
      allowNull: true,
      unique: true
    },
    invitation_expires_at: {
      type: DataTypes.DATE,
      allowNull: true
    }
  }, {
    tableName: 'mediators',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at'
  });

  return Mediator;
};
