'use strict';
const {
    Model
} = require('sequelize');
module.exports = (sequelize, DataTypes) => {
    class OwlleeSession extends Model {
        static associate(models) {
            OwlleeSession.belongsTo(models.User, { foreignKey: 'userId', as: 'userData' });
        }
    };
    OwlleeSession.init({
        conversationId: {
            type: DataTypes.STRING(128),
            allowNull: false,
            unique: true
        },
        userId: {
            type: DataTypes.INTEGER,
            allowNull: true
        },
        guestSessionId: {
            type: DataTypes.STRING(128),
            allowNull: true
        }
    }, {
        sequelize,
        modelName: 'OwlleeSession',
        tableName: 'OwlleeSessions'
    });
    return OwlleeSession;
};
