import { randomBytes } from 'node:crypto';
import type { Response } from 'express';
import { config, isProduction } from './config';
import { prisma } from './db';
import { redis } from './redis';

export function slackConnectUrl(userId: string, res: Response) {
  if (!config.slackClientId || !config.slackClientSecret) throw new Error('Slack OAuth is not configured. Add SLACK_CLIENT_ID and SLACK_CLIENT_SECRET.');
  const state = `${userId}.${randomBytes(24).toString('hex')}`;
  res.cookie('slack_oauth_state', state, { httpOnly: true, secure: isProduction, sameSite: 'lax', path: '/auth/slack/callback', maxAge: 10 * 60 * 1000 });
  const params = new URLSearchParams({ client_id: config.slackClientId, scope: 'chat:write,im:write,users:read,users:read.email', redirect_uri: config.slackCallbackUrl, state });
  return `https://slack.com/oauth/v2/authorize?${params.toString()}`;
}

export async function completeSlackOAuth(code: string, state: string) {
  if (!config.slackClientId || !config.slackClientSecret) throw new Error('Slack OAuth is not configured.');
  const form = new URLSearchParams({ code, client_id: config.slackClientId, client_secret: config.slackClientSecret, redirect_uri: config.slackCallbackUrl });
  const response = await fetch('https://slack.com/api/oauth.v2.access', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  const data = await response.json() as { ok: boolean; error?: string; access_token?: string; team?: { id?: string } };
  if (!data.ok || !data.access_token) throw new Error(`Slack authorization failed: ${data.error ?? 'unknown error'}`);
  const userId = state.split('.')[0];
  if (!userId) throw new Error('Invalid Slack OAuth state.');
  await prisma.user.update({ where: { id: userId }, data: { slackToken: data.access_token, slackTeamId: data.team?.id ?? null } });
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `rate-alert:${userId}:*`, 'COUNT', 100);
    cursor = next;
    if (keys.length) await redis.del(...keys);
  } while (cursor !== '0');
  return userId;
}

export async function disconnectSlack(userId: string) {
  await prisma.user.update({ where: { id: userId }, data: { slackToken: null, slackTeamId: null } });
}

export async function notifyRateLimit(userId: string, sender: string, hourStartMs: number, limit: number) {
  const alertKey = `rate-alert:${userId}:${sender.toLowerCase()}:${hourStartMs}`;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { slackToken: true } });
  if (!user?.slackToken) return;
  const first = await redis.set(alertKey, '1', 'EX', 2 * 60 * 60, 'NX');
  if (!first) return;
  try {
    const headers = { authorization: `Bearer ${user.slackToken}`, 'content-type': 'application/json; charset=utf-8' };
    const lookupResponse = await fetch(`https://slack.com/api/users.lookupByEmail?email=${encodeURIComponent((await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email)}`, { headers });
    const lookup = await lookupResponse.json() as { ok: boolean; user?: { id: string } };
    if (!lookup.ok || !lookup.user?.id) throw new Error('Could not find the installing Slack user.');
    const openResponse = await fetch('https://slack.com/api/conversations.open', { method: 'POST', headers, body: JSON.stringify({ users: lookup.user.id }) });
    const opened = await openResponse.json() as { ok: boolean; channel?: { id: string } };
    if (!opened.ok || !opened.channel?.id) throw new Error('Could not open a Slack DM.');
    const sent = await fetch('https://slack.com/api/chat.postMessage', { method: 'POST', headers, body: JSON.stringify({ channel: opened.channel.id, text: `ReachInbox rate limit reached for ${sender}: ${limit} emails in the current hour. Remaining sends are queued for the next hour.` }) });
    const result = await sent.json() as { ok: boolean; error?: string };
    if (!result.ok) throw new Error(`Slack rejected the message: ${result.error ?? 'unknown error'}`);
  } catch (error) { console.error('Slack rate limit notification failed:', error); }
}
