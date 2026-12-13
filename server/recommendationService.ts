import type { NewsArticle } from './newsService.ts';
import { recordUsageStat } from './middleware/telemetry.ts';

export interface RecommendationRequest {
  consent: boolean;
  profession?: string;
  preferredCategories?: string[];
  savedCategories?: string[];
  savedKeywords?: string[];
  limit?: number;
}

export interface ScoredArticle {
  article: NewsArticle;
  score: number;
  breakdown: {
    categoryAffinity: number;
    recency: number;
    professionFit: number;
    diversityAdjustment: number;
  };
  reasons: string[];
}

export interface RecommendationResponse {
  consentApplied: boolean;
  strategy: 'consent-personalized-mmr' | 'chronological-default';
  totalEvaluated: number;
  items: ScoredArticle[];
}

export interface RankingEvaluationMetrics {
  k: number;
  precisionAtK: number;
  recallAtK: number;
  ndcgAtK: number;
  relevantInTopK: number;
  totalRelevant: number;
}

const PROFESSION_LEXICON: Record<string, string[]> = {
  investor: ['earnings', 'profit', 'revenue', 'nifty', 'sensex', 'stock', 'equity', 'dividend', 'ipo', 'valuation', 'rbi', 'yield', 'bond', 'rate'],
  founder: ['startup', 'funding', 'venture', 'seed', 'series', 'ai', 'product', 'growth', 'saas', 'scale', 'acquisition', 'unicorn', 'founder'],
  analyst: ['gdp', 'inflation', 'cpi', 'forecast', 'margin', 'fiscal', 'macro', 'index', 'quarterly', 'guidance', 'exports', 'policy', 'trade'],
  student: ['education', 'iit', 'university', 'research', 'science', 'career', 'ai', 'economy', 'policy', 'technology', 'innovation', 'skill'],
};

function round(val: number, decimals = 4): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

export function rankRecommendedArticles(
  articles: NewsArticle[],
  req: RecommendationRequest,
  nowMs = Date.now()
): RecommendationResponse {
  recordUsageStat('recommendationRequests');
  const limit = Math.min(30, Math.max(1, Math.floor(req.limit ?? 12)));

  if (!req.consent) {
    return {
      consentApplied: false,
      strategy: 'chronological-default',
      totalEvaluated: articles.length,
      items: articles.slice(0, limit).map((article) => ({
        article,
        score: 1,
        breakdown: {
          categoryAffinity: 0,
          recency: 1,
          professionFit: 0,
          diversityAdjustment: 0,
        },
        reasons: ['Chronological order (personalization consent off)'],
      })),
    };
  }

  const preferredCats = new Set((req.preferredCategories ?? []).map((c) => c.toLowerCase()));
  const savedCatCounts = new Map<string, number>();
  for (const cat of req.savedCategories ?? []) {
    const key = cat.toLowerCase();
    savedCatCounts.set(key, (savedCatCounts.get(key) ?? 0) + 1);
  }
  const savedKwSet = new Set((req.savedKeywords ?? []).map((k) => k.toLowerCase()).filter((k) => k.length >= 3));
  const profKey = (req.profession || 'investor').toLowerCase();
  const profTerms = PROFESSION_LEXICON[profKey] ?? PROFESSION_LEXICON.investor;

  const baseCandidates = articles.map((article) => {
    const reasons: string[] = [];

    // 1. Category & keyword affinity [0..1]
    let catScore = 0.25;
    if (preferredCats.has(article.category.toLowerCase())) {
      catScore += 0.55;
      reasons.push(`Matches preferred ${article.category} beat`);
    }
    const savedCount = savedCatCounts.get(article.category.toLowerCase()) ?? 0;
    if (savedCount > 0) {
      catScore += Math.min(0.35, savedCount * 0.12);
      reasons.push(`Aligns with Reading List (${article.category})`);
    }
    const text = `${article.title} ${article.description} ${article.keywords.join(' ')}`.toLowerCase();
    let kwHits = 0;
    for (const kw of savedKwSet) {
      if (text.includes(kw)) kwHits += 1;
    }
    if (kwHits > 0) {
      catScore += Math.min(0.2, kwHits * 0.08);
    }
    catScore = Math.min(1, catScore);

    // 2. Exponential recency decay (18h half-life) [0..1]
    const ts = article.publishedAt ? Date.parse(article.publishedAt) : Date.parse(article.retrievedAt);
    const ageHours = Number.isFinite(ts) ? Math.max(0, (nowMs - ts) / 3600000) : 24;
    const recency = Math.exp((-Math.LN2 * ageHours) / 18);
    if (ageHours <= 4) reasons.push('Fresh coverage (<4h)');

    // 3. Profession lexical alignment [0..1]
    let profHits = 0;
    for (const term of profTerms) {
      if (text.includes(term)) profHits += 1;
    }
    const professionFit = Math.min(1, profHits / 3);
    if (profHits >= 2) reasons.push(`High ${profKey} signal`);

    const baseScore = 0.45 * catScore + 0.35 * recency + 0.2 * professionFit;
    return {
      article,
      baseScore,
      categoryAffinity: round(catScore, 3),
      recency: round(recency, 3),
      professionFit: round(professionFit, 3),
      reasons: reasons.length > 0 ? reasons : ['Balanced relevance & recency'],
    };
  });

  // Greedy MMR-style source diversity selection: penalizes repeated publishers in top-K
  const remaining = [...baseCandidates];
  const selected: ScoredArticle[] = [];
  const publisherCounts = new Map<string, number>();

  while (selected.length < limit && remaining.length > 0) {
    let bestIdx = 0;
    let bestAdjusted = Number.NEGATIVE_INFINITY;
    let bestPenalty = 0;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const priorFromPublisher = publisherCounts.get(cand.article.publisher) ?? 0;
      const penalty = Math.min(0.32, priorFromPublisher * 0.11);
      const adjusted = cand.baseScore - penalty;
      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIdx = i;
        bestPenalty = penalty;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    publisherCounts.set(chosen.article.publisher, (publisherCounts.get(chosen.article.publisher) ?? 0) + 1);

    selected.push({
      article: chosen.article,
      score: round(Math.max(0, bestAdjusted), 4),
      breakdown: {
        categoryAffinity: chosen.categoryAffinity,
        recency: chosen.recency,
        professionFit: chosen.professionFit,
        diversityAdjustment: round(-bestPenalty, 3),
      },
      reasons: chosen.reasons,
    });
  }

  return {
    consentApplied: true,
    strategy: 'consent-personalized-mmr',
    totalEvaluated: articles.length,
    items: selected,
  };
}

export function evaluateRankingMetrics(
  rankedIds: string[],
  relevantIds: string[],
  k = 10
): RankingEvaluationMetrics {
  const safeK = Math.max(1, Math.floor(k));
  const relevantSet = new Set(relevantIds);
  const topK = rankedIds.slice(0, safeK);

  let hits = 0;
  let dcg = 0;
  for (let i = 0; i < topK.length; i++) {
    if (relevantSet.has(topK[i])) {
      hits += 1;
      dcg += 1 / Math.log2(i + 2);
    }
  }

  const idealHits = Math.min(safeK, relevantSet.size);
  let idcg = 0;
  for (let i = 0; i < idealHits; i++) {
    idcg += 1 / Math.log2(i + 2);
  }

  const precisionAtK = topK.length > 0 ? hits / topK.length : 0;
  const recallAtK = relevantSet.size > 0 ? hits / relevantSet.size : 0;
  const ndcgAtK = idcg > 0 ? dcg / idcg : 0;

  return {
    k: safeK,
    precisionAtK: round(precisionAtK, 4),
    recallAtK: round(recallAtK, 4),
    ndcgAtK: round(ndcgAtK, 4),
    relevantInTopK: hits,
    totalRelevant: relevantSet.size,
  };
}
