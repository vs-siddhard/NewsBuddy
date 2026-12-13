import { getAllFromDB, saveToDB } from '../state/appState.ts';
import { apiChatAboutTopic, apiGenerateBriefing } from '../services/apiClient.ts';
import { escapeHtml, safeHttpUrl } from '../utils/sanitize.ts';
import { refreshIcons } from '../utils/icons.ts';
import { showToast } from './ui.ts';

interface SavedBriefing {
  headline: string;
  summary: string;
  insights: string[];
  contraA: string;
  contraB: string;
  sources?: Array<{ title: string; publisher: string; url: string; publishedAt: string | null }>;
  timestamp?: number;
  query?: string;
}

export function setQuery(q: string): void {
  const input = document.getElementById('navigator-query') as HTMLInputElement | null;
  if (input) input.value = q;
}

export async function generateBriefing(): Promise<void> {
  const input = document.getElementById('navigator-query') as HTMLInputElement | null;
  const query = input?.value.trim() || '';
  if (!query) return;

  const btnText = document.getElementById('brief-btn-text');
  const spinner = document.getElementById('brief-btn-spinner');
  const result = document.getElementById('briefing-result');

  btnText?.classList.add('hidden');
  spinner?.classList.remove('hidden');

  try {
    const data = await apiGenerateBriefing(query);

    const headlineEl = document.getElementById('brief-headline');
    const summaryEl = document.getElementById('brief-summary');
    const insightsDiv = document.getElementById('brief-insights');
    const contraAEl = document.getElementById('brief-contra-a');
    const contraBEl = document.getElementById('brief-contra-b');

    if (headlineEl) headlineEl.textContent = data.headline;
    if (summaryEl) summaryEl.textContent = data.summary;
    if (contraAEl) contraAEl.textContent = data.contraA;
    if (contraBEl) contraBEl.textContent = data.contraB;

    if (insightsDiv) {
      const sourcesHtml =
        Array.isArray(data.sources) && data.sources.length > 0
          ? `<div class="pt-4 border-t border-white/10 space-y-2">
              <p class="text-[10px] text-gold font-bold uppercase tracking-widest">Retrieved Sources</p>
              ${data.sources
                .map((s) => {
                  const href = safeHttpUrl(s.url);
                  return href
                    ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="block text-xs text-secondary hover:text-gold truncate">• ${escapeHtml(s.publisher)}: ${escapeHtml(s.title)}</a>`
                    : '';
                })
                .join('')}
            </div>`
          : '';

      insightsDiv.innerHTML =
        (data.insights || [])
          .map(
            (i) => `
            <div class="flex items-start gap-3 p-3 rounded-xl bg-white/5 border border-white/5 hover:border-gold/50 transition-all">
              <i data-lucide="arrow-right" class="w-4 h-4 text-gold shrink-0 mt-0.5"></i>
              <p class="text-sm">${escapeHtml(i)}</p>
            </div>`
          )
          .join('') + sourcesHtml;
    }

    await saveToDB('briefings', query, { ...data, timestamp: Date.now(), query });
    result?.classList.remove('hidden');
    refreshIcons();
    showToast('Briefing generated', 'success');
  } catch (e) {
    showToast((e as Error).message || 'Failed to generate briefing', 'error');
  } finally {
    btnText?.classList.remove('hidden');
    spinner?.classList.add('hidden');
  }
}

export async function sendChatMessage(): Promise<void> {
  const input = document.getElementById('chat-input') as HTMLInputElement | null;
  const chatDiv = document.getElementById('chat-messages');
  const msg = input?.value.trim() || '';
  if (!msg || !chatDiv || !input) return;

  const userBubble = document.createElement('div');
  userBubble.className = 'bg-gold/10 p-3 rounded-xl ml-4 text-right';
  userBubble.textContent = msg;
  chatDiv.appendChild(userBubble);
  input.value = '';
  chatDiv.scrollTop = chatDiv.scrollHeight;

  try {
    const topic =
      document.getElementById('brief-headline')?.textContent ||
      (document.getElementById('navigator-query') as HTMLInputElement | null)?.value ||
      '';
    const data = await apiChatAboutTopic(topic, msg);
    const aiBubble = document.createElement('div');
    aiBubble.className = 'bg-white/5 p-3 rounded-xl mr-4 space-y-2';
    const p = document.createElement('p');
    p.textContent = data.answer;
    aiBubble.appendChild(p);

    if (Array.isArray(data.sources) && data.sources.length > 0) {
      const srcList = document.createElement('div');
      srcList.className = 'pt-2 border-t border-white/10 space-y-1';
      data.sources.slice(0, 2).forEach((s) => {
        const href = safeHttpUrl(s.url);
        if (!href) return;
        const a = document.createElement('a');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.className = 'block text-[10px] text-gold hover:underline truncate';
        a.textContent = `Source: ${s.publisher} — ${s.title}`;
        srcList.appendChild(a);
      });
      aiBubble.appendChild(srcList);
    }

    chatDiv.appendChild(aiBubble);
    chatDiv.scrollTop = chatDiv.scrollHeight;
  } catch (e) {
    showToast((e as Error).message || 'Chat reply failed', 'error');
  }
}

export async function renderSavedBriefings(): Promise<void> {
  const briefings = await getAllFromDB<SavedBriefing>('briefings');
  if (briefings.length === 0) return;

  const result = document.getElementById('briefing-result');
  const insightsDiv = document.getElementById('brief-insights');
  const last = briefings[briefings.length - 1];

  const headlineEl = document.getElementById('brief-headline');
  const summaryEl = document.getElementById('brief-summary');
  const contraAEl = document.getElementById('brief-contra-a');
  const contraBEl = document.getElementById('brief-contra-b');

  if (headlineEl) headlineEl.textContent = `${last.headline} (Offline Cache)`;
  if (summaryEl) summaryEl.textContent = last.summary;
  if (contraAEl) contraAEl.textContent = last.contraA;
  if (contraBEl) contraBEl.textContent = last.contraB;

  if (insightsDiv) {
    insightsDiv.innerHTML = (last.insights || [])
      .map(
        (i) => `
        <div class="flex items-start gap-3 p-3 rounded-xl bg-white/5 border border-white/5">
          <i data-lucide="arrow-right" class="w-4 h-4 text-gold shrink-0 mt-0.5"></i>
          <p class="text-sm">${escapeHtml(i)}</p>
        </div>`
      )
      .join('');
  }

  result?.classList.remove('hidden');
  refreshIcons();
  showToast('Showing saved briefing', 'info');
}
