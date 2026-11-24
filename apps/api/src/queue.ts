import { Queue } from 'bullmq';
import { redis } from './redis';

export const EMAIL_QUEUE = 'scheduled-emails';
export interface EmailJob { emailId: string; requestedHourlyLimit?: number; requestedDelayMs?: number; }
export const emailQueue = new Queue<EmailJob>(EMAIL_QUEUE, {
  connection: redis,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: { age: 7 * 24 * 60 * 60, count: 10000 },
    removeOnFail: { age: 30 * 24 * 60 * 60 },
  },
});
