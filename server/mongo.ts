import { MongoClient, type Db } from 'mongodb';
import type { EcosystemState } from '../src/types.ts';

// Env is read lazily (not at module load) so tests and dotenv ordering cannot
// be poisoned by stray host-environment values.
let client: MongoClient | null = null;
let db: Db | null = null;
let clientUri: string | null = null;

function mongoUri(): string | null {
  const uri = process.env.MONGODB_URI;
  if (!uri || !uri.startsWith('mongodb')) return null;
  return uri;
}

function mongoDbName(): string {
  return (process.env.MONGODB_DB || 'playbeat').trim();
}

export function isMongoConfigured(): boolean {
  return Boolean(mongoUri());
}

export async function getDb(): Promise<Db | null> {
  const uri = mongoUri();
  if (!uri) return null;
  if (!client || clientUri !== uri) {
    client = new MongoClient(uri);
    clientUri = uri;
    await client.connect();
    db = client.db(mongoDbName());
  }
  return db;
}

export async function initMongoDb(): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await database.collection('ecosystem_state').createIndex({ id: 1 }, { unique: true });
  await database.collection('leads').createIndex({ id: 1 }, { unique: true });
  await database.collection('transactions').createIndex({ id: 1 }, { unique: true });
  await database.collection('audits').createIndex({ time: -1 });

  // 5 Sales Agent Buckets (MongoDB Collections)
  // Agent 01 - Intelligence/Prospecting
  await database.collection('prospects').createIndex({ id: 1 }, { unique: true });
  await database.collection('prospects').createIndex({ score: -1, stage: 1 });
  await database.collection('prospects').createIndex({ company: 1 });

  // Agent 02 - Development/Customer Acquisition
  await database.collection('customer_interactions').createIndex({ id: 1 }, { unique: true });
  await database.collection('customer_interactions').createIndex({ lead_id: 1 });
  await database.collection('customer_interactions').createIndex({ status: 1 });

  // Agent 03 - Quotation Specialist
  await database.collection('quotes').createIndex({ id: 1 }, { unique: true });
  await database.collection('quotes').createIndex({ reference: 1 }, { unique: true });
  await database.collection('quotes').createIndex({ status: 1 });

  // Agent 04 - Negotiation/Revenue Closing
  await database.collection('payments').createIndex({ id: 1 }, { unique: true });
  await database.collection('payments').createIndex({ txid: 1 }, { unique: true });
  await database.collection('payments').createIndex({ status: 1 });

  // Agent 05 - Fulfillment/Customer Success
  await database.collection('projects').createIndex({ id: 1 }, { unique: true });
  await database.collection('projects').createIndex({ status: 1 });
  await database.collection('projects').createIndex({ delivered_at: -1 });
}

export async function loadMongoState(): Promise<EcosystemState | null> {
  const database = await getDb();
  if (!database) return null;
  await initMongoDb();
  const doc = await database
    .collection<EcosystemState & { _id: unknown; id: string }>('ecosystem_state')
    .findOne({ id: 'workspace' });
  if (!doc) return null;
  const { _id, ...state } = doc;
  return state as EcosystemState;
}

export async function saveMongoState(state: EcosystemState): Promise<void> {
  const database = await getDb();
  if (!database) return;
  await initMongoDb();
  await database
    .collection('ecosystem_state')
    .updateOne(
      { id: 'workspace' },
      { $set: { ...state, id: 'workspace', updated_at: new Date() } },
      { upsert: true },
    );
}

export async function closeMongo(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    db = null;
  }
}
