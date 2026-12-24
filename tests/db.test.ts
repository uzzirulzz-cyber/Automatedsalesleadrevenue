import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  appendAudit,
  loadDb,
  mutateCreateCampaign,
  mutateCreateLead,
  mutateDeleteLead,
  mutatePointsAction,
  mutateToggleCampaign,
  mutateTrade,
  mutateUpdateLead,
  mutateWalletTransaction,
  mutateWhatsAppMessage,
  resetDb,
  saveDb,
} from '../server/db.ts';

const dataDirectory = process.env.PLAYBEAT_DATA_DIR;
if (!dataDirectory) throw new Error('Tests must configure an isolated workspace data directory.');
const dataFile = path.join(dataDirectory, 'playbeat-db.json');

describe('workspace database mutations', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('loads, saves, and resets isolated workspace state', async () => {
    const state = await loadDb();
    state.settings.organization = 'Test Workspace';
    await saveDb(state);

    expect((await loadDb()).settings.organization).toBe('Test Workspace');
    expect((await resetDb()).settings.organization).toBe('PLAYBEAT DIGITAL (PRIVATE) LIMITED');
  });

  it('initializes missing state and refuses to overwrite corrupted state', async () => {
    rmSync(dataFile, { force: true });
    expect((await loadDb()).leads).toEqual([]);

    writeFileSync(dataFile, '{invalid json', 'utf8');
    await expect(loadDb()).rejects.toThrow('contains invalid JSON');
    expect(readFileSync(dataFile, 'utf8')).toBe('{invalid json');

    writeFileSync(dataFile, JSON.stringify({ wallet: {}, leads: [] }), 'utf8');
    await expect(loadDb()).rejects.toThrow('workspace state structure');
  });

  it('recreates a missing data directory and propagates non-missing filesystem errors', async () => {
    rmSync(dataDirectory, { recursive: true, force: true });
    const recreated = await loadDb();
    expect(recreated.leads).toEqual([]);

    // A directory at the database-file path produces EISDIR, which must not
    // be mistaken for a missing database or silently overwritten.
    rmSync(dataFile, { force: true });
    const { mkdirSync } = await import('node:fs');
    mkdirSync(dataFile);
    await expect(loadDb()).rejects.toThrow();

    // Clean up so subsequent tests can write to the file path.
    rmSync(dataFile, { recursive: true, force: true });
  });

  it('validates wallet amounts and protects available balance', async () => {
    const invalid = await mutateWalletTransaction('deposit', Number.NaN, 'test');
    expect(invalid.error).toMatch(/positive USD amount/);

    const deposit = await mutateWalletTransaction('deposit', 125, 'Treasury');
    expect(deposit.state.wallet.usd).toBe(125);

    const rejected = await mutateWalletTransaction('withdraw', 126, 'Bank');
    expect(rejected.error).toMatch(/Insufficient/);
    expect((await loadDb()).wallet.usd).toBe(125);

    const transfer = await mutateWalletTransaction('transfer', 25, 'Reserve');
    expect(transfer.state.wallet.usd).toBe(100);
  });

  it('executes buys and sells while enforcing holdings and cash balance', async () => {
    const invalid = await mutateTrade('buy', 'BTC', 0, 100);
    expect(invalid.error).toMatch(/Invalid trade/);

    const insufficient = await mutateTrade('buy', 'BTC', 1, 1000);
    expect(insufficient.error).toMatch(/Insufficient USD balance/);

    await mutateWalletTransaction('deposit', 1000, 'Treasury');
    const buy = await mutateTrade('buy', 'BTC', 0.1, 1000);
    expect(buy.state.wallet.assets.BTC).toBe(0.1);
    expect(buy.state.wallet.usd).toBe(900);

    const sell = await mutateTrade('sell', 'BTC', 0.05, 1000);
    expect(sell.state.wallet.assets.BTC).toBe(0.05);
    expect(sell.state.wallet.usd).toBe(950);

    const rejected = await mutateTrade('sell', 'BTC', 1, 1000);
    expect(rejected.error).toMatch(/Insufficient/);
  });

  it('creates, updates, and deletes leads with audit entries', async () => {
    const created = await mutateCreateLead({ name: 'Ada', company: 'Analytical Engines' });
    expect(created.lead.name).toBe('Ada');
    expect(created.state.audits[0].action).toContain('Lead created');

    const updated = await mutateUpdateLead(created.lead.id, { stage: 'Qualified' });
    expect(updated.state.leads[0].stage).toBe('Qualified');
    expect((await mutateUpdateLead(-1, { name: 'Unknown' })).error).toBe('Lead not found.');

    const deleted = await mutateDeleteLead(created.lead.id);
    expect(deleted.leads).toHaveLength(0);
    expect(deleted.audits[0].action).toContain('Lead removed');
  });

  it('creates and toggles campaigns', async () => {
    const created = await mutateCreateCampaign({
      name: 'Launch',
      industry: 'Retail',
      region: 'EU',
    });
    expect(created.campaigns[0].status).toBe('Running');

    const paused = await mutateToggleCampaign(created.campaigns[0].id);
    expect(paused.campaigns[0].status).toBe('Paused');
    const resumed = await mutateToggleCampaign(created.campaigns[0].id);
    expect(resumed.campaigns[0].status).toBe('Running');
  });

  it('requires an existing conversation before sending WhatsApp messages', async () => {
    expect((await mutateWhatsAppMessage(1, 'Hello')).error).toMatch(/conversation selected/);

    const state = await loadDb();
    state.chats.push({
      id: 1,
      from: '+15551234567',
      company: 'Test',
      phone: '+15551234567',
      country: 'US',
      avatarIndex: 0,
      unread: 2,
      msgs: [],
    });
    await saveDb(state);

    const sent = await mutateWhatsAppMessage(1, 'Hello');
    expect(sent.state.chats[0].msgs[0].text).toBe('Hello');
    expect(sent.state.waCounters.sent).toBe(1);
  });

  it('credits, redeems, and converts points without allowing overspending', async () => {
    const earned = await mutatePointsAction('earn', { points: 100, reason: 'Verified sale' });
    expect(earned.state.points.balance).toBe(100);

    const rejected = await mutatePointsAction('redeem', { points: 101 });
    expect(rejected.error).toMatch(/Insufficient points/);

    const redeemed = await mutatePointsAction('redeem', { points: 20, rewardName: 'Test reward' });
    expect(redeemed.state.points.balance).toBe(80);
    expect(redeemed.state.points.ledger[0].reason).toContain('Test reward');

    const converted = await mutatePointsAction('convert', { points: 40 });
    expect(converted.state.points.balance).toBe(40);
    expect(converted.state.wallet.usd).toBe(0.4);
  });

  it('handles points with missing optional fields', async () => {
    const earned = await mutatePointsAction('earn', {});
    expect(earned.state.points.balance).toBe(1);
    expect(earned.state.points.ledger[0].reason).toBe('Verified activity credit');

    const redeemed = await mutatePointsAction('redeem', {});
    expect(redeemed.state.points.balance).toBe(0);
    expect(redeemed.state.points.ledger[0].reason).toContain('Settlement');

    const converted = await mutatePointsAction('convert', {});
    expect(converted.error).toMatch(/Insufficient points/);

    const stillRedeemed = await mutatePointsAction('redeem', {});
    expect(stillRedeemed.error).toMatch(/Insufficient points/);
  });

  it('handles missing campaign and lead records without corrupting workspace state', async () => {
    const deleted = await mutateDeleteLead(-1);
    expect(deleted.leads).toHaveLength(0);

    const unchangedCampaigns = await mutateToggleCampaign(-1);
    expect(unchangedCampaigns.campaigns).toHaveLength(0);
  });

  it('rejects blank WhatsApp messages without changing counters', async () => {
    const state = await loadDb();
    state.chats.push({
      id: 2,
      from: '+15551234567',
      company: 'Test',
      phone: '+15551234567',
      country: 'US',
      avatarIndex: 0,
      unread: 1,
      msgs: [],
    });
    await saveDb(state);

    const rejected = await mutateWhatsAppMessage(2, '   ');
    expect(rejected.error).toBe('Message cannot be empty.');
    expect((await loadDb()).waCounters.sent).toBe(0);
  });

  it('caps the audit trail to the most recent sixty entries', async () => {
    const state = await loadDb();
    for (let index = 0; index < 65; index += 1) {
      appendAudit(state, 'test', `event-${index}`);
    }

    expect(state.audits).toHaveLength(60);
    expect(state.audits[0].action).toBe('event-64');
  });

  it('rejects workspace state missing wallet assets', async () => {
    writeFileSync(
      dataFile,
      JSON.stringify({ wallet: {}, points: {}, waCounters: {}, settings: {}, revenueSeries: {} }),
      'utf8',
    );
    await expect(loadDb()).rejects.toThrow('workspace state structure');
  });

  it('rejects workspace state missing revenue series', async () => {
    writeFileSync(
      dataFile,
      JSON.stringify({ wallet: { assets: {} }, points: {}, waCounters: {}, settings: {} }),
      'utf8',
    );
    await expect(loadDb()).rejects.toThrow('workspace state structure');
  });
});
