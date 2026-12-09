const { DataTypes } = require("sequelize");
const { Task } = require("../models");
const { Notification } = require("../models");

exports.getTasks = async (req, res) => {
  try {
    const tasks = await Task.findAll();
    console.log(process.memoryUsage());
    res.status(200).json(tasks);
  } catch (err) {
    res.status(500).json({
      message: "Failed to fetch details",
      error: err.message,
    });
  }
};

exports.createTask = async (req, res) => {
  try {
    const { title, description, status, completed } = req.body;

    const task = await Task.create({ title, description, status, completed });

    await Notification.findOrCreate({
      where: {
        taskId: task.id,
        type: "EMAIL",
      },
      defaults: {
        status: "PENDING",
      },
    });

    res.status(201).json(task);
  } catch (error) {
    console.error("Error creating task:", error);
    res.status(500).json({ message: "Internal server error" });
  }
};

exports.updateTaskStatus = async (req, res) => {
  try {
    const { taskId } = req.params;
    const { status, completed } = req.body;

    console.log("Updating task status with data:", req.body);

    const task = await Task.findByPk(taskId);
    if (!task) {
      return res.status(404).json({ message: "Task not found" });
    }

    task.status = status !== undefined ? status : task.status;
    task.completed = completed !== undefined ? completed : task.completed;
    console.log("Updated task object:", task);
    await task.save();

    res.json(task);
  } catch (error) {
    console.error("Error updating task status:", error);
    res.status(500).json({ message: "Internal server error" });
  }
};

exports.updateTask = (req, res) => {
  res.send("Update a task");
};

exports.deleteTask = (req, res) => {
  res.send("Delete a task");
};
