import { randomUUID } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { EmailStatus } from '@prisma/client';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { config, isProduction } from './config';
import { prisma } from './db';
import { emailQueue } from './queue';
import { finishGoogle, hasGoogleOAuth, requireUser, setSession, beginGoogle } from './auth';
import { indexEmails, findEmailIds } from './search';
import { completeSlackOAuth, disconnectSlack, slackConnectUrl } from './slack';
import { startOutboxDispatcher } from './outbox';

function sanitizeEmailHtml(value: string) {
  const allowed = new Set(['br', 'p', 'div', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'blockquote']);
  return value
    .replace(/<!--([\s\S]*?)-->/g, '')
    .replace(/<(script|style|iframe|object|svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(br|p|div|strong|b|em|i|u|ul|ol|li|blockquote)\b[^>]*\/?>/gi, (_tag, name: string) => allowed.has(name.toLowerCase()) ? `<${name.toLowerCase()}>` : '')
    .replace(/<\/(br|p|div|strong|b|em|i|u|ul|ol|li|blockquote)\s*>/gi, (_tag, name: string) => name.toLowerCase() === 'br' ? '' : `</${name.toLowerCase()}>`)
    .replace(/<[^>]*>/g, '');
}

const app = express();
app.set('trust proxy', 1);
app.use(cors({ origin: config.webOrigin, credentials: true }));
app.use(express.json({ limit: '12mb' }));
app.use(cookieParser());
app.use(morgan('tiny'));

app.get('/health', async (_req, res) => {
  try { await prisma.$queryRaw`SELECT 1`; res.json({ ok: true }); }
  catch { res.status(503).json({ ok: false }); }
});

app.get('/auth/config', (_req, res) => res.json({ googleConfigured: hasGoogleOAuth(), slackConfigured: Boolean(config.slackClientId && config.slackClientSecret) }));
app.get('/auth/google', (_req, res, next) => {
  try { res.redirect(beginGoogle(res)); } catch (error) { next(error); }
});
app.get('/auth/google/callback', async (req, res) => {
  const state = String(req.query.state ?? '');
  if (!state || state !== req.cookies.google_oauth_state || typeof req.query.code !== 'string') return res.redirect(`${config.webOrigin}/?auth=error`);
  res.clearCookie('google_oauth_state', { path: '/auth/google/callback' });
  try {
    const user = await finishGoogle(req.query.code);
    setSession(res, user);
    res.redirect(`${config.webOrigin}/`);
  } catch (error) { console.error('Google OAuth callback failed:', error); res.redirect(`${config.webOrigin}/?auth=error`); }
});

const authBody = z.object({ email: z.string().email().max(320), password: z.string().min(8).max(128) });
app.post('/auth/register', async (req, res, next) => {
  try {
    const parsed = authBody.extend({ name: z.string().min(1).max(100) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Enter a valid name, email, and password (at least 8 characters).' });
    const hash = await bcrypt.hash(parsed.data.password, 12);
    const user = await prisma.user.create({ data: { email: parsed.data.email.toLowerCase(), name: parsed.data.name, passwordHash: hash }, select: { id: true, email: true, name: true, avatar: true } });
    setSession(res, user); res.status(201).json({ user });
  } catch (error) { next(error); }
});
app.post('/auth/login', async (req, res) => {
  const parsed = authBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter a valid email and password.' });
  const user = await prisma.user.findUnique({ where: { email: parsed.data.email.toLowerCase() } });
  if (!user?.passwordHash || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) return res.status(401).json({ error: 'Email or password is incorrect.' });
  const safeUser = { id: user.id, email: user.email, name: user.name, avatar: user.avatar };
  setSession(res, safeUser); res.json({ user: safeUser });
});
app.get('/auth/me', requireUser, (req, res) => res.json({ user: req.user }));
app.post('/auth/logout', (_req, res) => { res.clearCookie('session', { path: '/' }); res.status(204).end(); });

app.get('/auth/slack', requireUser, (req, res, next) => {
  try { res.redirect(slackConnectUrl(req.user!.id, res)); } catch (error) { next(error); }
});
app.get('/auth/slack/callback', async (req, res) => {
  const state = String(req.query.state ?? '');
  if (!state || state !== req.cookies.slack_oauth_state || typeof req.query.code !== 'string') return res.redirect(`${config.webOrigin}/?slack=error`);
  res.clearCookie('slack_oauth_state', { path: '/auth/slack/callback' });
  try { await completeSlackOAuth(req.query.code, state); res.redirect(`${config.webOrigin}/?slack=connected`); }
  catch (error) { console.error('Slack OAuth callback failed:', error); res.redirect(`${config.webOrigin}/?slack=error`); }
});
app.delete('/api/slack', requireUser, async (req, res) => { await disconnectSlack(req.user!.id); res.status(204).end(); });
app.get('/api/slack', requireUser, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { slackToken: true, slackTeamId: true } });
  res.json({ connected: Boolean(user?.slackToken), teamId: user?.slackTeamId ?? null, configured: Boolean(config.slackClientId && config.slackClientSecret) });
});

app.post('/api/emails/schedule', requireUser, async (req, res, next) => {
  try {
    const schema = z.object({
      recipients: z.array(z.string().email().max(320)).min(1).max(5000),
      from: z.string().email().max(320), subject: z.string().min(1).max(998), body: z.string().min(1).max(100000),
      bodyHtml: z.string().max(200000).optional(),
      startAt: z.string().datetime({ offset: true }), delaySeconds: z.number().int().min(0).max(86400).default(2),
      hourlyLimit: z.number().int().min(1).max(10000).optional(),
      attachments: z.array(z.object({ fileName: z.string().min(1).max(255), contentType: z.string().max(200), contentBase64: z.string().max(5_600_000) })).max(4).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid email schedule.' });
    const data = parsed.data;
    const uniqueRecipients = [...new Set(data.recipients.map(email => email.trim().toLowerCase()))];
    const batchId = String(req.get('idempotency-key') || randomUUID()).slice(0, 128);
    const startAt = new Date(data.startAt);
    const delayMs = data.delaySeconds * 1000;
    const run = await prisma.$transaction(async tx => {
      const createRows = uniqueRecipients.map((to, index) => ({
        userId: req.user!.id, from: data.from.toLowerCase(), to, subject: data.subject, body: data.body, bodyHtml: data.bodyHtml ? sanitizeEmailHtml(data.bodyHtml) : null,
        scheduledAt: new Date(startAt.getTime() + index * delayMs), idempotencyKey: `${batchId}:${to}`, batchId,
      }));
      await tx.email.createMany({ data: createRows, skipDuplicates: true });
      const emails = await tx.email.findMany({ where: { userId: req.user!.id, batchId }, orderBy: { scheduledAt: 'asc' } });
      await tx.queueOutbox.createMany({ data: emails.map(email => ({ emailId: email.id, runAt: email.scheduledAt, hourlyLimit: data.hourlyLimit ?? null, delayMs })), skipDuplicates: true });
      if (data.attachments.length) await tx.emailAttachment.createMany({ data: data.attachments.map(file => ({ userId: req.user!.id, batchId, ...file })), skipDuplicates: true });
      return emails;
    });
    await indexEmails(run);
    res.status(202).json({ batchId, scheduled: run.length, emails: run.map(email => ({ id: email.id, to: email.to, subject: email.subject, scheduledAt: email.scheduledAt, status: email.status.toLowerCase() })) });
  } catch (error) { next(error); }
});

app.get('/api/emails', requireUser, async (req, res, next) => {
  try {
    const folder = String(req.query.folder ?? 'active');
    if (!['active', 'archived', 'trash'].includes(folder)) return res.status(400).json({ error: 'Unknown email folder.' });
    const status = String(req.query.status ?? 'scheduled').toUpperCase();
    if (folder === 'active' && !['SCHEDULED', 'SENT', 'FAILED', 'SENDING'].includes(status)) return res.status(400).json({ error: 'Unknown email status.' });
    const starredOnly = String(req.query.starred ?? 'false') === 'true';
    const q = String(req.query.q ?? '').trim().slice(0, 200);
    const take = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    let ids: string[] | null = null;
    if (q && config.elasticsearchUrl) {
      try { ids = await findEmailIds(req.user!.id, q); }
      catch (error) { console.error('Search fallback to PostgreSQL:', error); }
    }
    const where = {
      userId: req.user!.id,
      ...(folder === 'active' ? { status: status as EmailStatus, archivedAt: null, deletedAt: null } : folder === 'archived' ? { archivedAt: { not: null }, deletedAt: null } : { deletedAt: { not: null } }),
      ...(starredOnly ? { isStarred: true } : {}),
      ...(q ? ids ? { id: { in: ids } } : { OR: [{ to: { contains: q, mode: 'insensitive' as const } }, { from: { contains: q, mode: 'insensitive' as const } }, { subject: { contains: q, mode: 'insensitive' as const } }, { body: { contains: q, mode: 'insensitive' as const } }] } : {}),
    };
    const orderBy = folder !== 'active' ? [{ createdAt: 'desc' as const }, { id: 'desc' as const }] : status === 'SCHEDULED' ? [{ scheduledAt: 'asc' as const }, { id: 'asc' as const }] : [{ sentAt: 'desc' as const }, { id: 'desc' as const }];
    const emails = await prisma.email.findMany({ where, take, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}), orderBy });
    // Keep sidebar totals independent of the currently selected folder. Archived
    // and trashed results still return the active Scheduled/Sent counts.
    const counts = await prisma.email.groupBy({ by: ['status'], where: { userId: req.user!.id, archivedAt: null, deletedAt: null }, _count: { _all: true } });
    res.json({ emails, counts: Object.fromEntries(counts.map(row => [row.status.toLowerCase(), row._count._all])), nextCursor: emails.length === take ? emails.at(-1)?.id : null });
  } catch (error) { next(error); }
});
app.patch('/api/emails/:id', requireUser, async (req, res, next) => {
  try {
    const schema = z.object({ starred: z.boolean().optional(), archived: z.boolean().optional() }).refine(data => data.starred !== undefined || data.archived !== undefined);
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Provide a star or archive change.' });
    const email = await prisma.email.findFirst({ where: { id: req.params.id, userId: req.user!.id, deletedAt: null } });
    if (!email) return res.status(404).json({ error: 'Email not found.' });
    const updated = await prisma.email.update({ where: { id: email.id }, data: {
      ...(parsed.data.starred !== undefined ? { isStarred: parsed.data.starred } : {}),
      ...(parsed.data.archived !== undefined ? { archivedAt: parsed.data.archived ? new Date() : null } : {}),
    } });
    res.json({ email: updated });
  } catch (error) { next(error); }
});
app.post('/api/emails/:id/trash', requireUser, async (req, res, next) => {
  try {
    const email = await prisma.email.findFirst({ where: { id: req.params.id, userId: req.user!.id } });
    if (!email) return res.status(404).json({ error: 'Email not found.' });
    if (email.deletedAt) return res.json({ ok: true });
    const trashed = await prisma.email.updateMany({ where: { id: email.id, userId: req.user!.id, deletedAt: null, status: { not: EmailStatus.SENDING } }, data: { deletedAt: new Date() } });
    if (!trashed.count) return res.status(409).json({ error: 'This email is currently sending and cannot be moved to trash yet.' });
    const job = await emailQueue.getJob(email.id);
    if (job) { const state = await job.getState(); if (state !== 'active') await job.remove().catch(() => undefined); }
    res.json({ ok: true });
  } catch (error) { next(error); }
});
app.post('/api/emails/:id/restore', requireUser, async (req, res, next) => {
  try {
    const email = await prisma.email.findFirst({ where: { id: req.params.id, userId: req.user!.id, deletedAt: { not: null } } });
    if (!email) return res.status(404).json({ error: 'Trashed email not found.' });
    if (email.status === EmailStatus.SENDING) return res.status(409).json({ error: 'This email is currently sending and cannot be restored yet.' });
    const existingJob = await emailQueue.getJob(email.id);
    if (existingJob && await existingJob.getState() === 'active') return res.status(409).json({ error: 'This email is still clearing its scheduled job. Try restoring it again in a moment.' });
    if (existingJob) await existingJob.remove().catch(() => undefined);
    const runAt = email.status === EmailStatus.SCHEDULED && email.scheduledAt < new Date() ? new Date() : email.scheduledAt;
    await prisma.$transaction(async tx => {
      await tx.email.update({ where: { id: email.id }, data: { deletedAt: null, ...(email.status === EmailStatus.SCHEDULED ? { scheduledAt: runAt } : {}) } });
      if (email.status === EmailStatus.SCHEDULED) {
        await tx.queueOutbox.upsert({ where: { emailId: email.id }, create: { emailId: email.id, runAt }, update: { runAt, publishedAt: null } });
      }
    });
    res.json({ ok: true });
  } catch (error) { next(error); }
});
app.get('/api/emails/:id', requireUser, async (req, res, next) => {
  try {
    const email = await prisma.email.findFirst({ where: { id: req.params.id, userId: req.user!.id } });
    if (!email) return res.status(404).json({ error: 'Email not found.' });
    const attachments = email.batchId ? await prisma.emailAttachment.findMany({ where: { userId: req.user!.id, batchId: email.batchId }, select: { fileName: true, contentType: true, contentBase64: true } }) : [];
    res.json({ email, attachments });
  } catch (error) { next(error); }
});

// The live queue UI is protected with HTTP Basic Auth. Keep these credentials private.
if (config.queueDashboardUser && config.queueDashboardPassword) {
  const adapter = new ExpressAdapter(); adapter.setBasePath('/admin/queues');
  createBullBoard({ queues: [new BullMQAdapter(emailQueue)], serverAdapter: adapter });
  app.use('/admin/queues', (req, res, next) => {
    const [scheme, value] = (req.headers.authorization ?? '').split(' ');
    const decoded = scheme === 'Basic' && value ? Buffer.from(value, 'base64').toString() : '';
    if (decoded !== `${config.queueDashboardUser}:${config.queueDashboardPassword}`) { res.setHeader('WWW-Authenticate', 'Basic realm="ReachInbox queue"'); return res.status(401).send('Authentication required'); }
    next();
  }, adapter.getRouter());
}

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(error);
  const message = error instanceof Error ? error.message : 'Unexpected server error.';
  if (message.includes('Unique constraint')) return res.status(409).json({ error: 'An account with that email already exists.' });
  res.status(500).json({ error: isProduction ? 'Something went wrong.' : message });
});

const stopOutbox = startOutboxDispatcher();
const server = app.listen(config.port, () => console.log(`ReachInbox API listening on http://localhost:${config.port}`));
async function shutdown() { stopOutbox(); server.close(); await emailQueue.close(); await prisma.$disconnect(); process.exit(0); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
