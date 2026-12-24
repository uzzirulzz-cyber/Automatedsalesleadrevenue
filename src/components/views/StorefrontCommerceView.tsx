// src/components/views/StorefrontCommerceView.tsx — barrel re-export
// Phase 1: storefront panels split into focused modules under src/components/storefront/.
// Public API is unchanged; imports from './views/StorefrontCommerceView' still work.
export { StorefrontCommerceView } from '../storefront/StorefrontCommerceView';
export type { StorefrontCommerceViewProps } from '../storefront/StorefrontCommerceView';
