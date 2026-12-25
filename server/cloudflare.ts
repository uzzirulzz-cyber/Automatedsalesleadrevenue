/**
 * Backward-compatible façade for the Cloudflare provider adapter, which now
 * lives in server/providers/cloudflare/. This module only re-exports the
 * public surface; all behavior and signatures are unchanged.
 */
export {
  getCloudflareOverview,
  ensureCloudflareZone,
  createCloudflareDnsRecord,
  deleteCloudflareDnsRecord,
  purgeCloudflareCache,
  createR2Bucket,
  listR2Objects,
  putR2Object,
} from './providers/cloudflare/zonesDnsR2.ts';
export {
  getCloudflareEcosystemData,
  updateCloudflareAgentLeadStage,
  updateCloudflareAgentLeadEmail,
} from './providers/cloudflare/ecosystem.ts';
