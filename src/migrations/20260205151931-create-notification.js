"use strict";
/** @type {import('sequelize-cli').Migration} */
// migrations/xxxx-create-notifications.js
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.createTable("Notifications", {
      id: {
        type: Sequelize.INTEGER,
        primaryKey: true,
        autoIncrement: true,
      },
      taskId: {
        type: Sequelize.UUID,
        allowNull: false,
      },

      type: {
        type: Sequelize.ENUM("EMAIL", "PUSH"),
        allowNull: false,
      },

      status: {
        type: Sequelize.ENUM("PENDING", "PROCESSING", "SENT", "FAILED"),
        defaultValue: "PENDING",
      },

      attempts: {
        type: Sequelize.INTEGER,
        defaultValue: 0,
      },

      nextRunAt: {
        type: Sequelize.DATE,
        defaultValue: Sequelize.fn("NOW"),
      },

      lastError: {
        type: Sequelize.TEXT,
      },

      sentAt: {
        type: Sequelize.DATE,
      },

      createdAt: {
        allowNull: false,
        type: Sequelize.DATE,
      },

      updatedAt: {
        allowNull: false,
        type: Sequelize.DATE,
      },
    });

    // 🔑 Idempotency
    await queryInterface.addIndex("Notifications", ["taskId", "type"], {
      unique: true,
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable("Notifications");
  },
};
