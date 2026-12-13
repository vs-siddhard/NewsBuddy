import { apiGenerateVernacular } from '../services/apiClient.ts';
import { escapeHtml } from '../utils/sanitize.ts';
import { refreshIcons } from '../utils/icons.ts';
import { showToast, speakText } from './ui.ts';

export async function generateTranslations(): Promise<void> {
  const input = (document.getElementById('vernacular-input') as HTMLTextAreaElement | null)?.value.trim() || '';
  if (!input) return;

  const btnText = document.getElementById('vern-btn-text');
  const spinner = document.getElementById('vern-btn-spinner');
  btnText?.classList.add('hidden');
  spinner?.classList.remove('hidden');

  try {
    const data = await apiGenerateVernacular(input);

    const langMeta: Record<string, { label: string; code: string }> = {
      hi: { label: 'Hindi', code: 'hi-IN' },
      ta: { label: 'Tamil', code: 'ta-IN' },
      te: { label: 'Telugu', code: 'te-IN' },
      bn: { label: 'Bengali', code: 'bn-IN' },
    };

    const results = document.getElementById('vernacular-results');
    if (!results) return;
    results.innerHTML = '';

    Object.entries(data).forEach(([lang, content]) => {
      const meta = langMeta[lang] || { label: lang.toUpperCase(), code: 'en-IN' };
      const card = document.createElement('div');
      card.className = 'glass p-6 rounded-3xl border border-white/10 space-y-4 animate-fade-up';
      card.innerHTML = `
        <div class="flex items-center justify-between">
          <span class="text-[10px] font-bold text-gold uppercase tracking-widest">${escapeHtml(meta.label)}</span>
          <button data-speak="true" class="text-gold hover:scale-110 transition-all" title="Listen in ${escapeHtml(meta.label)}">
            <i data-lucide="volume-2" class="w-4 h-4"></i>
          </button>
        </div>
        <h3 class="text-xl font-bold">${escapeHtml(content.title)}</h3>
        <p class="text-sm text-secondary leading-relaxed">${escapeHtml(content.content)}</p>
        <div class="p-3 rounded-xl bg-gold/5 border border-gold/20">
          <p class="text-[10px] text-gold font-bold uppercase mb-1">Local Context</p>
          <p class="text-xs italic">${escapeHtml(content.context)}</p>
        </div>
      `;
      card.querySelector('[data-speak="true"]')?.addEventListener('click', () => {
        speakText(content.content, meta.code);
      });
      results.appendChild(card);
    });

    results.classList.remove('hidden');
    refreshIcons();
    showToast('Translations ready', 'success');
  } catch (e) {
    showToast((e as Error).message || 'Translation failed', 'error');
  } finally {
    btnText?.classList.remove('hidden');
    spinner?.classList.add('hidden');
  }
}
