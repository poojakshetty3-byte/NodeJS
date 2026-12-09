// backend/workers/notification.worker.ts
import { Notification, sequelize } from '../models';

async function processNotification() {
  const transaction = await sequelize.transaction();

  try {
    // 1️⃣ Pick ONE pending notification with row locking
    const notification = await Notification.findOne({
      where: {
        status: 'PENDING',
      },
      order: [['nextRunAt', 'ASC']],
      lock: transaction.LOCK.UPDATE,
      skipLocked: true,
      transaction,
    });

    if (!notification) {
      await transaction.commit();
      return;
    }

    // 2️⃣ Mark as PROCESSING
    await notification.update(
      { status: 'PROCESSING' },
      { transaction }
    );

    await transaction.commit();

    // 3️⃣ Send notification (external call)
    await sendEmail(notification.taskId);

    // 4️⃣ Mark as SENT
    await notification.update({
      status: 'SENT',
      sentAt: new Date(),
    });

  } catch (err: any) {
    await transaction.rollback();
    console.error('Notification worker error:', err.message);
  }
}
