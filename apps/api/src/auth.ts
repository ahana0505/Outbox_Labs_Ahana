import { randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { config, isProduction } from './config';
import { prisma } from './db';

export interface SessionUser { id: string; email: string; name: string; avatar: string | null; }
declare global { namespace Express { interface Request { user?: SessionUser; } } }
const google = config.googleClientId && config.googleClientSecret
  ? new OAuth2Client(config.googleClientId, config.googleClientSecret, config.googleCallbackUrl)
  : null;

export function setSession(res: Response, user: SessionUser) {
  const token = jwt.sign({ sub: user.id }, config.sessionSecret, { expiresIn: '7d' });
  res.cookie('session', token, { httpOnly: true, secure: isProduction, sameSite: 'lax', path: '/', maxAge: 7 * 86400000 });
}

export async function requireUser(req: Request, res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.session;
    if (!token) return res.status(401).json({ error: 'Sign in to continue.' });
    const claims = jwt.verify(token, config.sessionSecret) as jwt.JwtPayload;
    const user = await prisma.user.findUnique({ where: { id: String(claims.sub) }, select: { id: true, email: true, name: true, avatar: true } });
    if (!user) return res.status(401).json({ error: 'Session expired. Sign in again.' });
    req.user = user;
    next();
  } catch { res.status(401).json({ error: 'Session expired. Sign in again.' }); }
}

export function beginGoogle(res: Response) {
  if (!google) throw new Error('Google OAuth is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
  const state = randomBytes(24).toString('hex');
  res.cookie('google_oauth_state', state, { httpOnly: true, secure: isProduction, sameSite: 'lax', path: '/auth/google/callback', maxAge: 10 * 60 * 1000 });
  return google.generateAuthUrl({ access_type: 'online', scope: ['openid', 'email', 'profile'], state, prompt: 'select_account' });
}

export async function finishGoogle(code: string) {
  if (!google) throw new Error('Google OAuth is not configured.');
  const { tokens } = await google.getToken(code);
  const ticket = await google.verifyIdToken({ idToken: tokens.id_token!, audience: config.googleClientId });
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email || !payload.email_verified) throw new Error('Google did not return a verified email address.');
  const user = await prisma.user.upsert({
    where: { email: payload.email.toLowerCase() },
    create: { email: payload.email.toLowerCase(), name: payload.name ?? payload.email, avatar: payload.picture },
    update: { name: payload.name ?? undefined, avatar: payload.picture ?? undefined },
    select: { id: true, email: true, name: true, avatar: true },
  });
  return user;
}

export function hasGoogleOAuth() { return Boolean(google); }
