const bcrypt = require("bcryptjs");
const { User, sequelize } = require("../models");

async function seed() {
  try {
    const email = "poojakshetty@gmail.com";

    const existing = await User.findOne({ where: { email } });
    if (existing) {
      console.log("Admin user already exists");
      return;
    }

    await User.create({
      name: "Admin User",
      email,
      password: await bcrypt.hash("password123", 10),
      role: "admin"
    });

    console.log("Admin user created");
  } catch (err) {
    console.error("Seed error:", err);
  } finally {
    await sequelize.close();
    process.exit();
  }
}

seed();
