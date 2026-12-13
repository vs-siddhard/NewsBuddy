import { Chart } from 'chart.js';
import { APP, getAllFromDB, saveToDB, type TrackerData } from '../state/appState.ts';
import { apiGenerateStoryArc } from '../services/apiClient.ts';
import { escapeHtml, safeHttpUrl } from '../utils/sanitize.ts';
import { refreshIcons } from '../utils/icons.ts';
import { showToast } from './ui.ts';

export async function generateTracker(): Promise<void> {
  const input = document.getElementById('tracker-query') as HTMLInputElement | null;
  const query = input?.value.trim() || '';
  if (!query) return;

  try {
    const data = await apiGenerateStoryArc(query);
    APP.currentTrackerData = data;
    await saveToDB('trackedStories', query, { ...data, timestamp: Date.now(), query });
    renderTrackerVisuals(data);
    showToast('Story arc mapped', 'success');
  } catch (e) {
    showToast((e as Error).message || 'Failed to map story arc', 'error');
  }
}

export function renderTrackerVisuals(data: TrackerData): void {
  drawSentimentChart(data.sentiment || []);
  drawSentimentDistChart(data.sentimentDistribution || { positive: 34, neutral: 33, negative: 33 });
  drawEntityMentionsChart(data.entities || []);
  renderTimeline(data.timeline || []);
  renderEntities(data.entities || []);
  renderPredictions(data.predictions || []);
}

function drawSentimentChart(points: number[]): void {
  const canvas = document.getElementById('sentiment-chart') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  if (APP.charts.sentiment) APP.charts.sentiment.destroy();

  APP.charts.sentiment = new Chart(ctx, {
    type: 'line',
    data: {
      labels: points.map((_, i) => `Point ${i + 1}`),
      datasets: [
        {
          label: 'Sentiment Score',
          data: points,
          borderColor: '#c9a84c',
          backgroundColor: 'rgba(201, 168, 76, 0.1)',
          borderWidth: 3,
          fill: true,
          tension: 0.4,
          pointRadius: 4,
          pointBackgroundColor: '#c9a84c',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { min: 0, max: 100, grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#8E9299' } },
        x: { display: false },
      },
    },
  });
}

function drawSentimentDistChart(dist: { positive: number; neutral: number; negative: number }): void {
  const canvas = document.getElementById('sentiment-dist-chart') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  if (APP.charts.dist) APP.charts.dist.destroy();

  APP.charts.dist = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: ['Positive', 'Neutral', 'Negative'],
      datasets: [
        {
          data: [dist.positive, dist.neutral, dist.negative],
          backgroundColor: ['#22c55e', '#8E9299', '#ef4444'],
          borderWidth: 0,
          hoverOffset: 4,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: '#8E9299', boxWidth: 12, font: { size: 10 } },
        },
      },
      cutout: '70%',
    },
  });
}

function drawEntityMentionsChart(entities: Array<{ name: string; mentions: number; sentiment: string }>): void {
  const canvas = document.getElementById('entity-mentions-chart') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  if (APP.charts.mentions) APP.charts.mentions.destroy();

  const topEntities = [...entities].sort((a, b) => b.mentions - a.mentions).slice(0, 5);

  APP.charts.mentions = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: topEntities.map((e) => e.name),
      datasets: [
        {
          label: 'Mentions',
          data: topEntities.map((e) => e.mentions),
          backgroundColor: '#c9a84c',
          borderRadius: 6,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#8E9299' } },
        y: { grid: { display: false }, ticks: { color: '#8E9299', font: { size: 10 } } },
      },
    },
  });
}

function renderTimeline(items: TrackerData['timeline']): void {
  const div = document.getElementById('tracker-timeline');
  if (!div) return;
  div.innerHTML = (items || [])
    .map((item) => {
      const safeSrc = safeHttpUrl(item.sourceUrl);
      return `
        <div class="pl-8 relative animate-fade-up">
          <div class="absolute left-0 top-1.5 w-4 h-4 rounded-full bg-gold shadow-[0_0_10px_rgba(201,168,76,0.5)]"></div>
          <p class="text-[10px] font-bold text-gold uppercase mb-1">${escapeHtml(item.date)}${item.publisher ? ` • ${escapeHtml(item.publisher)}` : ''}</p>
          <p class="text-sm font-bold">${escapeHtml(item.event)}</p>
          ${safeSrc ? `<a href="${escapeHtml(safeSrc)}" target="_blank" rel="noopener noreferrer" class="text-[11px] text-gold hover:underline inline-block mt-1">Verify source ↗</a>` : ''}
        </div>`;
    })
    .join('');
}

function renderEntities(items: TrackerData['entities']): void {
  const div = document.getElementById('tracker-entities');
  if (!div) return;
  div.innerHTML = (items || [])
    .map(
      (item) => `
      <div class="flex items-center justify-between p-3 rounded-xl bg-white/5 border border-white/5">
        <div>
          <p class="text-sm font-bold">${escapeHtml(item.name)}</p>
          <p class="text-[10px] text-secondary">${escapeHtml(item.mentions)} Mentions</p>
        </div>
        <span class="text-[10px] font-bold uppercase ${
          item.sentiment === 'Positive' ? 'text-green-500' : item.sentiment === 'Neutral' ? 'text-secondary' : 'text-red-500'
        }">${escapeHtml(item.sentiment)}</span>
      </div>`
    )
    .join('');
}

function renderPredictions(items: string[]): void {
  const div = document.getElementById('tracker-predictions');
  if (!div) return;
  div.innerHTML = (items || [])
    .map(
      (p) => `
      <div class="flex gap-3">
        <i data-lucide="sparkles" class="w-4 h-4 text-gold shrink-0"></i>
        <p>${escapeHtml(p)}</p>
      </div>`
    )
    .join('');
  refreshIcons();
}

export function filterTimeline(): void {
  if (!APP.currentTrackerData) return;
  const start = (document.getElementById('tracker-start-date') as HTMLInputElement | null)?.value;
  const end = (document.getElementById('tracker-end-date') as HTMLInputElement | null)?.value;
  if (!start || !end) {
    showToast('Please select both start and end dates', 'info');
    return;
  }

  const filtered = APP.currentTrackerData.timeline.filter((item) => {
    const d = new Date(item.date);
    return d >= new Date(start) && d <= new Date(end);
  });

  renderTimeline(filtered);
  showToast(`Filtered: ${filtered.length} events`, 'success');
}

export function resetTimeline(): void {
  if (!APP.currentTrackerData) return;
  const startEl = document.getElementById('tracker-start-date') as HTMLInputElement | null;
  const endEl = document.getElementById('tracker-end-date') as HTMLInputElement | null;
  if (startEl) startEl.value = '';
  if (endEl) endEl.value = '';
  renderTimeline(APP.currentTrackerData.timeline);
}

export function sortEntities(criteria: string): void {
  if (!APP.currentTrackerData) return;
  const order: Record<string, number> = { Positive: 3, Neutral: 2, Negative: 1 };
  const sorted = [...APP.currentTrackerData.entities].sort((a, b) => {
    if (criteria === 'mentions') return b.mentions - a.mentions;
    if (criteria === 'sentiment') return (order[b.sentiment] ?? 0) - (order[a.sentiment] ?? 0);
    return 0;
  });
  renderEntities(sorted);
}

export async function renderSavedTrackers(): Promise<void> {
  const trackers = await getAllFromDB<TrackerData>('trackedStories');
  if (trackers.length === 0) return;
  const last = trackers[trackers.length - 1];
  APP.currentTrackerData = last;
  renderTrackerVisuals(last);
  showToast('Showing saved story arc', 'info');
}
