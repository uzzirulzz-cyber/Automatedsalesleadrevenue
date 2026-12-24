import { expect, it } from 'vitest';
import { leadCsv } from '../src/lib/leadCsv';
const row = {
  id: 1,
  name: 'Pat',
  company: 'A, "B"',
  email: 'p@example.test',
  phone: '+15550123',
  country: 'US',
  industry: 'Design',
  stage: 'New',
  score: 0,
  dealValue: -10,
} as const;
it('preserves commas, quotes, line breaks, signed numbers and leading plus in phone text', () => {
  const csv = leadCsv([{ ...row, name: 'Pat\nLee' }]);
  expect(csv).toContain('"A, ""B"""');
  expect(csv).toContain('"Pat\nLee"');
  expect(csv).toContain('"\'+15550123"');
  expect(csv).toContain('"0","-10","Local"');
  expect(leadCsv([]).split(',')).toHaveLength(12);
});
it.each(['=1+1', '   @sum', '-1+2', '+1', '\tvalue', '\rvalue'])(
  'quotes spreadsheet expressions as text (%j)',
  (name) => {
    expect(leadCsv([{ ...row, name }])).toContain('"\'' + name + '"');
  },
);
