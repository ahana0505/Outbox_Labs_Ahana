import { Client } from '@elastic/elasticsearch';
import { config } from './config';
import type { Email } from '@prisma/client';

export const elastic = config.elasticsearchUrl ? new Client({ node: config.elasticsearchUrl }) : null;
const INDEX = 'scheduled-emails';
let indexReady: Promise<void> | undefined;

async function ensureIndex() {
  if (!elastic) return;
  indexReady ??= elastic.indices.exists({ index: INDEX }).then(async exists => {
    if (!exists) await elastic.indices.create({ index: INDEX, mappings: { properties: {
      userId: { type: 'keyword' }, to: { type: 'text', fields: { raw: { type: 'keyword' } } },
      from: { type: 'text', fields: { raw: { type: 'keyword' } } }, subject: { type: 'text' }, body: { type: 'text' },
      status: { type: 'keyword' }, scheduledAt: { type: 'date' }, sentAt: { type: 'date' },
    } } });
  }).then(() => undefined);
  await indexReady;
}

export async function indexEmails(emails: Email[]) {
  if (!elastic) return;
  if (!emails.length) return;
  try {
    await ensureIndex();
    const operations = emails.flatMap(email => [
      { index: { _index: INDEX, _id: email.id } },
      { userId: email.userId, to: email.to, from: email.from, subject: email.subject, body: email.body,
        status: email.status.toLowerCase(), scheduledAt: email.scheduledAt, sentAt: email.sentAt },
    ]);
    const result = await elastic.bulk({ operations, refresh: 'wait_for' });
    if (result.errors) console.error('Elasticsearch reported one or more email indexing errors.');
  } catch (error) { console.error('Elasticsearch indexing failed:', error); }
}

export async function indexEmail(email: Email) { await indexEmails([email]); }

export async function findEmailIds(userId: string, query: string): Promise<string[] | null> {
  if (!elastic) return null;
  await ensureIndex();
  const result = await elastic.search<{ id?: string }>({ index: INDEX, size: 500, query: {
    bool: { filter: [{ term: { userId } }], must: [{ multi_match: { query, fields: ['to', 'from', 'subject', 'body'] } }] },
  } });
  return result.hits.hits.map(hit => hit._id).filter((id): id is string => Boolean(id));
}
