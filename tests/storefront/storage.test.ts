// tests/storefront/storage.test.ts — persistence layers, extracted verbatim
// from tests/qatomStorefront.test.ts: server/storage.ts, server/mongo.ts,
// server/neon.ts. Shared setup/mocks live in tests/qatom/helpers.ts.
import { describe, expect, it, vi } from 'vitest';
import type { EcosystemState } from '../../src/types.ts';
import { mongoTest, neonTest, registerSharedAfterEach, s3Test } from '../qatom/helpers.ts';

registerSharedAfterEach();

// ---------------------------------------------------------------------------
// STORAGE (server/storage.ts)
// ---------------------------------------------------------------------------
describe('server/storage.ts', () => {
  it('is fully guarded when S3 credentials are not configured', async () => {
    for (const key of [
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_ENDPOINT_URL_S3',
      'AWS_REGION',
      'AWS_BUCKET_NAME',
    ]) {
      vi.stubEnv(key, '');
    }
    vi.resetModules();
    const storage = await import('../../server/storage.ts');

    expect(storage.isObjectStorageConfigured()).toBe(false);
    expect(await storage.uploadObject('a/b.txt', 'hello')).toBeNull();
    expect(await storage.uploadObject('a/b.txt', Buffer.from('hello'))).toBeNull();
    expect(await storage.getObject('a/b.txt')).toBeNull();
    expect(await storage.deleteObject('a/b.txt')).toBe(false);
    expect(await storage.listObjects('a/')).toEqual([]);
    expect(await storage.getUploadUrl('a/b.txt', 'text/plain')).toBeNull();
    expect(s3Test.instances).toHaveLength(0);
  });

  it('uploads objects and reports key/url/size/contentType', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.stubEnv('AWS_BUCKET_NAME', 'unit-bucket');
    vi.stubEnv('AWS_REGION', 'unit-region-1');
    vi.resetModules();
    const storage = await import('../../server/storage.ts');

    expect(storage.isObjectStorageConfigured()).toBe(true);
    const client = s3Test.instances.at(-1)!;
    expect(client.config).toMatchObject({
      region: 'unit-region-1',
      endpoint: 'https://s3.unit.example',
      forcePathStyle: true,
      credentials: { accessKeyId: 'unit-access', secretAccessKey: 'unit-secret' },
    });

    const fromString = await storage.uploadObject('media/x.bin', 'hello', 'image/png');
    expect(fromString).toEqual({
      key: 'media/x.bin',
      url: 'https://s3.unit.example/unit-bucket/media/x.bin',
      size: 5,
      contentType: 'image/png',
    });
    expect(client.send).toHaveBeenCalledTimes(1);
    expect(client.send.mock.calls[0][0].input).toMatchObject({
      Bucket: 'unit-bucket',
      Key: 'media/x.bin',
      Body: 'hello',
      ContentType: 'image/png',
    });

    const fromBuffer = await storage.uploadObject('media/y.bin', Buffer.from('12345'));
    expect(fromBuffer!.size).toBe(5);
    expect(fromBuffer!.contentType).toBe('application/octet-stream');

    const fromUint8 = await storage.uploadObject('media/z.bin', new Uint8Array([1, 2, 3, 4]));
    expect(fromUint8!.size).toBe(4);
  });

  it('defaults the bucket to "uploads" and the region to us-east-1', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.resetModules();
    const storage = await import('../../server/storage.ts');

    const uploaded = await storage.uploadObject('k', 'v');
    expect(uploaded!.url).toBe('https://s3.unit.example/uploads/k');
    expect(s3Test.instances.at(-1)!.config.region).toBe('us-east-1');
  });

  it('gets objects by concatenating the streamed body chunks', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.resetModules();
    const storage = await import('../../server/storage.ts');
    const client = s3Test.instances.at(-1)!;

    client.send.mockResolvedValueOnce({
      Body: (async function* () {
        yield 'he';
        yield 'llo';
      })(),
      ContentType: 'text/plain',
    });
    const obj = await storage.getObject('notes.txt');
    expect(obj!.Body.toString()).toBe('hello');
    expect(obj!.ContentType).toBe('text/plain');

    client.send.mockResolvedValueOnce({}); // no Body
    const empty = await storage.getObject('missing.txt');
    expect(empty!.Body).toEqual(Buffer.alloc(0));
    expect(empty!.ContentType).toBeUndefined();
  });

  it('deletes objects and lists keys with normalized metadata', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.resetModules();
    const storage = await import('../../server/storage.ts');
    const client = s3Test.instances.at(-1)!;

    expect(await storage.deleteObject('old.bin')).toBe(true);
    expect(client.send.mock.calls[0][0].input).toMatchObject({ Bucket: 'uploads', Key: 'old.bin' });

    client.send.mockResolvedValueOnce({
      Contents: [
        { Key: 'a', Size: 1, LastModified: new Date('2025-01-01T00:00:00Z') },
        { Size: 2 }, // missing Key / LastModified defaults
      ],
    });
    const listed = await storage.listObjects('media/');
    expect(client.send.mock.calls[1][0].input).toMatchObject({ Bucket: 'uploads', Prefix: 'media/' });
    expect(listed).toEqual([
      { Key: 'a', Size: 1, LastModified: '2025-01-01T00:00:00.000Z' },
      { Key: '', Size: 2, LastModified: '' },
    ]);

    client.send.mockResolvedValueOnce({}); // no Contents
    expect(await storage.listObjects()).toEqual([]);
  });

  it('issues a presigned upload URL valid for 900s', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.resetModules();
    const storage = await import('../../server/storage.ts');
    const client = s3Test.instances.at(-1)!;

    const url = await storage.getUploadUrl('media/upload.bin', 'video/mp4');
    expect(url).toBe('https://presigned.unit.example/put');
    expect(s3Test.getSignedUrl).toHaveBeenCalledTimes(1);
    const [signedClient, command, opts] = s3Test.getSignedUrl.mock.calls[0];
    expect(signedClient).toBe(client);
    expect(command.input).toMatchObject({
      Bucket: 'uploads',
      Key: 'media/upload.bin',
      ContentType: 'video/mp4',
    });
    expect(opts).toEqual({ expiresIn: 900 });
  });
});

// ---------------------------------------------------------------------------
// MONGO (server/mongo.ts) — mocked MongoClient, no network
// ---------------------------------------------------------------------------
describe('server/mongo.ts', () => {
  it('guards: unconfigured / invalid URIs never construct a client', async () => {
    vi.stubEnv('MONGODB_URI', '');
    vi.stubEnv('MONGODB_DB', '');
    vi.resetModules();
    const mongo = await import('../../server/mongo.ts');

    expect(mongo.isMongoConfigured()).toBe(false);
    expect(await mongo.getDb()).toBeNull();
    await mongo.initMongoDb(); // no-op
    expect(await mongo.loadMongoState()).toBeNull();
    await mongo.saveMongoState({} as EcosystemState); // no-op
    await mongo.closeMongo(); // no-op
    expect(mongoTest.instances).toHaveLength(0);

    vi.stubEnv('MONGODB_URI', 'mysql://definitely-not-mongo');
    expect(mongo.isMongoConfigured()).toBe(false); // env is read lazily per call
    expect(await mongo.getDb()).toBeNull();
    expect(await mongo.loadMongoState()).toBeNull();
    expect(mongoTest.instances).toHaveLength(0);
  });

  it('connects once, selects the configured db name, and re-keys the client by URI', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.stubEnv('MONGODB_DB', 'unit-db');
    vi.resetModules();
    const mongo = await import('../../server/mongo.ts');

    expect(mongo.isMongoConfigured()).toBe(true);
    const db = await mongo.getDb();
    expect(db).not.toBeNull();
    expect(mongoTest.instances).toHaveLength(1);
    const client = mongoTest.instances[0];
    expect(client.uri).toBe('mongodb://unit-host:27017/unit');
    expect(client.dbs.at(-1).name).toBe('unit-db');

    const cached = await mongo.getDb();
    expect(cached).toBe(db);
    expect(mongoTest.instances).toHaveLength(1); // still the same client

    // Changing the URI invalidates the cached client.
    vi.stubEnv('MONGODB_URI', 'mongodb://other-host:27017/unit2');
    const db2 = await mongo.getDb();
    expect(db2).not.toBeNull();
    expect(mongoTest.instances).toHaveLength(2);
    expect(mongoTest.instances[1].uri).toBe('mongodb://other-host:27017/unit2');
  });

  it('defaults the db name to "playbeat"', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.stubEnv('MONGODB_DB', '');
    vi.resetModules();
    const mongo = await import('../../server/mongo.ts');
    await mongo.getDb();
    expect(mongoTest.instances[0].dbs.at(-1).name).toBe('playbeat');
  });

  it('initMongoDb creates all indexes (state + 4 core + 5 sales-agent buckets)', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.resetModules();
    const mongo = await import('../../server/mongo.ts');
    await mongo.initMongoDb();

    const db = mongoTest.instances[0].dbs[0];
    const collections = [...db.collections.values()] as Array<{ createIndex: ReturnType<typeof vi.fn> }>;
    const totalCreateIndexCalls = collections.reduce(
      (sum, col) => sum + col.createIndex.mock.calls.length,
      0,
    );
    expect(totalCreateIndexCalls).toBe(19);
    expect(db.collections.size).toBe(9); // ecosystem_state, leads, transactions, audits + 5 sales-agent buckets
    const prospects = db.collections.get('prospects');
    expect(prospects.createIndex).toHaveBeenCalledWith({ id: 1 }, { unique: true });
    expect(prospects.createIndex).toHaveBeenCalledWith({ score: -1, stage: 1 });
  });

  it('loadMongoState strips _id and returns the stored state; null when no doc', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.resetModules();
    const mongo = await import('../../server/mongo.ts');
    await mongo.initMongoDb(); // warms up the client + collection handles
    const db = mongoTest.instances[0].dbs[0];
    const stateCol = db.collections.get('ecosystem_state');

    stateCol.findOne.mockResolvedValueOnce({
      _id: 'mongo-internal-id',
      id: 'workspace',
      leads: [{ id: 'l1' }],
      settings: { organization: 'PLAYBEAT DIGITAL (PRIVATE) LIMITED' },
    });
    const state = await mongo.loadMongoState();
    expect(state).toEqual({
      id: 'workspace',
      leads: [{ id: 'l1' }],
      settings: { organization: 'PLAYBEAT DIGITAL (PRIVATE) LIMITED' },
    });
    expect((state as unknown as Record<string, unknown>)['_id']).toBeUndefined();
    expect(stateCol.findOne).toHaveBeenCalledWith({ id: 'workspace' });

    stateCol.findOne.mockResolvedValueOnce(null);
    expect(await mongo.loadMongoState()).toBeNull();
  });

  it('saveMongoState upserts the state with id=workspace and a fresh updated_at', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.resetModules();
    const mongo = await import('../../server/mongo.ts');
    await mongo.initMongoDb(); // warms up the client + collection handles
    const db = mongoTest.instances[0].dbs[0];
    const stateCol = db.collections.get('ecosystem_state');

    const state = { leads: [{ id: 'l1' }], settings: { organization: 'PB' } } as unknown as EcosystemState;
    await mongo.saveMongoState(state);
    expect(stateCol.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = stateCol.updateOne.mock.calls[0];
    expect(filter).toEqual({ id: 'workspace' });
    expect((update as any).$set).toMatchObject({ leads: [{ id: 'l1' }], id: 'workspace' });
    expect((update as any).$set.updated_at).toBeInstanceOf(Date);
    expect(opts).toEqual({ upsert: true });
  });

  it('closeMongo closes the client and forces a reconnect on next use', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.resetModules();
    const mongo = await import('../../server/mongo.ts');
    await mongo.getDb();
    const client = mongoTest.instances[0];

    await mongo.closeMongo();
    expect(client.closed).toBe(true);

    await mongo.getDb();
    expect(mongoTest.instances).toHaveLength(2);
    expect(mongoTest.instances[1].uri).toBe('mongodb://unit-host:27017/unit');
  });
});

// ---------------------------------------------------------------------------
// NEON (server/neon.ts) — mocked neon(), no network
// ---------------------------------------------------------------------------
describe('server/neon.ts', () => {
  it('guards: unconfigured / invalid DATABASE_URL never creates a sql client', async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.resetModules();
    const neonMod = await import('../../server/neon.ts');

    expect(neonMod.isNeonConfigured()).toBe(false);
    await neonMod.initNeonDb(); // no-op
    expect(await neonMod.loadNeonState()).toBeNull();
    await neonMod.saveNeonState({} as EcosystemState); // no-op
    expect(neonTest.calls).toHaveLength(0);

    vi.stubEnv('DATABASE_URL', 'mysql://definitely-not-postgres');
    expect(neonMod.isNeonConfigured()).toBe(false); // lazy env read
    expect(await neonMod.loadNeonState()).toBeNull();
    expect(neonTest.calls).toHaveLength(0);
  });

  it('creates the table, then round-trips state through INSERT/SELECT', async () => {
    const url = 'postgres://user:pw@ep-unit.neon.tech/db?sslmode=require';
    vi.stubEnv('DATABASE_URL', url);
    vi.resetModules();
    const neonMod = await import('../../server/neon.ts');

    expect(neonMod.isNeonConfigured()).toBe(true);
    const state = { leads: [{ id: 'l1' }], settings: { organization: 'PB' } } as unknown as EcosystemState;
    await neonMod.saveNeonState(state);

    expect(neonTest.queries[0].text).toContain('CREATE TABLE IF NOT EXISTS ecosystem_state');
    expect(neonTest.queries[0].values).toEqual([]);
    expect(neonTest.queries[1].text).toContain('INSERT INTO ecosystem_state');
    expect(neonTest.queries[1].text).toContain("VALUES ('workspace',");
    expect(neonTest.queries[1].text).toContain('ON CONFLICT (id) DO UPDATE');
    expect(neonTest.queries[1].values).toEqual([JSON.stringify(state)]);

    neonTest.impl.handler = (text: string) =>
      text.includes('SELECT state FROM ecosystem_state') ? [{ state }] : [];
    const loaded = await neonMod.loadNeonState();
    expect(loaded).toEqual(state);
    const selectQuery = neonTest.queries.find((q) => q.text.includes('SELECT state FROM ecosystem_state'))!;
    expect(selectQuery.text).toContain("id = 'workspace'");

    neonTest.impl.handler = () => [];
    expect(await neonMod.loadNeonState()).toBeNull(); // no rows
  });

  it('caches the sql client per URL and rebuilds it when the URL changes', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://ep-one.neon.tech/db1');
    vi.resetModules();
    const neonMod = await import('../../server/neon.ts');

    await neonMod.initNeonDb();
    await neonMod.initNeonDb();
    expect(neonTest.calls).toEqual(['postgres://ep-one.neon.tech/db1']); // neon() called once

    vi.stubEnv('DATABASE_URL', 'postgres://ep-two.neon.tech/db2');
    expect(neonMod.isNeonConfigured()).toBe(true);
    await neonMod.initNeonDb();
    expect(neonTest.calls).toEqual(['postgres://ep-one.neon.tech/db1', 'postgres://ep-two.neon.tech/db2']);
  });
});
