import type { Lead } from '../types';
type ExportLead = Pick<
  Lead,
  | 'id'
  | 'externalId'
  | 'name'
  | 'company'
  | 'email'
  | 'phone'
  | 'country'
  | 'industry'
  | 'stage'
  | 'score'
  | 'dealValue'
  | 'source'
>;

// Quoting handles delimiters but spreadsheets can still interpret text as formulas.
function csvCell(value: string | number) {
  const text = String(value);
  const prefix = typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+@-])/.test(text) ? "'" : '';
  return '"' + prefix + text.replace(/"/g, '""') + '"';
}
export function leadCsv(leads: readonly ExportLead[]) {
  const headers = [
    'ID',
    'ExternalID',
    'Name',
    'Company',
    'Email',
    'Phone',
    'Country',
    'Industry',
    'Stage',
    'Score',
    'DealValue',
    'Source',
  ];
  const rows = leads.map((l) =>
    [
      l.id,
      l.externalId || '',
      l.name,
      l.company,
      l.email,
      l.phone,
      l.country,
      l.industry,
      l.stage,
      l.score,
      l.dealValue,
      l.source || 'Local',
    ]
      .map(csvCell)
      .join(','),
  );
  return [headers.join(','), ...rows].join('\n');
}
