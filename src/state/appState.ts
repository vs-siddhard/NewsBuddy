import type { Chart } from 'chart.js';
import type {
  ClientForecastResponse,
  ClientMarketHistoryResponse,
  ClientNewsArticle,
  ClientNewsFeedResponse,
  ClientStockCatalogItem,
  VideoScene,
} from '../services/apiClient.ts';

export interface SavedReadingItem {
  id: string;
  title: string;
  description: string;
  publisher: string;
  category: string;
  url: string;
  publishedAt: string | null;
  retrievedAt: string;
  savedAt: string;
  aiSummary: string | null;
  whyMatters: string | null;
  impact: number | null;
  sentiment: string | null;
  profession: string;
  read: boolean;
}

export interface CachedAiSummary {
  summary: string;
  whyMatters: string;
  impact: number;
  sentiment: string;
  profession: string;
}

export interface TrackerData {
  sentiment: number[];
  timeline: Array<{ date: string; event: string; publisher?: string; sourceUrl?: string }>;
  entities: Array<{ name: string; mentions: number; sentiment: string }>;
  predictions: string[];
  sentimentDistribution: { positive: number; neutral: number; negative: number };
  groundedArticleCount?: number;
  timestamp?: number;
  query?: string;
}

export interface AppState {
  profession: string;
  theme: 'dark' | 'light';
  currentModule: string;
  db: IDBDatabase | null;
  videoScript: VideoScene[] | null;
  videoRatio: '9/16' | '16/9' | '1/1';
  isSidebarOpen: boolean;
  isOnline: boolean;
  imageCache: Map<string, HTMLImageElement>;
  currentTrackerData: TrackerData | null;
  aiAvailable: boolean;
  aiCooldownUntil: number;
  newsCategory: string;
  newsQuery: string;
  newsPage: number;
  newsTotalPages: number;
  newsArticles: ClientNewsArticle[];
  newsMeta: ClientNewsFeedResponse | null;
  personalizationConsent: boolean;
  newsRankingReasons: Map<string, { score: number; reasons: string[] }>;
  sentimentCounts: { Bullish: number; Neutral: number; Bearish: number };
  readingList: SavedReadingItem[];
  savedArticleIds: Set<string>;
  readingFilter: 'all' | 'unread' | 'read';
  activeReaderArticleId: string | null;
  articleAiCache: Map<string, CachedAiSummary>;
  marketCatalog: ClientStockCatalogItem[];
  selectedSymbol: string;
  selectedRange: '3mo' | '6mo' | '1y';
  selectedHorizon: number;
  currentMarketHistory: ClientMarketHistoryResponse | null;
  currentForecast: ClientForecastResponse | null;
  charts: {
    sentiment: Chart | null;
    dist: Chart | null;
    mentions: Chart | null;
    marketPrice: Chart | null;
    marketRsi: Chart | null;
    marketForecast: Chart | null;
  };
}

export const APP: AppState = {
  profession: 'investor',
  theme: 'dark',
  currentModule: 'newsroom',
  db: null,
  videoScript: null,
  videoRatio: '9/16',
  isSidebarOpen: false,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  imageCache: new Map(),
  currentTrackerData: null,
  aiAvailable: true,
  aiCooldownUntil: 0,
  newsCategory: 'all',
  newsQuery: '',
  newsPage: 1,
  newsTotalPages: 1,
  newsArticles: [],
  newsMeta: null,
  personalizationConsent: false,
  newsRankingReasons: new Map(),
  sentimentCounts: { Bullish: 0, Neutral: 0, Bearish: 0 },
  readingList: [],
  savedArticleIds: new Set(),
  readingFilter: 'all',
  activeReaderArticleId: null,
  articleAiCache: new Map(),
  marketCatalog: [],
  selectedSymbol: '^NSEI',
  selectedRange: '6mo',
  selectedHorizon: 7,
  currentMarketHistory: null,
  currentForecast: null,
  charts: {
    sentiment: null,
    dist: null,
    mentions: null,
    marketPrice: null,
    marketRsi: null,
    marketForecast: null,
  },
};

// Backward-compatible NewsOS_DB IndexedDB v3 persistence
export async function initDB(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('NewsOS_DB', 3);
    request.onupgradeneeded = (e) => {
      const db = (e.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
      if (!db.objectStoreNames.contains('cache')) db.createObjectStore('cache');
      if (!db.objectStoreNames.contains('briefings')) db.createObjectStore('briefings');
      if (!db.objectStoreNames.contains('trackedStories')) db.createObjectStore('trackedStories');
      if (!db.objectStoreNames.contains('readingList')) db.createObjectStore('readingList');
    };
    request.onsuccess = (e) => {
      APP.db = (e.target as IDBOpenDBRequest).result;
      resolve();
    };
    request.onerror = () => reject(request.error);
  });
}

export async function saveToDB(store: string, key: string, value: unknown): Promise<void> {
  if (!APP.db) return;
  return new Promise((resolve, reject) => {
    const tx = APP.db!.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteFromDB(store: string, key: string): Promise<void> {
  if (!APP.db) return;
  return new Promise((resolve, reject) => {
    const tx = APP.db!.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getFromDB<T = unknown>(store: string, key: string): Promise<T | null> {
  if (!APP.db) return null;
  return new Promise((resolve) => {
    const tx = APP.db!.transaction(store, 'readonly');
    const request = tx.objectStore(store).get(key);
    request.onsuccess = () => resolve((request.result as T) ?? null);
    request.onerror = () => resolve(null);
  });
}

export async function getAllFromDB<T = unknown>(store: string): Promise<T[]> {
  if (!APP.db) return [];
  return new Promise((resolve) => {
    const tx = APP.db!.transaction(store, 'readonly');
    const request = tx.objectStore(store).getAll();
    request.onsuccess = () => resolve((request.result as T[]) || []);
    request.onerror = () => resolve([]);
  });
}

export function updateReadingListBadge(): void {
  const badge = document.getElementById('nav-reading-count');
  if (!badge) return;
  const count = APP.readingList.length;
  badge.textContent = String(count);
  badge.classList.toggle('hidden', count === 0);
}

export async function loadReadingListFromDB(): Promise<void> {
  const items = await getAllFromDB<SavedReadingItem>('readingList');
  APP.readingList = (items || [])
    .filter((item) => item && typeof item.id === 'string')
    .sort((a, b) => new Date(b.savedAt || 0).getTime() - new Date(a.savedAt || 0).getTime());
  APP.savedArticleIds = new Set(APP.readingList.map((item) => item.id));
  updateReadingListBadge();
}
