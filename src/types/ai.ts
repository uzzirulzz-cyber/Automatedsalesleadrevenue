// src/types/ai.ts — AI insight report type
// Extracted from src/types.ts (Phase 1: module separation)

export interface AiInsightReport {
  summary: string;
  leadQualityPct: number;
  campaignRoiPct: number;
  projectedGrowthPct: number;
  recommendations: Array<{
    title: string;
    impact: string;
    module: string;
  }>;
  generatedAt: string;
}
