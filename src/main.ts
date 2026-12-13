import './styles/main.css';
import { Chart, registerables } from 'chart.js';
import {
  APP,
  getFromDB,
  initDB,
  loadReadingListFromDB,
  saveToDB,
} from './state/appState.ts';
import { fetchHealth } from './services/apiClient.ts';
import { refreshIcons } from './utils/icons.ts';
import {
  changeNewsPage,
  dismissCard,
  refreshNewsroom,
  registerNewsroomNavigators,
  renderNewsCards,
  renderNewsroom,
  searchNewsroom,
  setNewsCategory,
  toggleImpactBannerSave,
  togglePersonalizationConsent,
  updatePersonalizationToggleUI,
} from './modules/newsroom.ts';
import {
  clearReadArticles,
  closeOfflineReader,
  openOfflineReader,
  removeFromReadingList,
  renderReadingList,
  setReadingFilter,
  toggleArticleReadState,
  toggleSaveArticle,
} from './modules/readingList.ts';
import {
  generateBriefing,
  renderSavedBriefings,
  sendChatMessage,
  setQuery,
} from './modules/navigator.ts';
import {
  exportStoryboardVideo,
  generateVideoScript,
  playVideo,
  shareVideo,
  updateVideoRatio,
} from './modules/studio.ts';
import {
  filterTimeline,
  generateTracker,
  renderSavedTrackers,
  resetTimeline,
  sortEntities,
} from './modules/tracker.ts';
import { generateTranslations } from './modules/vernacular.ts';
import { initTicker } from './modules/ticker.ts';
import {
  initMarketsModule,
  loadMarketExplorer,
  runMarketAiSynthesis,
  runPortfolioRiskAnalysis,
  selectMarketRange,
  selectMarketSymbol,
} from './modules/markets.ts';
import {
  shareContent,
  showToast,
  speakText,
  toggleSidebar,
  toggleTheme,
  updateOnlineStatus,
  updateThemeIcon,
} from './modules/ui.ts';

Chart.register(...registerables);

function updateDateTime(): void {
  const now = new Date();
  const dateEl = document.getElementById('current-date');
  const timeEl = document.getElementById('current-time');
  if (dateEl) {
    dateEl.textContent = now.toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }
  if (timeEl) {
    timeEl.textContent = now.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  }
}

async function checkServerCapabilities(): Promise<void> {
  try {
    const health = await fetchHealth();
    APP.aiAvailable = Boolean(health?.capabilities?.ai);
  } catch {
    APP.aiAvailable = false;
  }
}

async function loadFromDB(): Promise<void> {
  APP.profession = (await getFromDB<string>('settings', 'profession')) || 'investor';
  APP.theme = ((await getFromDB<string>('settings', 'theme')) as 'dark' | 'light') || 'dark';
  APP.personalizationConsent = Boolean(await getFromDB<boolean>('settings', 'personalizationConsent'));

  const profSelect = document.getElementById('profession-select') as HTMLSelectElement | null;
  if (profSelect) profSelect.value = APP.profession;
  if (APP.theme === 'light') document.body.classList.add('light-theme');
  updateThemeIcon();
  updatePersonalizationToggleUI();
  await loadReadingListFromDB();
}

export function switchModule(modId: string): void {
  if (APP.currentModule === 'studio' && modId !== 'studio' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  document.querySelectorAll('.module').forEach((m) => m.classList.add('hidden'));
  document.getElementById(`module-${modId}`)?.classList.remove('hidden');

  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('bg-gold/10', 'text-gold'));
  document.getElementById(`nav-${modId}`)?.classList.add('bg-gold/10', 'text-gold');

  APP.currentModule = modId;

  if (modId === 'reading-list') renderReadingList();
  if (modId === 'markets') void initMarketsModule();

  if (!APP.isOnline) {
    if (modId === 'navigator') void renderSavedBriefings();
    if (modId === 'tracker') void renderSavedTrackers();
  }

  if (window.innerWidth < 768) toggleSidebar();
}

function updateProfession(val: string): void {
  APP.profession = val;
  saveToDB('settings', 'profession', val).catch(() => undefined);
  showToast(`Profile updated to ${val}`, 'success');
  if (APP.currentModule === 'newsroom') {
    if (APP.personalizationConsent) {
      void renderNewsroom();
    } else {
      renderNewsCards(APP.newsArticles, false);
    }
  }
}

function quickBrief(headline: string): void {
  setQuery(headline);
  switchModule('navigator');
  void generateBriefing();
}

function quickTrack(headline: string): void {
  const input = document.getElementById('tracker-query') as HTMLInputElement | null;
  if (input) input.value = headline;
  switchModule('tracker');
  void generateTracker();
  showToast('Story added to tracking arc', 'success');
}

async function init(): Promise<void> {
  refreshIcons();
  await initDB();
  await loadFromDB();
  void checkServerCapabilities();

  registerNewsroomNavigators(quickBrief, quickTrack);
  await renderNewsroom();

  document.body.classList.toggle('is-offline', !navigator.onLine);
  initTicker();
  updateDateTime();
  setInterval(updateDateTime, 1000);

  document.getElementById('news-search-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') searchNewsroom();
  });
  document.getElementById('navigator-query')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void generateBriefing();
  });
  document.getElementById('chat-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void sendChatMessage();
  });
  document.getElementById('tracker-query')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void generateTracker();
  });

  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && APP.activeReaderArticleId) {
      closeOfflineReader();
    }
  });
}

// Expose global handlers for clean HTML template bindings
Object.assign(window, {
  APP,
  init,
  switchModule,
  updateOnlineStatus,
  shareContent,
  toggleSidebar,
  toggleTheme,
  updateProfession,
  renderNewsroom,
  refreshNewsroom,
  setNewsCategory,
  searchNewsroom,
  changeNewsPage,
  togglePersonalizationConsent,
  dismissCard,
  toggleSaveArticle,
  toggleImpactBannerSave,
  setReadingFilter,
  renderReadingList,
  openOfflineReader,
  closeOfflineReader,
  toggleArticleReadState,
  removeFromReadingList,
  clearReadArticles,
  setQuery,
  quickBrief,
  quickTrack,
  generateBriefing,
  sendChatMessage,
  generateVideoScript,
  updateVideoRatio,
  playVideo,
  exportStoryboardVideo,
  shareVideo,
  generateTracker,
  filterTimeline,
  resetTimeline,
  sortEntities,
  generateTranslations,
  speakText,
  selectMarketSymbol,
  selectMarketRange,
  loadMarketExplorer,
  runPortfolioRiskAnalysis,
  runMarketAiSynthesis,
});

void init();
