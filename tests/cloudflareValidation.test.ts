import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  cloudflareBucketBody,
  cloudflareBucketQuery,
  cloudflareDnsParams,
  cloudflareDnsRecordBody,
  cloudflareDomainQuery,
  cloudflareZoneBody,
  cloudflareZoneIdBody,
} from '../server/schemas/cloudflare.ts';

describe('cloudflare schemas', () => {
  describe('cloudflareDomainQuery', () => {
    it('accepts a valid domain', () => {
      const result = cloudflareDomainQuery.safeParse({ domain: 'example.com' });
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.domain).toBe('example.com');
    });

    it('accepts no domain', () => {
      const result = cloudflareDomainQuery.safeParse({});
      expect(result.success).toBe(true);
    });

    it('rejects an empty domain', () => {
      const result = cloudflareDomainQuery.safeParse({ domain: '' });
      expect(result.success).toBe(false);
    });

    it('rejects extra properties', () => {
      const result = cloudflareDomainQuery.safeParse({ domain: 'example.com', extra: 'nope' });
      expect(result.success).toBe(false);
    });
  });

  describe('cloudflareZoneBody', () => {
    it('accepts a valid domain', () => {
      const result = cloudflareZoneBody.safeParse({ domain: 'playbeat.digital' });
      expect(result.success).toBe(true);
    });

    it('accepts no domain (defaults applied by handler)', () => {
      const result = cloudflareZoneBody.safeParse({});
      expect(result.success).toBe(true);
    });

    it('rejects an empty domain', () => {
      const result = cloudflareZoneBody.safeParse({ domain: '' });
      expect(result.success).toBe(false);
    });
  });

  describe('cloudflareDnsRecordBody', () => {
    it('accepts a complete DNS record', () => {
      const result = cloudflareDnsRecordBody.safeParse({
        zoneId: 'zone-123',
        type: 'A',
        name: 'www',
        content: '1.2.3.4',
        proxied: true,
        ttl: 3600,
      });
      expect(result.success).toBe(true);
    });

    it('accepts minimal required fields', () => {
      const result = cloudflareDnsRecordBody.safeParse({
        zoneId: 'zone-123',
        name: 'www',
        content: '1.2.3.4',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.type).toBe('A');
      }
    });

    it('rejects missing zoneId', () => {
      const result = cloudflareDnsRecordBody.safeParse({ name: 'www', content: '1.2.3.4' });
      expect(result.success).toBe(false);
    });

    it('rejects invalid record type', () => {
      const result = cloudflareDnsRecordBody.safeParse({
        zoneId: 'zone-123',
        type: 'INVALID',
        name: 'www',
        content: '1.2.3.4',
      });
      expect(result.success).toBe(false);
    });

    it('rejects empty name', () => {
      const result = cloudflareDnsRecordBody.safeParse({
        zoneId: 'zone-123',
        name: '',
        content: '1.2.3.4',
      });
      expect(result.success).toBe(false);
    });

    it('rejects extra properties', () => {
      const result = cloudflareDnsRecordBody.safeParse({
        zoneId: 'zone-123',
        name: 'www',
        content: '1.2.3.4',
        extra: 'nope',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('cloudflareDnsParams', () => {
    it('accepts valid zoneId and recordId', () => {
      const result = cloudflareDnsParams.safeParse({ zoneId: 'zone-123', recordId: 'record-456' });
      expect(result.success).toBe(true);
    });

    it('rejects missing zoneId', () => {
      const result = cloudflareDnsParams.safeParse({ recordId: 'record-456' });
      expect(result.success).toBe(false);
    });

    it('rejects missing recordId', () => {
      const result = cloudflareDnsParams.safeParse({ zoneId: 'zone-123' });
      expect(result.success).toBe(false);
    });
  });

  describe('cloudflareZoneIdBody', () => {
    it('accepts a valid zoneId', () => {
      const result = cloudflareZoneIdBody.safeParse({ zoneId: 'zone-123' });
      expect(result.success).toBe(true);
    });

    it('rejects missing zoneId', () => {
      const result = cloudflareZoneIdBody.safeParse({});
      expect(result.success).toBe(false);
    });
  });

  describe('cloudflareBucketBody', () => {
    it('accepts a valid bucket name', () => {
      const result = cloudflareBucketBody.safeParse({ name: 'my-bucket' });
      expect(result.success).toBe(true);
    });

    it('rejects empty name', () => {
      const result = cloudflareBucketBody.safeParse({ name: '' });
      expect(result.success).toBe(false);
    });

    it('rejects name too long', () => {
      const result = cloudflareBucketBody.safeParse({ name: 'a'.repeat(64) });
      expect(result.success).toBe(false);
    });
  });

  describe('cloudflareBucketQuery', () => {
    it('accepts a valid bucket', () => {
      const result = cloudflareBucketQuery.safeParse({ bucket: 'my-bucket' });
      expect(result.success).toBe(true);
    });

    it('accepts no bucket', () => {
      const result = cloudflareBucketQuery.safeParse({});
      expect(result.success).toBe(true);
    });

    it('rejects extra properties', () => {
      const result = cloudflareBucketQuery.safeParse({ bucket: 'my-bucket', extra: 'nope' });
      expect(result.success).toBe(false);
    });
  });
});
