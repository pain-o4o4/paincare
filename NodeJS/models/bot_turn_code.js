'use strict';
const {
    Model
} = require('sequelize');
module.exports = (sequelize, DataTypes) => {
    class BotTurnCode extends Model {
        static associate(models) {
            BotTurnCode.belongsTo(models.User, { foreignKey: 'userId', as: 'userData' });
        }
    };
    BotTurnCode.init({
        code: {
            type: DataTypes.STRING(96),
            allowNull: false,
            unique: true
        },
        userId: {
            type: DataTypes.INTEGER,
            allowNull: false
        },
        conversationId: {
            type: DataTypes.STRING(128),
            allowNull: true
        },
        expiresAt: {
            type: DataTypes.DATE,
            allowNull: false
        },
        usedAt: {
            type: DataTypes.DATE,
            allowNull: true
        },
        issuedJti: {
            type: DataTypes.STRING(64),
            allowNull: true,
            unique: true
        },
        revokedAt: {
            type: DataTypes.DATE,
            allowNull: true
        }
    }, {
        sequelize,
        modelName: 'BotTurnCode',
        tableName: 'BotTurnCodes'
    });
    return BotTurnCode;
};
