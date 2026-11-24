import dotenv from 'dotenv';
import { resolve } from 'node:path';

dotenv.config({ path: resolve(__dirname, '../../..', '.env') });

function number(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a non-negative number`);
  return value;
}

export const config = {
  port: number('PORT', 4000),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  apiOrigin: process.env.API_ORIGIN ?? 'http://localhost:4000',
  sessionSecret: process.env.SESSION_SECRET ?? 'local-only-change-this-secret',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  databaseUrl: process.env.DATABASE_URL,
  elasticsearchUrl: process.env.ELASTICSEARCH_URL,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  googleCallbackUrl: process.env.GOOGLE_CALLBACK_URL ?? 'http://localhost:4000/auth/google/callback',
  slackClientId: process.env.SLACK_CLIENT_ID,
  slackClientSecret: process.env.SLACK_CLIENT_SECRET,
  slackCallbackUrl: process.env.SLACK_CALLBACK_URL ?? 'http://localhost:4000/auth/slack/callback',
  minDelayMs: number('EMAIL_MIN_DELAY_MS', 2000),
  maxEmailsPerHourPerSender: number('MAX_EMAILS_PER_HOUR_PER_SENDER', 200),
  workerConcurrency: Math.max(1, number('WORKER_CONCURRENCY', 10)),
  smtpHost: process.env.SMTP_HOST,
  smtpPort: number('SMTP_PORT', 587),
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: process.env.SMTP_USER,
  smtpPass: process.env.SMTP_PASS,
  queueDashboardUser: process.env.QUEUE_DASHBOARD_USER,
  queueDashboardPassword: process.env.QUEUE_DASHBOARD_PASSWORD,
};

export const isProduction = process.env.NODE_ENV === 'production';
