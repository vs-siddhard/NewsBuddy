import { APP, getFromDB, saveToDB } from '../state/appState.ts';
import {
  apiSummariseBatch,
  fetchNewsFeed,
  fetchRecommendedNews,
  refreshNewsFeed,
  type ClientNewsArticle,
  type ClientNewsFeedResponse,
} from '../services/apiClient.ts';
import { escapeHtml, formatExactTimestamp, formatRelativeTime, safeHttpUrl } from '../utils/sanitize.ts';
import { refreshIcons } from '../utils/icons.ts';
import { registerImpactBannerSync, toggleSaveArticle } from './readingList.ts';
import { shareContent, showToast } from './ui.ts';

let quickBriefHandler: ((headline: string) => void) | null = null;
let quickTrackHandler: ((headline: string) => void) | null = null;

export function registerNewsroomNavigators(
  onQuickBrief: (headline: string) => void,
  onQuickTrack: (headline: string) => void
): void {
  quickBriefHandler = onQuickBrief;
  quickTrackHandler = onQuickTrack;
  registerImpactBannerSync(syncImpactBannerSaveState);
}

export function updateCategoryButtons(): void {
  document.querySelectorAll('.news-cat-btn').forEach((btn) => {
    const isActive = btn.getAttribute('data-category') === APP.newsCategory;
    btn.classList.toggle('border-gold', isActive);
    btn.classList.toggle('text-gold', isActive);
    btn.classList.toggle('border-white/10', !isActive);
    btn.classList.toggle('text-secondary', !isActive);
  });
}

export function updatePersonalizationToggleUI(): void {
  const btn = document.getElementById('news-personalize-btn');
  const label = document.getElementById('news-personalize-label');
  if (!btn || !label) return;
  btn.classList.toggle('border-gold', APP.personalizationConsent);
  btn.classList.toggle('bg-gold/15', APP.personalizationConsent);
  btn.classList.toggle('text-gold', APP.personalizationConsent);
  btn.classList.toggle('border-white/10', !APP.personalizationConsent);
  label.textContent = APP.personalizationConsent ? 'Ranked For You: ON' : 'Smart Ranking: OFF';
}

export async function togglePersonalizationConsent(): Promise<void> {
  APP.personalizationConsent = !APP.personalizationConsent;
  await saveToDB('settings', 'personalizationConsent', APP.personalizationConsent).catch(() => undefined);
  updatePersonalizationToggleUI();
  showToast(
    APP.personalizationConsent
      ? 'Consent-based ranking enabled (affinity, recency & source diversity)'
      : 'Switched back to strict chronological feed',
    'info'
  );
  await renderNewsroom();
}

export function setNewsCategory(category: string): void {
  APP.newsCategory = category;
  APP.newsPage = 1;
  updateCategoryButtons();
  void renderNewsroom();
}

export function searchNewsroom(): void {
  const input = document.getElementById('news-search-input') as HTMLInputElement | null;
  APP.newsQuery = input ? input.value.trim() : '';
  APP.newsPage = 1;
  void renderNewsroom();
}

export function changeNewsPage(delta: number): void {
  const next = APP.newsPage + delta;
  if (next < 1 || next > APP.newsTotalPages) return;
  APP.newsPage = next;
  void renderNewsroom();
}

export async function refreshNewsroom(): Promise<void> {
  const icon = document.getElementById('news-refresh-icon');
  if (icon) icon.classList.add('animate-spin');
  try {
    const res = await refreshNewsFeed();
    APP.newsPage = 1;
    if (APP.newsCategory === 'all' && !APP.newsQuery && !APP.personalizationConsent) {
      applyFeedResponse(res, false);
    } else {
      await renderNewsroom();
    }
    showToast(`Feed refreshed (${res.sourcesSucceeded} sources active)`, 'success');
  } catch (err) {
    showToast((err as Error).message || 'Failed to refresh news feed', 'error');
  } finally {
    if (icon) icon.classList.remove('animate-spin');
  }
}

export function syncImpactBannerSaveState(article: ClientNewsArticle | null): void {
  const saveBtn = document.getElementById('impact-save-btn');
  const saveLabel = document.getElementById('impact-save-label');
  if (!saveBtn || !saveLabel) return;
  if (!article) {
    saveBtn.classList.add('hidden');
    return;
  }
  const isSaved = APP.savedArticleIds.has(article.id);
  saveBtn.classList.remove('hidden');
  saveBtn.classList.toggle('bg-gold/20', isSaved);
  saveBtn.classList.toggle('border-gold/50', isSaved);
  saveBtn.classList.toggle('text-gold', isSaved);
  saveLabel.textContent = isSaved ? 'Saved' : 'Save for Offline';
  const icon = saveBtn.querySelector('i');
  if (icon) icon.setAttribute('data-lucide', isSaved ? 'bookmark-check' : 'bookmark');
  refreshIcons();
}

export function toggleImpactBannerSave(): void {
  const topArticle = APP.newsArticles[0];
  if (topArticle) void toggleSaveArticle(topArticle);
}

function updateImpactBanner(article: ClientNewsArticle | null, isOfflineCache: boolean): void {
  const badge = document.getElementById('impact-badge-label');
  const meta = document.getElementById('impact-meta');
  const headline = document.getElementById('impact-headline');
  const summary = document.getElementById('impact-summary');
  const link = document.getElementById('impact-source-link') as HTMLAnchorElement | null;
  if (!badge || !meta || !headline || !summary || !link) return;

  if (!article) {
    badge.textContent = 'Feed Status';
    meta.textContent = '';
    headline.textContent = 'No matching articles in the current view';
    summary.textContent = 'Try clearing your search query, choosing another category, or refreshing the live feed.';
    link.classList.add('hidden');
    syncImpactBannerSaveState(null);
    return;
  }

  badge.textContent = isOfflineCache ? 'Offline Cached Headline' : `${article.category.toUpperCase()} • ${article.publisher}`;
  const pubLabel = article.publishedAt ? `Published ${formatRelativeTime(article.publishedAt)}` : 'Publication time unavailable';
  const retLabel = `Retrieved ${formatExactTimestamp(article.retrievedAt)}`;
  meta.textContent = `${pubLabel} • ${retLabel}`;
  headline.textContent = article.title;
  summary.textContent = article.description || 'Open the original publisher link to read the full report.';

  const safeUrl = safeHttpUrl(article.url);
  if (safeUrl) {
    link.href = safeUrl;
    link.classList.remove('hidden');
  } else {
    link.classList.add('hidden');
  }
  syncImpactBannerSaveState(article);
}

function updateFeedSentimentWidget(): void {
  const label = document.getElementById('sector-sentiment-label');
  const bar = document.getElementById('sector-sentiment-bar');
  if (!label || !bar) return;

  const { Bullish, Neutral, Bearish } = APP.sentimentCounts;
  const total = Bullish + Neutral + Bearish;
  if (total === 0) {
    const inCooldown = Date.now() < APP.aiCooldownUntil;
    label.textContent = inCooldown
      ? 'AI Quota Paused • Live Feed'
      : APP.aiAvailable
        ? 'Analyzing live feed...'
        : 'Source Excerpts Active';
    bar.style.width = '50%';
    bar.className = 'h-full bg-gold transition-all';
    return;
  }
  const score = Math.round((Bullish * 100 + Neutral * 50) / total);
  const dominant =
    Bullish >= Bearish && Bullish >= Neutral
      ? 'Bullish'
      : Bearish > Bullish && Bearish >= Neutral
        ? 'Bearish'
        : 'Neutral';
  label.textContent = `${dominant} (${score}%)`;
  bar.style.width = `${score}%`;
  bar.className = `h-full transition-all ${
    dominant === 'Bullish' ? 'bg-green-500' : dominant === 'Bearish' ? 'bg-red-500' : 'bg-gold'
  }`;
}

export function applyFeedResponse(data: ClientNewsFeedResponse, isOfflineCache: boolean): void {
  APP.newsArticles = data.articles || [];
  APP.newsMeta = data;
  APP.newsTotalPages = data.totalPages || 1;
  APP.newsPage = data.page || 1;
  APP.sentimentCounts = { Bullish: 0, Neutral: 0, Bearish: 0 };

  const freshnessBar = document.getElementById('news-freshness-bar');
  if (freshnessBar) {
    const statusLabels: Record<string, string> = {
      fresh: 'LIVE FRESH',
      cached: 'SERVER CACHED',
      stale_fallback: 'STALE FALLBACK',
      error: 'PROVIDER ERROR',
    };
    const statusText = isOfflineCache ? 'OFFLINE CACHE' : statusLabels[data.cacheStatus] || 'CACHED';
    const refreshedText = data.lastRefreshedAt ? formatExactTimestamp(data.lastRefreshedAt) : 'Not yet retrieved';
    const sourceStats =
      typeof data.sourcesSucceeded === 'number'
        ? `${data.sourcesSucceeded} sources ok${data.sourcesFailed ? ` • ${data.sourcesFailed} unavailable` : ''}`
        : 'Saved locally';
    const rankingTag = APP.personalizationConsent
      ? `<span class="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 font-bold">MMR RANKED</span>`
      : '';

    freshnessBar.innerHTML = `
      <span class="px-2 py-0.5 rounded-md bg-gold/15 text-gold font-bold">${escapeHtml(statusText)}</span>
      ${rankingTag}
      <span>Retrieved: ${escapeHtml(refreshedText)}</span>
      <span>•</span>
      <span>${escapeHtml(sourceStats)}</span>
      <span>•</span>
      <span>${escapeHtml(data.total ?? APP.newsArticles.length)} stories</span>
    `;
  }

  const errBanner = document.getElementById('news-error-banner');
  const errText = document.getElementById('news-error-text');
  if (errBanner && errText) {
    if (data.errorMessage) {
      errText.textContent = data.errorMessage;
      errBanner.classList.remove('hidden');
    } else {
      errBanner.classList.add('hidden');
    }
  }

  updateImpactBanner(APP.newsArticles[0] || null, isOfflineCache);
  renderNewsCards(APP.newsArticles, isOfflineCache);
  updateFeedSentimentWidget();

  const pag = document.getElementById('news-pagination');
  const pageInfo = document.getElementById('news-page-info');
  const prevBtn = document.getElementById('news-prev-btn') as HTMLButtonElement | null;
  const nextBtn = document.getElementById('news-next-btn') as HTMLButtonElement | null;
  if (pag && pageInfo && prevBtn && nextBtn) {
    if ((data.total || 0) > (data.limit || 12) && !APP.personalizationConsent) {
      pag.classList.remove('hidden');
      pageInfo.textContent = `Page ${APP.newsPage} of ${APP.newsTotalPages} (${data.total} retrieved articles)`;
      prevBtn.disabled = APP.newsPage <= 1;
      nextBtn.disabled = APP.newsPage >= APP.newsTotalPages;
    } else {
      pag.classList.add('hidden');
    }
  }
}

export async function renderNewsroom(): Promise<void> {
  const grid = document.getElementById('news-grid');
  if (grid) {
    grid.innerHTML = Array.from({ length: 6 })
      .map(
        () => `
        <div class="glass p-6 rounded-3xl border border-white/10 space-y-4 animate-pulse">
          <div class="h-3 w-32 bg-white/10 rounded"></div>
          <div class="h-6 w-full bg-white/10 rounded"></div>
          <div class="h-4 w-5/6 bg-white/5 rounded"></div>
          <div class="h-12 w-full bg-white/5 rounded"></div>
        </div>`
      )
      .join('');
  }

  try {
    APP.newsRankingReasons.clear();

    if (APP.personalizationConsent && APP.newsCategory === 'all' && !APP.newsQuery) {
      const [baseMeta, ranked] = await Promise.all([
        fetchNewsFeed({ page: 1, limit: 1 }),
        fetchRecommendedNews({
          consent: true,
          profession: APP.profession,
          preferredCategories: APP.newsCategory !== 'all' ? [APP.newsCategory] : ['business', 'economy', 'technology'],
          savedCategories: APP.readingList.map((r) => r.category),
          savedKeywords: APP.readingList.flatMap((r) => r.title.split(/\s+/).filter((w) => w.length >= 5)).slice(0, 25),
          limit: 12,
        }),
      ]);

      for (const item of ranked.items) {
        APP.newsRankingReasons.set(item.article.id, { score: item.score, reasons: item.reasons });
      }

      applyFeedResponse(
        {
          ...baseMeta,
          articles: ranked.items.map((i) => i.article),
          total: ranked.items.length,
          page: 1,
          limit: 12,
          totalPages: 1,
        },
        false
      );
      return;
    }

    const data = await fetchNewsFeed({
      category: APP.newsCategory,
      q: APP.newsQuery,
      page: APP.newsPage,
      limit: 12,
    });
    if (APP.newsCategory === 'all' && !APP.newsQuery && data.articles.length > 0) {
      saveToDB('cache', 'latestNewsFeed', data).catch(() => undefined);
    }
    applyFeedResponse(data, false);
  } catch (err) {
    const offlineCached = await getFromDB<ClientNewsFeedResponse>('cache', 'latestNewsFeed');
    if (offlineCached && Array.isArray(offlineCached.articles) && offlineCached.articles.length > 0) {
      applyFeedResponse(
        {
          ...offlineCached,
          errorMessage: 'Live feed unreachable right now. Showing previously retrieved cached articles.',
        },
        true
      );
    } else {
      applyFeedResponse(
        {
          articles: [],
          total: 0,
          page: 1,
          limit: 12,
          totalPages: 1,
          cacheStatus: 'error',
          lastRefreshedAt: null,
          sourcesSucceeded: 0,
          sourcesFailed: 0,
          errorMessage: (err as Error).message || 'Unable to load news feeds. Check your connection and try refreshing.',
        },
        false
      );
    }
  }
}

export function renderNewsCards(articles: ClientNewsArticle[], isOfflineCache: boolean): void {
  const grid = document.getElementById('news-grid');
  if (!grid) return;
  grid.innerHTML = '';

  if (!articles || articles.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full glass p-10 rounded-3xl border border-white/10 text-center space-y-3">
        <p class="text-lg font-bold headline">No articles found</p>
        <p class="text-xs text-secondary">Adjust your category or search query, or click Refresh Feed to retrieve the latest stories.</p>
      </div>
    `;
    return;
  }

  const fragment = document.createDocumentFragment();

  articles.forEach((article, i) => {
    const isSaved = APP.savedArticleIds.has(article.id);
    const rankMeta = APP.newsRankingReasons.get(article.id);
    const card = document.createElement('div');
    card.className = `news-card glass p-6 rounded-3xl border ${
      isSaved ? 'border-gold/40' : 'border-white/10'
    } hover-scale animate-fade-up relative overflow-hidden group flex flex-col justify-between`;
    card.style.animationDelay = `${Math.min(i, 8) * 0.05}s`;
    card.id = `news-card-${article.id}`;

    const safeUrl = safeHttpUrl(article.url);
    const pubRel = formatRelativeTime(article.publishedAt);
    const pubExact = formatExactTimestamp(article.publishedAt);
    const retExact = formatExactTimestamp(article.retrievedAt);
    const excerpt = article.description
      ? escapeHtml(article.description)
      : 'Open the original source link to read full coverage.';

    card.innerHTML = `
      <div>
        <div class="flex justify-between items-start gap-2 mb-3">
          <div class="space-y-0.5 min-w-0">
            <span class="text-[10px] font-bold text-gold uppercase tracking-widest block truncate">${escapeHtml(article.publisher)} • ${escapeHtml(article.category)}</span>
            <span class="text-[10px] text-secondary mono block" title="Published: ${escapeHtml(pubExact)} | Retrieved: ${escapeHtml(retExact)}">Pub ${escapeHtml(pubRel)} • Ret ${escapeHtml(formatRelativeTime(article.retrievedAt))}</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="saved-badge ${isSaved ? 'inline-flex' : 'hidden'} items-center gap-1 px-2 py-1 rounded-lg bg-gold/15 border border-gold/40 text-[10px] font-bold uppercase tracking-wider text-gold" title="Saved to offline Reading List">
              <i data-lucide="bookmark-check" class="w-3 h-3"></i>
              <span>Saved</span>
            </span>
            <div class="impact-badge w-8 h-8 rounded-lg bg-white/5 flex items-center justify-center text-xs font-bold text-gold shrink-0" title="AI Impact Score (1-10)">
              --
            </div>
          </div>
        </div>
        ${
          rankMeta
            ? `<div class="mb-2 flex items-center gap-2 text-[10px] text-emerald-400 mono">
                <span class="px-1.5 py-0.5 rounded bg-emerald-500/15 font-bold">Fit ${Math.round(rankMeta.score * 100)}%</span>
                <span class="truncate">${escapeHtml(rankMeta.reasons[0] || '')}</span>
              </div>`
            : ''
        }
        <h3 class="headline text-xl font-bold mb-3 leading-tight">
          ${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="hover:text-gold transition-colors">${escapeHtml(article.title)}</a>` : escapeHtml(article.title)}
        </h3>
        <div class="ai-summary-container space-y-2 mb-4">
          <p class="text-xs text-secondary leading-relaxed">${excerpt}</p>
          ${!isOfflineCache && APP.aiAvailable && i < 6 ? `<p class="text-[10px] text-gold/80 italic">Generating ${escapeHtml(APP.profession)} AI brief...</p>` : ''}
        </div>
        <div class="news-card-details space-y-2 border-t border-white/5 pt-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <i data-lucide="trending-up" class="w-3 h-3 text-gold"></i>
              <span class="text-[10px] font-bold uppercase text-gold tracking-widest">Strategic Impact</span>
            </div>
            ${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="text-[10px] text-gold hover:underline">Source ↗</a>` : ''}
          </div>
          <p class="why-matters text-xs text-secondary leading-relaxed">${escapeHtml(article.description ? 'Hovering shows AI strategic takeaways when available.' : 'Click Source to view original article.')}</p>
        </div>
      </div>

      <div class="news-card-actions flex gap-2 mt-5">
        <button data-action="brief" class="flex-1 py-2.5 rounded-xl bg-white/5 text-[10px] font-bold uppercase tracking-tighter hover:bg-gold hover:text-white transition-all">Brief</button>
        <button data-action="track" class="flex-1 py-2.5 rounded-xl bg-white/5 text-[10px] font-bold uppercase tracking-tighter hover:bg-gold hover:text-white transition-all">Track</button>
        <button data-action="save" class="p-2.5 rounded-xl ${isSaved ? 'bg-gold text-white' : 'bg-white/5 text-gold hover:bg-gold hover:text-white'} transition-all" title="${isSaved ? 'Remove from Reading List' : 'Save for offline reading'}" aria-pressed="${isSaved ? 'true' : 'false'}">
          <i data-lucide="${isSaved ? 'bookmark-check' : 'bookmark'}" class="w-4 h-4"></i>
        </button>
        <button data-action="dismiss" class="p-2.5 rounded-xl bg-white/5 text-secondary hover:bg-red-500/20 hover:text-red-500 transition-all" title="Dismiss">
          <i data-lucide="x" class="w-4 h-4"></i>
        </button>
        <button data-action="share" class="p-2.5 rounded-xl bg-white/5 text-gold hover:bg-gold hover:text-white transition-all" title="Share">
          <i data-lucide="share-2" class="w-4 h-4"></i>
        </button>
      </div>
    `;

    card.querySelector('[data-action="brief"]')?.addEventListener('click', () => quickBriefHandler?.(article.title));
    card.querySelector('[data-action="track"]')?.addEventListener('click', () => quickTrackHandler?.(article.title));
    card.querySelector('[data-action="save"]')?.addEventListener('click', () => void toggleSaveArticle(article));
    card.querySelector('[data-action="dismiss"]')?.addEventListener('click', () => dismissCard(article.id));
    card.querySelector('[data-action="share"]')?.addEventListener('click', () =>
      void shareContent(article.title, `${article.publisher}: ${article.description || article.title}`, article.url)
    );

    fragment.appendChild(card);
  });

  grid.appendChild(fragment);
  refreshIcons();

  const canAutoSummarise = !isOfflineCache && APP.aiAvailable && Date.now() >= APP.aiCooldownUntil;
  if (canAutoSummarise && articles.length > 0) {
    void loadAiSummariesBatch(articles.slice(0, 6));
  }
}

async function loadAiSummariesBatch(articles: ClientNewsArticle[]): Promise<void> {
  try {
    const data = await apiSummariseBatch({
      articles: articles.map((a) => ({
        id: a.id,
        title: a.title,
        description: a.description,
        publisher: a.publisher,
        publishedAt: a.publishedAt,
      })),
      profession: APP.profession,
    });

    const byId = new Map((data.items || []).map((item) => [item.id, item]));
    articles.forEach((article) => {
      const card = document.getElementById(`news-card-${article.id}`);
      if (!card) return;
      const summaryItem = byId.get(article.id);
      const summaryContainer = card.querySelector('.ai-summary-container');
      if (!summaryItem) {
        if (summaryContainer) {
          summaryContainer.innerHTML = `<p class="text-xs text-secondary leading-relaxed">${escapeHtml(article.description || 'Open original source to read full coverage.')}</p>`;
        }
        return;
      }

      if (summaryContainer) {
        summaryContainer.innerHTML = `<p class="text-xs text-secondary leading-relaxed">${escapeHtml(summaryItem.summary)}</p>`;
      }

      const whyMatters = card.querySelector('.why-matters');
      if (whyMatters) whyMatters.textContent = summaryItem.whyMatters;

      const impactBadge = card.querySelector('.impact-badge');
      if (impactBadge) {
        impactBadge.textContent = String(summaryItem.impact ?? '--');
        impactBadge.classList.add((summaryItem.impact ?? 0) >= 7 ? 'bg-gold/20' : 'bg-white/5');
      }

      if (summaryItem.sentiment === 'Bullish' || summaryItem.sentiment === 'Neutral' || summaryItem.sentiment === 'Bearish') {
        APP.sentimentCounts[summaryItem.sentiment] += 1;
      }

      APP.articleAiCache.set(article.id, {
        summary: summaryItem.summary,
        whyMatters: summaryItem.whyMatters,
        impact: summaryItem.impact,
        sentiment: summaryItem.sentiment,
        profession: APP.profession,
      });

      if (APP.savedArticleIds.has(article.id)) {
        const existing = APP.readingList.find((item) => item.id === article.id);
        if (existing) {
          const enriched = {
            ...existing,
            aiSummary: summaryItem.summary || existing.aiSummary,
            whyMatters: summaryItem.whyMatters || existing.whyMatters,
            impact: summaryItem.impact ?? existing.impact,
            sentiment: summaryItem.sentiment || existing.sentiment,
            profession: APP.profession,
          };
          const idx = APP.readingList.findIndex((item) => item.id === article.id);
          if (idx !== -1) APP.readingList[idx] = enriched;
          saveToDB('readingList', article.id, enriched).catch(() => undefined);
        }
      }
    });
    updateFeedSentimentWidget();
  } catch (e) {
    const err = e as Error & { code?: string; status?: number; retryAfterSec?: number };
    if (err.code === 'AI_NOT_CONFIGURED') APP.aiAvailable = false;
    if (err.code === 'AI_QUOTA_EXCEEDED' || err.status === 429) {
      APP.aiCooldownUntil = Date.now() + (err.retryAfterSec || 60) * 1000;
    }
    articles.forEach((article) => {
      const card = document.getElementById(`news-card-${article.id}`);
      const summaryContainer = card?.querySelector('.ai-summary-container');
      if (summaryContainer) {
        summaryContainer.innerHTML = `<p class="text-xs text-secondary leading-relaxed">${escapeHtml(article.description || 'Open original source to read full coverage.')}</p>`;
      }
    });
    updateFeedSentimentWidget();
  }
}

export function dismissCard(id: string): void {
  const card = document.getElementById(`news-card-${id}`);
  if (!card) return;
  card.style.transform = 'scale(0.9) translateY(20px)';
  card.style.opacity = '0';
  setTimeout(() => {
    card.remove();
    showToast('Story dismissed', 'info');
  }, 280);
}
