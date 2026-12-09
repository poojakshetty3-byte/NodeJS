const express = require('express');
const taskController = require('../controllers/taskController');
const {protect} = require('../middleware/authMiddleware');
const authController = require('../controllers/authController');
const { getUploadUrl } = require('../controllers/filesController');

const router = express.Router();


router.get('/', protect, taskController.getTasks);

router.post('/create', protect, taskController.createTask);

router.put('/:taskId/status', protect, taskController.updateTaskStatus);

router.post('/getUploadUrl', getUploadUrl);

router.post('/login', authController.login);

router.post('/refreshToken', authController.refreshToken);
module.exports = router;