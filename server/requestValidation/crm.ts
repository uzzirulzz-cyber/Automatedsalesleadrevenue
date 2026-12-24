// server/requestValidation/crm.ts — lead, campaign, WhatsApp message, points,
// and settings request validation extracted verbatim from the former
// server/requestValidation.ts monolith.
import type { Lead, WorkspaceSettings } from '../../src/types.ts';
import type {
  CampaignRequest,
  PointsActionRequest,
  RequestValidation,
  WhatsAppMessageRequest,
} from './types.ts';
import {
  CAMPAIGN_CHANNELS,
  CURRENCIES,
  LEAD_STAGES,
  PLANS,
  isBoundedString,
  isFiniteNumberBetween,
  isMemberOf,
  isPositiveId,
  invalid,
  isRecord,
  valid,
} from './types.ts';

export function parsePositiveId(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return isPositiveId(id) ? id : null;
}

function parseLeadFields(input: unknown, requireName: boolean): RequestValidation<Partial<Lead>> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  if (requireName && !isBoundedString(input.name, 120, false)) {
    return invalid('Lead name must be a non-empty string of at most 120 characters.');
  }

  const fields: Array<[keyof Lead, number]> = [
    ['name', 120],
    ['company', 160],
    ['email', 254],
    ['phone', 50],
    ['country', 100],
    ['industry', 120],
    ['notes', 2000],
    ['followUp', 120],
    ['externalId', 256],
    ['website', 2048],
    ['source', 120],
    ['contactRole', 120],
    ['whatsapp', 50],
    ['city', 160],
    ['need', 1000],
    ['needEvidence', 2000],
    ['sourceUrl', 2048],
  ];
  const lead: Partial<Lead> = {};

  for (const [field, maxLength] of fields) {
    const value = input[field];
    if (value === undefined) continue;
    if (!isBoundedString(value, maxLength)) {
      return invalid(`${field} must be a string of at most ${maxLength} characters.`);
    }
    if (field === 'email' && value.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
      return invalid('email must be a valid email address.');
    }
    if (field === 'name' && !value.trim()) return invalid('Lead name cannot be empty.');
    Object.assign(lead, { [field]: value.trim() });
  }

  if (input.stage !== undefined) {
    if (!isMemberOf(input.stage, LEAD_STAGES)) {
      return invalid('stage must be a valid lead pipeline stage.');
    }
    lead.stage = input.stage;
  }
  if (input.score !== undefined) {
    if (!isFiniteNumberBetween(input.score, 0, 100)) {
      return invalid('score must be a number between 0 and 100.');
    }
    lead.score = input.score;
  }
  if (input.dealValue !== undefined) {
    if (!isFiniteNumberBetween(input.dealValue, 0, 1_000_000_000_000)) {
      return invalid('dealValue must be a non-negative number within the supported limit.');
    }
    lead.dealValue = input.dealValue;
  }
  for (const field of ['emailStatus', 'whatsappStatus'] as const) {
    const allowed = field === 'emailStatus' ? ['unknown', 'unverified', 'verified', 'bounced'] : ['unknown', 'unverified', 'verified', 'opted_out'];
    if (input[field] !== undefined) {
      if (typeof input[field] !== 'string' || !allowed.includes(input[field] as string)) return invalid(`${field} is invalid.`);
      Object.assign(lead, { [field]: input[field] });
    }
  }

  for (const field of ['enriched', 'whatsappVerified'] as const) {
    if (input[field] !== undefined) {
      if (typeof input[field] !== 'boolean') return invalid(`${field} must be a boolean.`);
      lead[field] = input[field];
    }
  }

  if (!requireName && Object.keys(lead).length === 0) {
    return invalid('At least one supported lead field is required.');
  }
  return valid(lead);
}

export function parseCreateLead(input: unknown): RequestValidation<Partial<Lead>> {
  return parseLeadFields(input, true);
}

export function parseLeadUpdate(input: unknown): RequestValidation<Partial<Lead>> {
  return parseLeadFields(input, false);
}

export function parseCampaign(input: unknown): RequestValidation<CampaignRequest> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  const name = input.name;
  if (!isBoundedString(name, 120, false)) {
    return invalid('Campaign name must be a non-empty string of at most 120 characters.');
  }
  const industry = input.industry === undefined ? 'Fintech' : input.industry;
  const region = input.region === undefined ? 'Global' : input.region;
  if (!isBoundedString(industry, 120, false)) {
    return invalid('Industry must be a non-empty string of at most 120 characters.');
  }
  if (!isBoundedString(region, 120, false)) {
    return invalid('Region must be a non-empty string of at most 120 characters.');
  }
  if (input.channel !== undefined && !isMemberOf(input.channel, CAMPAIGN_CHANNELS)) {
    return invalid('Campaign channel is invalid.');
  }
  return valid({
    name: name.trim(),
    industry: industry.trim(),
    region: region.trim(),
    ...(input.channel ? { channel: input.channel } : {}),
  });
}

export function parseWhatsAppMessage(input: unknown): RequestValidation<WhatsAppMessageRequest> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  if (!Number.isSafeInteger(input.chatId) || Number(input.chatId) <= 0) {
    return invalid('chatId must be a positive integer.');
  }
  if (!isBoundedString(input.text, 4096, false)) {
    return invalid('Message text must be non-empty and no longer than 4096 characters.');
  }
  return valid({ chatId: Number(input.chatId), text: input.text.trim() });
}

export function parsePointsAction(input: unknown): RequestValidation<PointsActionRequest> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  const action = input.action;
  if (action !== 'earn' && action !== 'redeem' && action !== 'convert') {
    return invalid('Invalid points action.');
  }
  if (!Number.isSafeInteger(input.points) || Number(input.points) < 1 || Number(input.points) > 1_000_000) {
    return invalid('points must be a positive integer no greater than 1,000,000.');
  }
  for (const field of ['reason', 'rewardName'] as const) {
    if (input[field] !== undefined && !isBoundedString(input[field], field === 'reason' ? 300 : 120)) {
      return invalid(`${field} must be a string within the supported length.`);
    }
  }
  if (input.creditWallet !== undefined && typeof input.creditWallet !== 'boolean') {
    return invalid('creditWallet must be a boolean.');
  }
  return valid({
    action,
    points: Number(input.points),
    ...(typeof input.reason === 'string' ? { reason: input.reason.trim() } : {}),
    ...(typeof input.rewardName === 'string' ? { rewardName: input.rewardName.trim() } : {}),
    ...(typeof input.creditWallet === 'boolean' ? { creditWallet: input.creditWallet } : {}),
  });
}

export function parseSettingsPatch(input: unknown): RequestValidation<Partial<WorkspaceSettings>> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  const settings: Partial<WorkspaceSettings> = {};

  if (input.organization !== undefined) {
    if (!isBoundedString(input.organization, 160, false)) {
      return invalid('organization must be a non-empty string of at most 160 characters.');
    }
    settings.organization = input.organization.trim();
  }
  if (input.domain !== undefined) {
    if (
      !isBoundedString(input.domain, 253, false) ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(input.domain.trim()) ||
      input.domain.includes('..')
    ) {
      return invalid('domain must be a valid hostname.');
    }
    settings.domain = input.domain.trim().toLowerCase();
  }
  if (input.plan !== undefined) {
    if (!isMemberOf(input.plan, PLANS)) {
      return invalid('plan is invalid.');
    }
    settings.plan = input.plan;
  }
  if (input.baseCurrency !== undefined) {
    if (!isMemberOf(input.baseCurrency, CURRENCIES)) {
      return invalid('baseCurrency is invalid.');
    }
    settings.baseCurrency = input.baseCurrency;
  }
  for (const field of ['twoFactorRequired', 'amlAutoScreening'] as const) {
    if (input[field] !== undefined) {
      if (typeof input[field] !== 'boolean') return invalid(`${field} must be a boolean.`);
      settings[field] = input[field];
    }
  }
  if (input.leadGeneration !== undefined) {
    if (!isRecord(input.leadGeneration)) return invalid('leadGeneration must be an object.');
    const config = input.leadGeneration;
    if (!isBoundedString(config.region, 120, false) || !isBoundedString(config.industry, 120, false)) return invalid('Lead generation region and industry are required.');
    if (!isFiniteNumberBetween(config.maxResults, 1, 100)) return invalid('Lead generation maxResults must be between 1 and 100.');
    if (!isFiniteNumberBetween(config.minimumScore, 0, 100)) return invalid('Lead generation minimumScore must be between 0 and 100.');
    if (typeof config.requireEmail !== 'boolean' || typeof config.requireWhatsApp !== 'boolean') return invalid('Lead generation contact requirements must be boolean.');
    settings.leadGeneration = { region: config.region.trim(), industry: config.industry.trim(), maxResults: Math.round(config.maxResults), minimumScore: Math.round(config.minimumScore), requireEmail: config.requireEmail, requireWhatsApp: config.requireWhatsApp };
  }
  if (Object.keys(settings).length === 0) {
    return invalid('At least one supported setting is required.');
  }
  return valid(settings);
}
