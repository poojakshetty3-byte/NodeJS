require('dotenv').config();
const cors = require('cors');
const express = require('express');
const taskRouter = require('./routes/taskRouter');
const logger = require('./middleware/logger');
const errorMiddleware = require('./middleware/errorMiddleware');
const app = express();
const authRouter = require('./routes/auth.routes');


// app.get('/health', (req, res) => {
//     res.send('Api is running!');
// })
app.use(cors({
  origin: 'http://localhost:4200',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true
}));
app.use(express.json());
app.use('/api/tasks', taskRouter);
app.use('/api/files', taskRouter)
app.use('/api/auth', authRouter);
app.post('/upload', (req, res) => {
  // handle file upload
  res.send('File uploaded successfully');
});
app.use(logger); 
app.use(errorMiddleware);

app.listen(8000, '127.0.0.1', () => {
    console.log('Server is running on port 8000');
});