# File Upload: Design & Implementation

This document explains how file upload works in the **task-management** service: how a file gets from the client into storage, how the signed upload URL is created, how uploaded CSVs become tasks, and why the design scales. It ends with a list of known gaps and recommended fixes.

---

## 1. Overview

The service supports **bulk-importing tasks from a CSV file**. It uses the **direct-to-S3, event-driven** pattern:

1. The client asks the API for a short-lived **presigned S3 URL**.
2. The client uploads the file **straight to Amazon S3** with that URL. The file bytes never pass through the Node.js API.
3. S3 sends an **`ObjectCreated` event** to an **SQS queue**.
4. A separate **background worker** (`src/workers/s3-worker.js`) polls the queue. It streams the CSV from S3, parses it, and bulk-inserts the rows into the MySQL `Tasks` table.

The API only signs URLs, a cheap job. S3 and SQS do the heavy lifting.

---

## 2. Architecture

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (Angular, localhost:4200)
    participant API as Express API (:8000)
    participant S3 as Amazon S3
    participant Q as Amazon SQS
    participant W as s3-worker.js
    participant DB as MySQL (Tasks)

    C->>API: POST /api/files/getUploadUrl { filename, contentType }
    API->>API: Sign PutObject request locally (SigV4, 60s expiry)
    API-->>C: { uploadUrl }
    C->>S3: PUT uploadUrl (file body, Content-Type header)
    S3-->>C: 200 OK
    S3->>Q: s3:ObjectCreated:* event notification
    loop Long polling (20s, up to 10 msgs)
        W->>Q: ReceiveMessage
        Q-->>W: S3 event message(s)
    end
    W->>S3: GetObject (read stream)
    S3-->>W: CSV stream
    W->>W: csv-parser → map rows
    W->>DB: bulkInsert('tasks', rows)
    W->>Q: DeleteMessage (only on success)
```

### Components

| Component | File | Responsibility |
|---|---|---|
| Route mounting | `src/app.js:21-22` | Mounts `taskRouter` on both `/api/tasks` and `/api/files` |
| Upload route | `src/routes/taskRouter.js:16` | `POST /getUploadUrl` → `getUploadUrl` |
| Presign controller | `src/controllers/filesController.js` | Builds and signs the S3 `PutObject` URL |
| Worker | `src/workers/s3-worker.js` | Polls SQS, streams and parses the CSV, inserts into the DB |
| Task model | `src/models/task.js` | Target table: `title`, `description`, `status`, `completed` |
| Prototype (unused) | `src/controllers/sqsnotificationsController.js` | An earlier SNS-based draft; nothing loads it |

### Libraries

| Package | Used for |
|---|---|
| `@aws-sdk/client-s3` (v3) | `S3Client`, `PutObjectCommand` |
| `@aws-sdk/s3-request-presigner` (v3) | `getSignedUrl` |
| `aws-sdk` (v2) | S3 `getObject` stream and SQS client in the worker |
| `csv-parser` | Streaming CSV parsing |
| `sequelize` + `mysql2` | Bulk inserting into MySQL |

---

## 3. Step-by-step flow

### Step 1: Client requests an upload URL

The endpoint answers on both paths, because the same router is mounted twice (`src/app.js:21-22`):

```
POST /api/files/getUploadUrl
POST /api/tasks/getUploadUrl
Content-Type: application/json

{
  "filename": "tasks-import.csv",
  "contentType": "text/csv"
}
```

Response:

```json
{
  "uploadUrl": "https://<bucket>.s3.<region>.amazonaws.com/tasks-import.csv?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=...&X-Amz-Date=...&X-Amz-Expires=60&X-Amz-SignedHeaders=host&X-Amz-Signature=..."
}
```

### Step 2: API signs the URL (`src/controllers/filesController.js`)

```js
// filesController.js:4-10 — one S3 client per process, reused across requests
const s3 = new S3Client({
  region: process.env.AWS_REGION, // MUST match bucket region
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

// filesController.js:14-25
const { filename, contentType } = req.body;

const command = new PutObjectCommand({
  Bucket: process.env.AWS_S3_BUCKET_NAME,
  Key: filename,
  ContentType: contentType,
});

const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 60 });
res.json({ uploadUrl });
```

If signing fails, the client gets `500 { "message": "Failed to generate upload URL" }` (`filesController.js:26-29`).

### Step 3: Client uploads directly to S3

```js
await fetch(uploadUrl, {
  method: 'PUT',
  headers: { 'Content-Type': 'text/csv' }, // must equal the contentType sent in step 1
  body: file,
});
```

Or with curl:

```bash
curl -X PUT -H "Content-Type: text/csv" --upload-file tasks-import.csv "<uploadUrl>"
```

### Step 4: S3 → SQS notification

When the object is written, S3 sends an `s3:ObjectCreated:*` event to the SQS queue in `SQS_QUEUE_URL`. You configure this on the bucket in AWS; see [Section 7](#7-configuration--aws-setup).

### Step 5: Worker processes the file (`src/workers/s3-worker.js`)

See [Section 5](#5-background-worker--csv-processing).

---

## 4. How the signed URL is created

### 4.1 What a presigned URL is

A presigned URL is an ordinary S3 URL with an **AWS Signature Version 4 (SigV4)** signature in its query string. It lets someone with no AWS credentials, such as a browser, do **one specific operation** (here, `PUT` of one specific key) **for a limited time**.

### 4.2 How `getSignedUrl` builds it

`getSignedUrl(s3, command, { expiresIn: 60 })` from `@aws-sdk/s3-request-presigner`:

1. **Builds the request** that `PutObjectCommand` would send: method `PUT`, host `<bucket>.s3.<region>.amazonaws.com`, path `/<Key>`.
2. **Builds a canonical request** from the method, URI, sorted query parameters, signed headers and payload marker. The payload is `UNSIGNED-PAYLOAD`, because the file content isn't known yet.
3. **Builds a "string to sign"** from the algorithm (`AWS4-HMAC-SHA256`), the timestamp, the credential scope (`<date>/<region>/s3/aws4_request`) and a SHA-256 hash of the canonical request.
4. **Derives a signing key** from the secret access key through a chain of HMAC-SHA256 steps over date, region, service and `aws4_request`.
5. **Signs** the string to sign with that key.
6. **Adds the result as query parameters:**

| Query param | Meaning |
|---|---|
| `X-Amz-Algorithm` | `AWS4-HMAC-SHA256` |
| `X-Amz-Credential` | Access key ID + scope (date/region/service) |
| `X-Amz-Date` | Signing timestamp |
| `X-Amz-Expires` | Lifetime in seconds: **60** |
| `X-Amz-SignedHeaders` | Headers that are part of the signature |
| `X-Amz-Signature` | The HMAC signature |

### 4.3 Key properties

- **Signed entirely offline.** Signing is local CPU work (a few HMACs) and makes **no network call to AWS**, so it takes well under a millisecond.
- **The secret never leaves the server.** The URL contains only the access key ID and the signature.
- **S3 does the checking.** When the `PUT` arrives, S3 recomputes the signature. If the method, key, signed headers or expiry don't match, it rejects the request with `403`.
- **Short-lived.** `expiresIn: 60` means the upload has to **start** within 60 seconds. An upload already in progress isn't cut off.
- **Content-Type is signed in.** `ContentType` is part of the command, so the client **must send the same `Content-Type` header** on the PUT. Otherwise S3 returns `SignatureDoesNotMatch`.
- **Single operation, single key.** The URL can only `PUT` to the exact `Key` it was signed for.
- **It is a presigned PUT, not a presigned POST.** A presigned PUT can't enforce a file size limit; see [Section 8](#8-known-limitations--recommended-improvements).

---

## 5. Background worker & CSV processing

Run it as its own process:

```bash
node src/workers/s3-worker.js
```

(There is no npm script for it yet.)

### 5.1 Polling SQS (`s3-worker.js:22-59`)

```js
const data = await sqs.receiveMessage({
  QueueUrl: queueUrl,
  MaxNumberOfMessages: 10, // batch up to 10 messages per call
  WaitTimeSeconds: 20,     // long polling
}).promise();
```

- **Long polling** (`WaitTimeSeconds: 20`): the call waits up to 20 s for messages instead of returning empty straight away. This cuts empty receives, API cost and CPU use.
- **Batching** (`MaxNumberOfMessages: 10`): up to 10 uploads are fetched per round trip.
- After each batch, `pollQueue()` calls itself again, so the loop runs forever.

### 5.2 Parsing the S3 event (`s3-worker.js:33-39`)

```js
const s3Event = JSON.parse(message.Body);
const record  = s3Event.Records[0];
const bucket  = record.s3.bucket.name;
const key     = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
```

S3 URL-encodes object keys in event payloads and encodes spaces as `+`, so the key is decoded before it is used.

### 5.3 Streaming and mapping the CSV (`s3-worker.js:66-94`)

```js
const stream = s3.getObject({ Bucket: bucket, Key: key }).createReadStream();

stream
  .pipe(csv({ separator: ',', quote: '"' }))
  .on('data', (row) => {
    rows.push({
      title:       row.Title?.trim() || null,
      description: row.Description?.trim() || null,
      status:      row.Status?.trim() || 'Pending',
      completed:   row.Completed?.toUpperCase() === 'TRUE',
      createdAt:   new Date(),
      updatedAt:   new Date(),
    });
  })
  .on('end', async () => { await insertBatch(rows); resolve(rows); })
  .on('error', reject);
```

**Expected CSV format:**

```csv
Title,Description,Status,Completed
Write docs,Document the upload flow,In Progress,FALSE
Deploy worker,Run s3-worker on ECS,Pending,TRUE
```

| CSV column | DB column | Default / rule |
|---|---|---|
| `Title` | `title` | Trimmed; `null` if empty |
| `Description` | `description` | Trimmed; `null` if empty |
| `Status` | `status` | Trimmed; `'Pending'` if empty |
| `Completed` | `completed` | `true` only when the value is `TRUE` (case-insensitive) |

### 5.4 Inserting and acknowledging (`s3-worker.js:45-48, 98-100`)

```js
await queryInterface.bulkInsert('tasks', rows); // one multi-row INSERT

await sqs.deleteMessage({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle }).promise();
```

**The message is deleted only after the insert succeeds.** If processing throws, the error is logged (`s3-worker.js:49-51`) and the message stays on the queue. When its **visibility timeout** runs out, SQS makes it visible again and the file is retried. This gives **at-least-once** processing.

---

## 6. Why this design scales

| Concern | How the design handles it |
|---|---|
| **API load** | The API only signs URLs: local HMAC work, no I/O, under 1 ms. File bytes **never pass through Node**, so there's no memory buffering, disk temp files or blocked event loop, whatever the file size. |
| **Upload bandwidth** | Uploads go **straight to S3**, which handles practically unlimited parallel uploads and throughput. The API's network capacity doesn't matter. |
| **Horizontal scaling of the API** | The upload endpoint keeps no state (no sessions, no local files), so any number of API instances can sit behind a load balancer. |
| **Decoupling** | S3 → SQS → worker separates upload from processing. If the worker or the DB is slow or down, uploads still succeed and events wait in SQS (stored up to 14 days). |
| **Burst handling** | SQS absorbs spikes. Workers drain it at the pace the DB can handle (back-pressure). |
| **Horizontal scaling of processing** | Run **N copies** of `s3-worker.js`. SQS's visibility timeout ensures each message goes to only one worker at a time, so throughput grows with worker count. You can autoscale on the `ApproximateNumberOfMessagesVisible` metric. |
| **Efficient polling** | Long polling (20 s) and batch receive (10 messages) keep SQS API calls and idle CPU low. |
| **Reliability** | The message is deleted only after success, so a worker crash or failed insert doesn't lose the upload; it is retried. |
| **Streaming read** | The CSV is read from S3 as a **stream** through `csv-parser`, not downloaded whole first. |
| **Efficient DB writes** | `bulkInsert` writes all rows in **one** multi-row `INSERT` instead of one query per row. |
| **Security by scope** | Each URL allows one `PUT`, on one key, for 60 s. AWS credentials stay on the server. |

> To make it scale for **very large** files, see the items about memory, chunked inserts and multipart uploads in Section 8.

---

## 7. Configuration & AWS setup

### 7.1 Environment variables

| Variable | Used by | Purpose |
|---|---|---|
| `AWS_REGION` | API + worker | Must match the bucket's region, or the signature won't match |
| `AWS_ACCESS_KEY_ID` | API (explicit), worker (SDK default chain) | IAM credentials |
| `AWS_SECRET_ACCESS_KEY` | API (explicit), worker (SDK default chain) | IAM credentials |
| `AWS_S3_BUCKET_NAME` | API (`filesController.js:17`) | Target bucket. **⚠ Not in `.env` yet; add it.** |
| `SQS_QUEUE_URL` | Worker | Queue that receives S3 events |
| `TOPIC_ARN` | — | In `.env` but unused (meant for a planned SNS fan-out) |

### 7.2 IAM permissions (minimum)

- **API role/user:** `s3:PutObject` on `arn:aws:s3:::<bucket>/*`. A presigned URL carries the permissions of the credentials that signed it.
- **Worker role/user:** `s3:GetObject` on the bucket, plus `sqs:ReceiveMessage` and `sqs:DeleteMessage` on the queue.

### 7.3 S3 bucket CORS (needed for browser uploads)

```json
[
  {
    "AllowedOrigins": ["http://localhost:4200"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

### 7.4 S3 → SQS event notification

1. In the bucket go to **Properties → Event notifications → Create**. Event type: `s3:ObjectCreated:*`. Destination: the SQS queue. Optionally add the suffix filter `.csv`.
2. The SQS **access policy** must let `s3.amazonaws.com` call `sqs:SendMessage`, with condition `aws:SourceArn = arn:aws:s3:::<bucket>`.
3. Set the queue's **visibility timeout** longer than the time it takes to process your largest CSV.
4. Add a **dead-letter queue (DLQ)** with `maxReceiveCount` around 3–5, so files that keep failing stop being retried forever.

The worker expects the **raw S3 event** shape (`Records[0].s3...`). If you route through SNS (`TOPIC_ARN`) instead, either turn on **raw message delivery** on the SNS→SQS subscription or unwrap `JSON.parse(body.Message)` in the worker.

---

## 8. Known limitations & recommended improvements

The current version works for small, trusted CSV imports. Before production use, fix the following:

### Security

| # | Issue | Where | Impact | Recommended fix |
|---|---|---|---|---|
| 1 | No authentication on `getUploadUrl` | `taskRouter.js:16` | Anyone can get a write URL to the bucket | Add `protect`: `router.post('/getUploadUrl', protect, getUploadUrl)` |
| 2 | Client-supplied filename used as the S3 key | `filesController.js:18` | A client can overwrite **any** object; same-named uploads collide; path tricks are possible | Generate the key on the server, e.g. `uploads/${req.user.id}/${crypto.randomUUID()}-${sanitize(filename)}` |
| 3 | No input validation | `filesController.js:14` | Missing or arbitrary `contentType`, non-CSV files | Require `filename` and `contentType`; allow only `text/csv` and `.csv` |
| 4 | No file size limit | presigned PUT | A single PUT can upload up to 5 GB | Switch to **presigned POST** (`@aws-sdk/s3-presigned-post`) with a `["content-length-range", 1, 10485760]` condition |
| 5 | Signed URL logged | `filesController.js:24` | Anyone reading the logs can use the URL until it expires | Remove the log line, or log only the key |
| 6 | No rate limiting | — | URL-minting can be abused | Add `express-rate-limit` to the route |

### Worker robustness & scalability

| # | Issue | Where | Impact | Recommended fix |
|---|---|---|---|---|
| 7 | All rows held in memory, then one insert | `s3-worker.js:69-90` | Large CSVs can run out of memory or exceed MySQL `max_allowed_packet` | Insert in **chunks** (e.g. every 1,000 rows): `stream.pause()`, `await bulkInsert(chunk)`, `stream.resume()`, all inside a transaction |
| 8 | Each row logs the whole growing array | `s3-worker.js:75, 85, 88` | Logging cost grows with the square of the row count | Remove the per-row logs; log row counts instead |
| 9 | Insert error inside `'end'` never rejects | `s3-worker.js:87-91` | Unhandled rejection; the promise never settles and the worker stalls on that message | Wrap in `try { … resolve() } catch (e) { reject(e) }` |
| 10 | Only `Records[0]` processed | `s3-worker.js:34` | Extra records in one event are dropped | Loop over `s3Event.Records` |
| 11 | No idempotency | — | SQS is at-least-once, so a redelivered message creates **duplicate tasks** | Record processed `bucket/key/eTag` in an `Uploads` table and skip ones already processed |
| 12 | No DLQ or backoff; the loop re-polls straight away after errors | `s3-worker.js:54-58` | A broken file is retried forever; tight loop when SQS is unreachable | Configure a DLQ and add a delay or exponential backoff on poll errors |
| 13 | Messages in a batch processed one after another | `s3-worker.js:31` | Slower throughput per worker | Process with bounded concurrency (e.g. `Promise.allSettled` or `p-limit`) |
| 14 | Table name `tasks` vs migration `Tasks` | `s3-worker.js:99` | Fails on Linux MySQL, where table names are case-sensitive | Use `'Tasks'` or `Task.bulkCreate` (model-aware) |
| 15 | Imported tasks not linked to a user | — | Imported tasks don't show up in user-scoped queries | Put the uploader's `userId` in the S3 key or object metadata; create `UserTasks` rows |
| 16 | No graceful shutdown | — | `SIGTERM` during a deploy can stop work halfway | Handle `SIGTERM`: stop polling and finish the current message |

### Feature gaps

| # | Gap | Recommendation |
|---|---|---|
| 17 | No upload status tracking | Add an `Uploads` table (`id, userId, key, status: PENDING→UPLOADED→PROCESSING→COMPLETED/FAILED, rowCount, error`). The client can poll `GET /api/files/:id/status`. |
| 18 | No download URLs | Add `GetObjectCommand` + `getSignedUrl` for downloads, or front the bucket with CloudFront signed URLs |
| 19 | No multipart upload | For files over about 100 MB, use S3 multipart upload (`CreateMultipartUpload`, presigned `UploadPart` URLs, then `CompleteMultipartUpload`) |
| 20 | No cleanup of processed or orphaned files | Add an S3 lifecycle rule (e.g. expire `uploads/` after 7 days) or move processed files to `processed/` |
| 21 | Mixed AWS SDK v2 (worker) and v3 (API) | Move the worker to v3 (`@aws-sdk/client-sqs` is already installed); v2 is in maintenance mode |
| 22 | Dead code | `src/controllers/sqsnotificationsController.js` (unused ESM prototype) and the placeholder `POST /upload` in `src/app.js:24-27` can be removed |
| 23 | No npm script for the worker | Add `"worker": "node src/workers/s3-worker.js"` to `package.json` |

---

## 9. Quick reference

```text
1. POST /api/files/getUploadUrl  { filename, contentType }  →  { uploadUrl }   (valid 60s)
2. PUT  <uploadUrl>  with matching Content-Type header and the file as the body  →  S3
3. S3 ObjectCreated  →  SQS
4. s3-worker: receive → stream CSV → map rows → bulkInsert Tasks → delete message
```
