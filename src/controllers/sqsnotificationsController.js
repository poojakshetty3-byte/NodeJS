import AWS from 'aws-sdk';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import csv from 'csv-parser';

// AWS setup
const sqs = new AWS.SQS({ region: process.env.AWS_REGION });
const s3 = new S3Client({ region: process.env.AWS_REGION });
const queueUrl = process.env.SQS_QUEUE_URL;

// Continuously poll SQS for new messages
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
          const s3Event = JSON.parse(JSON.parse(message.Body).Message);
          const bucket = s3Event.bucket.name;
          const key = s3Event.object.key;

          console.log(`New file uploaded: ${key}`);
          await processFile(bucket, key);

          // Delete message after processing
          await sqs.deleteMessage({
            QueueUrl: queueUrl,
            ReceiptHandle: message.ReceiptHandle,
          }).promise();
        } catch (err) {
          console.error('Error processing message:', err);
          // optionally move to dead-letter queue
        }
      }
    }
  } catch (err) {
    console.error('Error polling SQS:', err);
  }

  pollQueue(); // keep polling
}

// Stream S3 file and process row by row
async function processFile(bucket, key) {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  const s3Object = await s3.send(command);

  s3Object.Body
    .pipe(csv())
    .on('data', (row) => {
      console.log('Row:', row);
      // Save to DB here
    })
    .on('end', () => console.log(`Finished processing ${key}`))
    .on('error', (err) => console.error(`Error reading ${key}:`, err));
}

// Start polling
pollQueue();
