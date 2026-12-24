// server/salesflow/scoring.ts — explainable rule-based lead scoring.
// Every point is attributable to a named signal with a human-readable reason so
// a rep can see exactly which fields moved the score.

import type { ConsentRecord, LeadScoreResult, ScoreSignal, UtmParams } from '../../src/types.ts';

export interface ScorableLead {
  name?: string;
  company?: string;
  email?: string;
  phone?: string;
  website?: string;
  industry?: string;
  country?: string;
  notes?: string;
  source?: string;
  dealValue?: number;
  utm?: UtmParams;
  consent?: ConsentRecord;
  optOut?: boolean;
}

/** Source intent weights. Signal maxima sum to exactly 100 so tiers are readable. */
const SOURCE_POINTS: Record<string, number> = {
  referral: 18,
  demo_request: 17,
  'website-form': 15,
  partner: 13,
  webinar: 11,
  event: 9,
  import: 7,
  purchased_list: 4,
  cold_scrape: 2,
};
const SOURCE_DEFAULT = 8;
const MAX_SOURCE = 18;

const FREE_MAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'gmx.com',
  'mail.ru',
  'yandex.com',
  'aol.com',
]);

const TARGET_INDUSTRIES = new Set([
  'technology',
  'fintech',
  'logistics',
  'retail',
  'healthcare',
  'education',
  'media',
  'hospitality',
  'professional services',
  'manufacturing',
]);

const GENERIC_COMPANY_WORDS = new Set(['n/a', 'na', 'unknown', 'test', 'sample', 'individual', 'self']);

export function emailDomain(email?: string): string {
  if (!email || !email.includes('@')) return '';
  return email.split('@')[1].trim().toLowerCase();
}

function hostOf(url?: string): string {
  if (!url) return '';
  return url
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .trim()
    .toLowerCase();
}

export function scoreLeadRules(lead: ScorableLead): LeadScoreResult {
  const signals: ScoreSignal[] = [];
  const add = (code: string, label: string, points: number, max: number, reason: string) => {
    signals.push({ code, label, points: Math.max(0, Math.min(max, points)), max, reason });
  };

  if (lead.optOut || lead.consent?.status === 'denied') {
    add(
      'contact_gate',
      'Opt-out / consent denied',
      0,
      18,
      'Contact is not permitted, so scoring is gated to 0.',
    );
    return {
      total: 0,
      tier: 'cold',
      signals,
      method: 'flow-rules-v1',
    };
  }

  const source = (lead.source || '').trim().toLowerCase();
  add(
    'source_intent',
    'Source intent',
    source ? (SOURCE_POINTS[source] ?? SOURCE_DEFAULT) : 0,
    MAX_SOURCE,
    source
      ? `Source "${source}" is weighted at ${SOURCE_POINTS[source] ?? SOURCE_DEFAULT}.`
      : 'No source recorded.',
  );

  const utm = lead.utm || {};
  const utmKeys = (['source', 'medium', 'campaign', 'term', 'content'] as const).filter(
    (k) => typeof utm[k] === 'string' && (utm[k] as string).trim(),
  );
  add(
    'utm_attribution',
    'Campaign attribution',
    Math.min(8, utmKeys.length * 2),
    8,
    utmKeys.length ? `UTM parameters present: ${utmKeys.join(', ')}.` : 'No UTM parameters captured.',
  );

  const consent = lead.consent?.status || 'unknown';
  add(
    'consent',
    'Marketing consent',
    consent === 'granted' ? 10 : consent === 'unknown' ? 2 : 0,
    10,
    consent === 'granted'
      ? 'Consent recorded'
      : consent === 'unknown'
        ? 'Consent not recorded yet — outreach needs an explicit grant.'
        : 'Consent denied.',
  );

  const company = (lead.company || '').trim();
  const companyOk = company.length > 1 && !GENERIC_COMPANY_WORDS.has(company.toLowerCase());
  add(
    'company_identity',
    'Named company',
    companyOk ? 6 : 0,
    6,
    companyOk ? `Company "${company}".` : 'No usable company name.',
  );

  const domain = emailDomain(lead.email);
  const businessMail = Boolean(domain) && !FREE_MAIL_DOMAINS.has(domain);
  const websiteHost = hostOf(lead.website);
  const mailMatchesSite =
    Boolean(domain) && Boolean(websiteHost) && (domain === websiteHost || domain.endsWith(`.${websiteHost}`));
  add(
    'business_email_domain',
    'Business email domain',
    businessMail ? (mailMatchesSite ? 14 : 10) : domain ? 0 : 2,
    14,
    businessMail
      ? mailMatchesSite
        ? `Company domain (${domain}) matches the website.`
        : 'Non-free email domain.'
      : domain
        ? 'Free mailbox domain — weaker B2B fit.'
        : 'No email captured.',
  );

  const phone = (lead.phone || '').replace(/[^\d+]/g, '');
  add(
    'direct_contact',
    'Direct phone contact',
    phone.replace('+', '').length >= 8 ? 10 : 0,
    10,
    phone.replace('+', '').length >= 8 ? 'A dialable phone number is on file.' : 'No dialable phone number.',
  );

  add(
    'site_presence',
    'Website on file',
    websiteHost ? 6 : 0,
    6,
    websiteHost ? websiteHost : 'No website on file.',
  );

  const industry = (lead.industry || '').trim().toLowerCase();
  const fit = TARGET_INDUSTRIES.has(industry);
  add(
    'industry_fit',
    'Industry fit',
    fit ? 8 : industry ? 3 : 0,
    8,
    fit
      ? `"${industry}" is a target vertical.`
      : industry
        ? `"${industry}" is outside the core verticals.`
        : 'No industry recorded.',
  );

  const value = Number(lead.dealValue || 0);
  add(
    'budget_signal',
    'Stated deal value',
    value >= 5000 ? 10 : value > 0 ? 6 : 0,
    10,
    value > 0 ? `Deal value ${value} recorded.` : 'No deal value yet.',
  );

  const notes = (lead.notes || '').trim();
  add(
    'qualifying_notes',
    'Qualifying context',
    notes.length >= 140 ? 10 : notes.length >= 40 ? 6 : notes.length ? 2 : 0,
    10,
    notes.length ? `${notes.length} characters of context captured.` : 'No notes captured.',
  );

  const total = Math.max(
    0,
    Math.min(
      100,
      signals.reduce((sum, s) => sum + s.points, 0),
    ),
  );
  const tier: LeadScoreResult['tier'] = total >= 70 ? 'hot' : total >= 40 ? 'warm' : 'cold';
  return { total, tier, signals, method: 'flow-rules-v1' };
}

/** Stage suggested by the score, mapped onto the existing CRM lead stages. */
export function stageForScore(total: number): import('../../src/types.ts').LeadStage {
  return total >= 70 ? 'Qualified' : total >= 40 ? 'Contacted' : 'New';
}
