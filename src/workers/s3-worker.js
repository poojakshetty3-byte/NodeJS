require('dotenv').config();
const AWS = require('aws-sdk');
const csv = require('csv-parser');
const sequelize = require('../db/sequelize');
const s3 = new AWS.S3({ region: process.env.AWS_REGION });
const { QueryTypes } = require('sequelize');


const queryInterface = sequelize.getQueryInterface();


// AWS config
AWS.config.update({
  region: process.env.AWS_REGION,
});

const sqs = new AWS.SQS();

const queueUrl = process.env.SQS_QUEUE_URL;

// Poll SQS continuously
async function pollQueue() {
  try {
    const data = await sqs.receiveMessage({
      QueueUrl: queueUrl,
      MaxNumberOfMessages: 10,
      WaitTimeSeconds: 20,
    }).promise();

    if (data.Messages) {
      for (const message of data.Messages) {
        try {
          const s3Event = JSON.parse(message.Body);
          const record = s3Event.Records[0];

          const bucket = record.s3.bucket.name;
          const key = decodeURIComponent(
            record.s3.object.key.replace(/\+/g, ' ')
          );

          console.log(`New file uploaded: ${key}`);

          await processFile(bucket, key);

          await sqs.deleteMessage({
            QueueUrl: queueUrl,
            ReceiptHandle: message.ReceiptHandle,
          }).promise();
        } catch (err) {
          console.error('Message processing failed:', err);
        }
      }
    }
  } catch (err) {
    console.error('SQS polling error:', err);
  }

  pollQueue(); // keep running
}

// Stream file from S3




async function processFile(bucket, key) {
  const stream = s3.getObject({ Bucket: bucket, Key: key }).createReadStream();

  const rows = [];

  return new Promise((resolve, reject) => {
    stream
      .pipe(csv({ separator: ',', quote: '"' })) // ← important!
      .on('data', (row) => {
        console.log('Row before to batch:', row);

        rows.push({
          title: row.Title?.trim() || null,
          description: row.Description?.trim() || null,
          status: row.Status?.trim() || 'Pending',
          completed: row.Completed?.toUpperCase() === 'TRUE',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        console.log('Row after to batch:', rows);
      })
      .on('end', async () => {
        console.log('Row added to batch:', rows);
        await insertBatch(rows);
        resolve(rows);
      })
      .on('error', reject);
  });
}



async function insertBatch(rows) {
  await queryInterface.bulkInsert('tasks', rows);
}

// Start worker
pollQueue();
