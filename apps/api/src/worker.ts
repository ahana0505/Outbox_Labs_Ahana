import nodemailer, { type Transporter } from 'nodemailer';
import { DelayedError, Worker, type Job } from 'bullmq';
import { EmailStatus } from '@prisma/client';
import { config } from './config';
import { prisma } from './db';
import { redis } from './redis';
import { EMAIL_QUEUE, type EmailJob } from './queue';
import { indexEmail } from './search';
import { notifyRateLimit } from './slack';
import { startOutboxDispatcher } from './outbox';

const reserveLua = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
local batchCount = tonumber(redis.call('GET', KEYS[2]) or '0')
local globalLimit = tonumber(ARGV[1])
local batchLimit = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local hourEnd = tonumber(ARGV[4])
if count >= globalLimit then return {0, hourEnd, count, globalLimit} end
if batchCount >= batchLimit then return {0, hourEnd, count, batchLimit} end
local nextSend = tonumber(redis.call('GET', KEYS[3]) or '0')
local globalNext = tonumber(redis.call('GET', KEYS[4]) or '0')
if globalNext > nextSend then nextSend = globalNext end
if nextSend > now then return {1, nextSend, count} end
count = redis.call('INCR', KEYS[1])
batchCount = redis.call('INCR', KEYS[2])
redis.call('PEXPIRE', KEYS[1], math.max(3600000, hourEnd - now + 3600000))
redis.call('PEXPIRE', KEYS[2], math.max(3600000, hourEnd - now + 3600000))
redis.call('SET', KEYS[3], now + tonumber(ARGV[5]), 'PX', math.max(3600000, tonumber(ARGV[5]) * 2))
redis.call('SET', KEYS[4], now + tonumber(ARGV[5]), 'PX', math.max(3600000, tonumber(ARGV[5]) * 2))
return {2, now, count}
`;

let transporter: Transporter;
async function getTransporter() {
  if (transporter) return transporter;
  if (config.smtpHost && config.smtpUser && config.smtpPass) {
    transporter = nodemailer.createTransport({ host: config.smtpHost, port: config.smtpPort, secure: config.smtpSecure, auth: { user: config.smtpUser, pass: config.smtpPass } });
  } else {
    const account = await nodemailer.createTestAccount();
    console.log(`Using Ethereal test SMTP (${account.user}); preview URLs are logged after sends.`);
    transporter = nodemailer.createTransport({ host: account.smtp.host, port: account.smtp.port, secure: account.smtp.secure, auth: { user: account.user, pass: account.pass } });
  }
  return transporter;
}

async function delayJob(job: Job<EmailJob>, token: string | undefined, until: number | undefined) {
  if (!token || typeof until !== 'number') throw new Error('Could not reschedule the rate-limited email job.');
  await job.moveToDelayed(Math.max(Date.now() + 100, until), token);
  throw new DelayedError();
}

const stopOutbox = startOutboxDispatcher();
const worker = new Worker<EmailJob>(EMAIL_QUEUE, async (job, token) => {
  const email = await prisma.email.findUnique({ where: { id: job.data.emailId } });
  if (!email || email.deletedAt || email.status === EmailStatus.SENT || email.status === EmailStatus.FAILED) return;

  const now = Date.now();
  const hourStart = Math.floor(now / 3600000) * 3600000;
  const hourEnd = hourStart + 3600000;
  const maxPerHour = config.maxEmailsPerHourPerSender;
  const batchHourlyLimit = Math.max(1, Math.min(maxPerHour, job.data.requestedHourlyLimit ?? maxPerHour));
  const delayMs = Math.max(config.minDelayMs, job.data.requestedDelayMs ?? 0);
  const senderKey = Buffer.from(email.from.toLowerCase()).toString('hex');
  const batchKey = Buffer.from(email.batchId ?? email.id).toString('hex');
  const result = await redis.eval(reserveLua, 4, `email-rate:${senderKey}:${hourStart}`, `email-rate-batch:${senderKey}:${batchKey}:${hourStart}`, `email-spacing:${senderKey}`, 'email-spacing:global', String(maxPerHour), String(batchHourlyLimit), String(now), String(hourEnd), String(delayMs)) as [number, number, number, number?];

  if (result[0] === 0) {
    await notifyRateLimit(email.userId, email.from, hourStart, result[3] ?? maxPerHour);
    return delayJob(job, token, result[1]);
  }
  if (result[0] === 1) return delayJob(job, token, result[1]);

  const claimed = await prisma.email.updateMany({ where: { id: email.id, deletedAt: null, status: { in: [EmailStatus.SCHEDULED, EmailStatus.SENDING] } }, data: { status: EmailStatus.SENDING, error: null } });
  if (!claimed.count) return;
  try {
    const transport = await getTransporter();
    const attachments = email.batchId ? await prisma.emailAttachment.findMany({ where: { userId: email.userId, batchId: email.batchId } }) : [];
    const sent = await transport.sendMail({ from: email.from, to: email.to, subject: email.subject, text: email.body, html: email.bodyHtml ?? undefined, attachments: attachments.map(file => ({ filename: file.fileName, content: Buffer.from(file.contentBase64, 'base64'), contentType: file.contentType })) });
    const updated = await prisma.email.update({ where: { id: email.id }, data: { status: EmailStatus.SENT, sentAt: new Date(), error: null } });
    await indexEmail(updated);
    const preview = nodemailer.getTestMessageUrl(sent);
    console.log(`Sent email ${email.id} to ${email.to}${preview ? ` — ${preview}` : ''}`);
  } catch (error) {
    await prisma.email.update({ where: { id: email.id }, data: { status: EmailStatus.SCHEDULED, error: error instanceof Error ? error.message : 'SMTP error' } });
    throw error;
  }
}, { connection: redis, concurrency: config.workerConcurrency, lockDuration: 60000 });

worker.on('failed', async (job, error) => {
  if (!job || job.attemptsMade < Number(job.opts.attempts ?? 1)) return;
  try {
    const updated = await prisma.email.update({ where: { id: job.data.emailId }, data: { status: EmailStatus.FAILED, failedAt: new Date(), error: error.message } });
    await indexEmail(updated);
    console.error(`Email ${updated.id} failed permanently:`, error.message);
  } catch (updateError) { console.error('Failed to persist final email error:', updateError); }
});

worker.on('error', error => console.error('Email worker error:', error));
console.log(`Email worker started (concurrency ${config.workerConcurrency}; minimum sender spacing ${config.minDelayMs}ms).`);

async function shutdown() { stopOutbox(); await worker.close(); await prisma.$disconnect(); process.exit(0); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
