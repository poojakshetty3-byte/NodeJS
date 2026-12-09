const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { User } = require("../models");

exports.signup = async (req, res) => {
  const { name, password } = req.body;
  const hash = await bcrypt.hash(password, 10);
  const user = await User.create({ name: username, password: hash });
  res.status(201).json({ id: user.id, name: user.name });
};

exports.login = async (req, res) => {
  console.log("Login request body:", req.body);
  const { username, password } = req.body;
  const user = await User.findOne({ where: { name: username } });
  console.log("Found user:", user);
  if (!user) return res.status(401).json({ message: "Invalid credentials" });
  const isValid = await bcrypt.compare(password, user.password);
  if (!isValid) return res.status(401).json({ message: "Invalid credentials" });
  const accessToken = jwt.sign(
    { id: user.id },
    process.env.ACCESS_TOKEN_SECRET,
    { expiresIn: "30min" },
  );

  const refreshToken = jwt.sign(
    { id: user.id },
    process.env.REFRESH_TOKEN_SECRET,
    { expiresIn: "7d" },
  );

  user.refreshToken = refreshToken;
  await user.save();

  res.json({ accessToken, refreshToken });
};

exports.refreshToken = async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken)
    return res.status(401).json({ message: "No token provided" });
  const user = await User.findOne({ where: { refreshToken } });
  if (!user) return res.sendStatus(403);

  jwt.verify(
    refreshToken,
    process.env.REFRESH_TOKEN_SECRET,
    async (err, decoded) => {
      if (err) return res.sendStatus(403);

      const newAccessToken = jwt.sign(
        { id: decoded.id },
        process.env.ACCESS_TOKEN_SECRET,
        { expiresIn: "30m" },
      );

      const refreshToken = jwt.sign({ id: user.id }, process.env.REFRESH_TOKEN_SECRET, {
        expiresIn: "7d",
      });

      await User.update({ refreshToken }, { where: { id: user.id } });

      res.json({ accessToken: newAccessToken, refreshToken });
    },
  );
};
