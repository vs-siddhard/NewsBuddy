import { fetchTicker } from '../services/apiClient.ts';
import { escapeHtml } from '../utils/sanitize.ts';

export function initTicker(): void {
  const container = document.getElementById('ticker-wrapper');
  if (!container) return;

  async function updateData(): Promise<void> {
    if (!container) return;
    try {
      const data = await fetchTicker();
      if (!data.ok || !Array.isArray(data.items) || data.items.length === 0) {
        container.classList.remove('animate-marquee');
        container.innerHTML = `<span class="text-secondary font-bold">${escapeHtml(data.error || 'MARKET DATA TEMPORARILY UNAVAILABLE')}</span>`;
        return;
      }

      const html = data.items
        .map((item) => {
          const symbol = escapeHtml(item.symbol);
          const prefix = item.currency === 'INR' ? '₹' : '$';
          const price = Number(item.price).toLocaleString(item.currency === 'INR' ? 'en-IN' : 'en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          });
          const change = Number(item.changePercent);
          const color = change >= 0 ? 'text-green-500' : 'text-red-500';
          const sign = change >= 0 ? '+' : '';
          const icon = change >= 0 ? '▲' : '▼';
          const marketTag = item.market ? `<span class="text-[9px] text-gold/80">${escapeHtml(item.market)}</span>` : '';

          return `
            <div class="flex items-center gap-2 px-6 border-r border-white/5 group">
              ${marketTag}
              <span class="font-bold text-secondary group-hover:text-gold transition-colors">${symbol}</span>
              <span class="mono font-medium">${escapeHtml(prefix + price)}</span>
              <span class="${color} text-[10px] flex items-center gap-0.5 font-bold">
                ${icon} ${sign}${change.toFixed(2)}%
              </span>
            </div>`;
        })
        .join('');

      container.classList.add('animate-marquee');
      container.innerHTML = html + html;
    } catch {
      container.classList.remove('animate-marquee');
      container.innerHTML = '<span class="text-secondary font-bold">MARKET DATA TEMPORARILY UNAVAILABLE</span>';
    }
  }

  void updateData();
  setInterval(() => void updateData(), 30000);
}
