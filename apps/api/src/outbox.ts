import { emailQueue } from './queue';
import { prisma } from './db';

let busy = false;
export async function publishOutboxBatch() {
  if (busy) return;
  busy = true;
  try {
    const rows = await prisma.queueOutbox.findMany({ where: { publishedAt: null }, orderBy: { createdAt: 'asc' }, take: 250 });
    if (!rows.length) return;
    try {
      await emailQueue.addBulk(rows.map(row => ({
        name: 'send-email',
        data: { emailId: row.emailId, requestedHourlyLimit: row.hourlyLimit ?? undefined, requestedDelayMs: row.delayMs ?? undefined },
        opts: { jobId: row.emailId, delay: Math.max(0, row.runAt.getTime() - Date.now()) },
      })));
      await prisma.queueOutbox.updateMany({ where: { id: { in: rows.map(row => row.id) } }, data: { publishedAt: new Date(), attempts: { increment: 1 } } });
    } catch (error) {
      await prisma.queueOutbox.updateMany({ where: { id: { in: rows.map(row => row.id) } }, data: { attempts: { increment: 1 } } }).catch(() => undefined);
      console.error(`Could not publish outbox batch (${rows.length} emails):`, error);
    }
  } finally { busy = false; }
}

export function startOutboxDispatcher() {
  const publish = () => void publishOutboxBatch().catch(error => console.error('Outbox dispatcher failed:', error));
  publish();
  const timer = setInterval(publish, 1000);
  timer.unref();
  return () => clearInterval(timer);
}
