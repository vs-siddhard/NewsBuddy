import {
  APP,
  deleteFromDB,
  saveToDB,
  updateReadingListBadge,
  type SavedReadingItem,
} from '../state/appState.ts';
import type { ClientNewsArticle } from '../services/apiClient.ts';
import { escapeHtml, formatExactTimestamp, formatRelativeTime, safeHttpUrl } from '../utils/sanitize.ts';
import { refreshIcons } from '../utils/icons.ts';
import { shareContent, showToast, speakText } from './ui.ts';

let onSyncBannerCallback: ((article: ClientNewsArticle | null) => void) | null = null;

export function registerImpactBannerSync(cb: (article: ClientNewsArticle | null) => void): void {
  onSyncBannerCallback = cb;
}

export function syncNewsroomCardSavedState(articleId: string): void {
  const isSaved = APP.savedArticleIds.has(articleId);
  const card = document.getElementById(`news-card-${articleId}`);
  if (card) {
    card.classList.toggle('border-gold/40', isSaved);
    card.classList.toggle('border-white/10', !isSaved);
    const badge = card.querySelector('.saved-badge');
    if (badge) {
      badge.classList.toggle('inline-flex', isSaved);
      badge.classList.toggle('hidden', !isSaved);
    }
    const btn = card.querySelector<HTMLButtonElement>('[data-action="save"]');
    if (btn) {
      btn.setAttribute('title', isSaved ? 'Remove from Reading List' : 'Save for offline reading');
      btn.setAttribute('aria-pressed', isSaved ? 'true' : 'false');
      btn.className = `p-2.5 rounded-xl ${
        isSaved ? 'bg-gold text-white' : 'bg-white/5 text-gold hover:bg-gold hover:text-white'
      } transition-all`;
      btn.innerHTML = `<i data-lucide="${isSaved ? 'bookmark-check' : 'bookmark'}" class="w-4 h-4"></i>`;
    }
  }
  if (APP.newsArticles[0] && APP.newsArticles[0].id === articleId && onSyncBannerCallback) {
    onSyncBannerCallback(APP.newsArticles[0]);
  }
  refreshIcons();
}

export async function toggleSaveArticle(article: ClientNewsArticle): Promise<void> {
  if (!article || !article.id) return;
  try {
    if (APP.savedArticleIds.has(article.id)) {
      await deleteFromDB('readingList', article.id);
      APP.savedArticleIds.delete(article.id);
      APP.readingList = APP.readingList.filter((item) => item.id !== article.id);
      updateReadingListBadge();
      syncNewsroomCardSavedState(article.id);
      if (APP.currentModule === 'reading-list') renderReadingList();
      showToast('Removed from Reading List', 'info');
      return;
    }

    const aiMeta = APP.articleAiCache.get(article.id) || null;
    const record: SavedReadingItem = {
      id: article.id,
      title: article.title,
      description: article.description || '',
      publisher: article.publisher || 'Publisher',
      category: article.category || 'general',
      url: article.url || '',
      publishedAt: article.publishedAt || null,
      retrievedAt: article.retrievedAt || new Date().toISOString(),
      savedAt: new Date().toISOString(),
      aiSummary: aiMeta?.summary || null,
      whyMatters: aiMeta?.whyMatters || null,
      impact: aiMeta?.impact ?? null,
      sentiment: aiMeta?.sentiment || null,
      profession: aiMeta?.profession || APP.profession,
      read: false,
    };

    await saveToDB('readingList', article.id, record);
    APP.savedArticleIds.add(article.id);
    APP.readingList = [record, ...APP.readingList.filter((item) => item.id !== article.id)];
    updateReadingListBadge();
    syncNewsroomCardSavedState(article.id);
    if (APP.currentModule === 'reading-list') renderReadingList();
    showToast('Saved to Reading List for offline reading', 'success');
  } catch {
    showToast('Could not update offline Reading List', 'error');
  }
}

export function setReadingFilter(filter: 'all' | 'unread' | 'read'): void {
  APP.readingFilter = filter;
  document.querySelectorAll('.reading-filter-btn').forEach((btn) => {
    const active = btn.getAttribute('data-reading-filter') === filter;
    btn.classList.toggle('border-gold', active);
    btn.classList.toggle('text-gold', active);
    btn.classList.toggle('border-white/10', !active);
    btn.classList.toggle('text-secondary', !active);
  });
  renderReadingList();
}

export async function toggleArticleReadState(articleId: string): Promise<void> {
  const item = APP.readingList.find((entry) => entry.id === articleId);
  if (!item) return;
  item.read = !item.read;
  await saveToDB('readingList', articleId, item);
  renderReadingList();
  if (APP.activeReaderArticleId === articleId) {
    openOfflineReader(articleId);
  }
  showToast(item.read ? 'Marked as read' : 'Marked as unread', 'info');
}

export async function removeFromReadingList(articleId: string): Promise<void> {
  await deleteFromDB('readingList', articleId);
  APP.savedArticleIds.delete(articleId);
  APP.readingList = APP.readingList.filter((item) => item.id !== articleId);
  updateReadingListBadge();
  syncNewsroomCardSavedState(articleId);
  if (APP.activeReaderArticleId === articleId) closeOfflineReader();
  renderReadingList();
  showToast('Removed from Reading List', 'info');
}

export async function clearReadArticles(): Promise<void> {
  const readItems = APP.readingList.filter((item) => item.read);
  if (readItems.length === 0) return;
  for (const item of readItems) {
    await deleteFromDB('readingList', item.id);
    APP.savedArticleIds.delete(item.id);
    syncNewsroomCardSavedState(item.id);
  }
  APP.readingList = APP.readingList.filter((item) => !item.read);
  updateReadingListBadge();
  renderReadingList();
  showToast(`Cleared ${readItems.length} read article${readItems.length === 1 ? '' : 's'}`, 'info');
}

export function openOfflineReader(articleId: string): void {
  const item = APP.readingList.find((entry) => entry.id === articleId);
  if (!item) return;
  APP.activeReaderArticleId = articleId;

  const modal = document.getElementById('offline-reader-modal');
  if (!modal) return;

  const setText = (id: string, val: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText('reader-publisher', `${item.publisher} • ${item.category}`);
  setText(
    'reader-timestamps',
    `Saved ${formatExactTimestamp(item.savedAt)} • Published ${formatExactTimestamp(item.publishedAt)}`
  );
  setText('reader-title', item.title);
  setText(
    'reader-description',
    item.description ||
      'No extended excerpt was provided by the publisher feed. Use Original Source when online to view the full article.'
  );

  const aiBox = document.getElementById('reader-ai-box');
  if (aiBox) {
    if (item.aiSummary) {
      aiBox.classList.remove('hidden');
      const metaParts: string[] = [];
      if (item.profession) metaParts.push(`${item.profession} lens`);
      if (item.impact != null) metaParts.push(`Impact ${item.impact}/10`);
      if (item.sentiment) metaParts.push(item.sentiment);
      setText('reader-ai-meta', metaParts.join(' • '));
      setText('reader-ai-summary', item.aiSummary);
      const whyEl = document.getElementById('reader-why-matters');
      if (whyEl) {
        if (item.whyMatters) {
          whyEl.textContent = `Strategic Impact: ${item.whyMatters}`;
          whyEl.classList.remove('hidden');
        } else {
          whyEl.classList.add('hidden');
        }
      }
    } else {
      aiBox.classList.add('hidden');
    }
  }

  const sourceLink = document.getElementById('reader-source-link') as HTMLAnchorElement | null;
  const safeUrl = safeHttpUrl(item.url);
  if (sourceLink) {
    if (safeUrl) {
      sourceLink.href = safeUrl;
      sourceLink.classList.remove('hidden');
    } else {
      sourceLink.classList.add('hidden');
    }
  }

  setText('reader-toggle-read-label', item.read ? 'Mark as Unread' : 'Mark as Read');
  const toggleBtn = document.getElementById('reader-toggle-read-btn');
  const removeBtn = document.getElementById('reader-remove-btn');
  const listenBtn = document.getElementById('reader-listen-btn');

  if (toggleBtn) toggleBtn.onclick = () => void toggleArticleReadState(item.id);
  if (removeBtn) removeBtn.onclick = () => void removeFromReadingList(item.id);
  if (listenBtn) {
    listenBtn.onclick = () => {
      speakText(`${item.title}. ${item.aiSummary || item.description || ''}`, 'en-IN');
    };
  }

  modal.classList.remove('hidden');
  refreshIcons();
}

export function closeOfflineReader(): void {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  APP.activeReaderArticleId = null;
  document.getElementById('offline-reader-modal')?.classList.add('hidden');
}

export function renderReadingList(): void {
  const grid = document.getElementById('reading-list-grid');
  const statsEl = document.getElementById('reading-list-stats');
  const clearReadBtn = document.getElementById('reading-clear-read-btn');
  const searchInput = document.getElementById('reading-search-input') as HTMLInputElement | null;
  const sortSelect = document.getElementById('reading-sort-select') as HTMLSelectElement | null;
  if (!grid) return;

  const totalSaved = APP.readingList.length;
  const unreadCount = APP.readingList.filter((item) => !item.read).length;
  const readCount = totalSaved - unreadCount;
  if (statsEl) statsEl.textContent = `${totalSaved} saved • ${unreadCount} unread`;
  if (clearReadBtn) clearReadBtn.classList.toggle('hidden', readCount === 0);

  const q = (searchInput ? searchInput.value : '').trim().toLowerCase();
  const sortMode = sortSelect ? sortSelect.value : 'newest';

  let items = [...APP.readingList];
  if (APP.readingFilter === 'unread') items = items.filter((item) => !item.read);
  else if (APP.readingFilter === 'read') items = items.filter((item) => item.read);

  if (q) {
    items = items.filter((item) =>
      [item.title, item.description, item.aiSummary, item.publisher, item.category]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }

  items.sort((a, b) => {
    if (sortMode === 'oldest') return new Date(a.savedAt || 0).getTime() - new Date(b.savedAt || 0).getTime();
    if (sortMode === 'impact') return (b.impact ?? -1) - (a.impact ?? -1);
    return new Date(b.savedAt || 0).getTime() - new Date(a.savedAt || 0).getTime();
  });

  grid.innerHTML = '';

  if (items.length === 0) {
    const hasAny = totalSaved > 0;
    grid.innerHTML = `
      <div class="col-span-full glass p-12 rounded-3xl border border-white/10 text-center space-y-4">
        <div class="w-14 h-14 mx-auto rounded-2xl bg-gold/10 border border-gold/20 flex items-center justify-center text-gold">
          <i data-lucide="bookmark" class="w-7 h-7"></i>
        </div>
        <div class="space-y-1">
          <p class="text-xl font-bold headline">${hasAny ? 'No saved articles match your filter' : 'Your offline Reading List is empty'}</p>
          <p class="text-xs text-secondary max-w-md mx-auto">
            ${
              hasAny
                ? 'Try clearing your search or switching between All, Unread, and Read filters.'
                : 'Save stories from My Newsroom to keep headlines, excerpts, and AI briefs stored locally for offline reading.'
            }
          </p>
        </div>
        ${!hasAny ? `<button onclick="switchModule('newsroom')" class="px-5 py-2.5 rounded-xl bg-gold-gradient text-white text-xs font-bold uppercase tracking-wider hover:opacity-90 transition-all">Browse My Newsroom</button>` : ''}
      </div>
    `;
    refreshIcons();
    return;
  }

  const fragment = document.createDocumentFragment();
  items.forEach((item, idx) => {
    const card = document.createElement('div');
    card.className = `glass p-6 rounded-3xl border ${
      item.read ? 'border-white/5 opacity-80' : 'border-gold/30'
    } hover-scale animate-fade-up flex flex-col justify-between space-y-4`;
    card.style.animationDelay = `${Math.min(idx, 8) * 0.05}s`;

    const safeUrl = safeHttpUrl(item.url);
    const summaryText = item.aiSummary || item.description || 'Saved for offline reading.';

    card.innerHTML = `
      <div class="space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div class="space-y-0.5 min-w-0">
            <span class="text-[10px] font-bold text-gold uppercase tracking-widest block truncate">${escapeHtml(item.publisher)} • ${escapeHtml(item.category)}</span>
            <span class="text-[10px] text-secondary mono block">Saved ${escapeHtml(formatRelativeTime(item.savedAt))} • Pub ${escapeHtml(formatRelativeTime(item.publishedAt))}</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-gold/15 border border-gold/40 text-[10px] font-bold uppercase tracking-wider text-gold">
              <i data-lucide="bookmark-check" class="w-3 h-3"></i>
              <span>Saved</span>
            </span>
            ${item.read ? `<span class="px-2 py-1 rounded-lg bg-white/5 text-[10px] font-bold uppercase text-secondary">Read</span>` : ''}
          </div>
        </div>
        <h3 class="headline text-xl font-bold leading-tight">${escapeHtml(item.title)}</h3>
        <p class="text-xs text-secondary leading-relaxed">${escapeHtml(summaryText)}</p>
        ${
          item.whyMatters
            ? `<div class="p-3 rounded-xl bg-gold/5 border border-gold/15">
                <p class="text-[10px] font-bold text-gold uppercase tracking-widest mb-1">Strategic Impact</p>
                <p class="text-xs text-secondary leading-relaxed">${escapeHtml(item.whyMatters)}</p>
              </div>`
            : ''
        }
      </div>
      <div class="pt-3 border-t border-white/5 flex flex-wrap items-center gap-2">
        <button data-rl-action="open" class="flex-1 py-2.5 px-3 rounded-xl bg-gold/15 border border-gold/30 text-gold text-[10px] font-bold uppercase tracking-wider hover:bg-gold hover:text-white transition-all">Read Offline</button>
        <button data-rl-action="toggle-read" class="py-2.5 px-3 rounded-xl bg-white/5 text-[10px] font-bold uppercase tracking-wider hover:bg-white/10 transition-all">${item.read ? 'Unread' : 'Mark Read'}</button>
        ${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" class="p-2.5 rounded-xl bg-white/5 text-gold hover:bg-gold hover:text-white transition-all online-only" title="Open original source"><i data-lucide="external-link" class="w-4 h-4"></i></a>` : ''}
        <button data-rl-action="share" class="p-2.5 rounded-xl bg-white/5 text-gold hover:bg-gold hover:text-white transition-all" title="Share">
          <i data-lucide="share-2" class="w-4 h-4"></i>
        </button>
        <button data-rl-action="remove" class="p-2.5 rounded-xl bg-white/5 text-secondary hover:bg-red-500/20 hover:text-red-400 transition-all" title="Remove from Reading List">
          <i data-lucide="trash-2" class="w-4 h-4"></i>
        </button>
      </div>
    `;

    card.querySelector('[data-rl-action="open"]')?.addEventListener('click', () => openOfflineReader(item.id));
    card.querySelector('[data-rl-action="toggle-read"]')?.addEventListener('click', () => void toggleArticleReadState(item.id));
    card.querySelector('[data-rl-action="share"]')?.addEventListener('click', () =>
      void shareContent(item.title, `${item.publisher}: ${item.aiSummary || item.description || item.title}`, item.url)
    );
    card.querySelector('[data-rl-action="remove"]')?.addEventListener('click', () => void removeFromReadingList(item.id));

    fragment.appendChild(card);
  });

  grid.appendChild(fragment);
  refreshIcons();
}
