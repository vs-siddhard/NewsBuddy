import { Chart } from 'chart.js';
import { APP } from '../state/appState.ts';
import {
  apiComputePortfolioRisk,
  apiGenerateMarketSynthesis,
  fetchMarketCatalog,
  fetchMarketForecast,
  fetchMarketHistory,
  type ClientForecastResponse,
  type ClientMarketHistoryResponse,
} from '../services/apiClient.ts';
import { escapeHtml, formatExactTimestamp, safeHttpUrl } from '../utils/sanitize.ts';
import { refreshIcons } from '../utils/icons.ts';
import { showToast } from './ui.ts';

let catalogLoaded = false;

export async function initMarketsModule(): Promise<void> {
  if (!catalogLoaded) {
    try {
      const res = await fetchMarketCatalog();
      APP.marketCatalog = res.items || [];
      catalogLoaded = true;
      renderSymbolSelector();
    } catch {
      showToast('Unable to load BSE/NSE symbol catalog', 'error');
      return;
    }
  }

  if (!APP.currentMarketHistory) {
    await loadMarketExplorer();
  }
}

function renderSymbolSelector(): void {
  const select = document.getElementById('market-symbol-select') as HTMLSelectElement | null;
  if (!select) return;

  select.innerHTML = APP.marketCatalog
    .map(
      (item) =>
        `<option value="${escapeHtml(item.symbol)}" ${item.symbol === APP.selectedSymbol ? 'selected' : ''}>${escapeHtml(item.name)} (${escapeHtml(item.symbol)} • ${escapeHtml(item.exchange)})</option>`
    )
    .join('');
}

export async function selectMarketSymbol(symbol: string): Promise<void> {
  APP.selectedSymbol = symbol;
  await loadMarketExplorer();
}

export async function selectMarketRange(range: '3mo' | '6mo' | '1y'): Promise<void> {
  APP.selectedRange = range;
  document.querySelectorAll('.market-range-btn').forEach((btn) => {
    const active = btn.getAttribute('data-range') === range;
    btn.classList.toggle('border-gold', active);
    btn.classList.toggle('text-gold', active);
    btn.classList.toggle('border-white/10', !active);
    btn.classList.toggle('text-secondary', !active);
  });
  await loadMarketExplorer();
}

export async function loadMarketExplorer(): Promise<void> {
  const statusEl = document.getElementById('market-freshness-meta');
  const priceEl = document.getElementById('market-latest-price');
  if (statusEl) statusEl.textContent = `Fetching ${APP.selectedSymbol} OHLCV & technical indicators...`;
  if (priceEl) priceEl.textContent = 'Loading...';

  try {
    const [history, forecast] = await Promise.all([
      fetchMarketHistory(APP.selectedSymbol, APP.selectedRange),
      fetchMarketForecast(APP.selectedSymbol, APP.selectedRange, APP.selectedHorizon).catch(() => null),
    ]);

    APP.currentMarketHistory = history;
    APP.currentForecast = forecast;

    renderMarketSummary(history);
    drawMarketPriceChart(history);
    drawMarketRsiChart(history);

    if (forecast) {
      renderForecastPanel(forecast, history);
    } else {
      const benchBody = document.getElementById('forecast-benchmark-body');
      if (benchBody) {
        benchBody.innerHTML =
          '<tr><td colspan="5" class="py-4 text-center text-secondary">Insufficient history for walk-forward validation on this range.</td></tr>';
      }
    }
  } catch (err) {
    showToast((err as Error).message || 'Failed to load market analytics', 'error');
    if (statusEl) statusEl.textContent = 'Market data temporarily unavailable.';
  }
}

function renderMarketSummary(data: ClientMarketHistoryResponse): void {
  const setText = (id: string, val: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  const freshnessMap: Record<string, string> = {
    live: 'LIVE LICENSED',
    delayed: 'DELAYED FEED',
    end_of_day: 'END-OF-DAY',
    cached: 'SERVER CACHED',
  };

  setText('market-instrument-title', `${data.name} (${data.symbol})`);
  setText('market-exchange-badge', `${data.exchange} • ${data.sector}`);
  setText('market-freshness-badge', freshnessMap[data.freshness] || data.freshness.toUpperCase());
  setText(
    'market-freshness-meta',
    `${data.provider} • Retrieved ${formatExactTimestamp(data.retrievedAt)} • ${data.candles.length} sessions`
  );

  const sign = data.change >= 0 ? '+' : '';
  setText(
    'market-latest-price',
    `₹${data.latestPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  );
  const changeEl = document.getElementById('market-price-change');
  if (changeEl) {
    changeEl.textContent = `${sign}${data.change.toFixed(2)} (${sign}${data.changePercent.toFixed(2)}%)`;
    changeEl.className = `text-sm font-bold mono ${data.change >= 0 ? 'text-green-400' : 'text-red-400'}`;
  }

  // Technical indicator readouts
  const ind = data.indicators.latest;
  setText('ind-rsi', ind.rsi14 !== null ? ind.rsi14.toFixed(1) : '--');
  setText(
    'ind-rsi-note',
    ind.rsi14 === null
      ? 'Insufficient data'
      : ind.rsi14 >= 70
        ? 'Overbought (>70)'
        : ind.rsi14 <= 30
          ? 'Oversold (<30)'
          : 'Neutral Momentum'
  );
  setText('ind-macd', ind.macd !== null ? ind.macd.toFixed(2) : '--');
  setText('ind-macd-note', ind.macdRegime);
  setText('ind-sma', ind.sma20 !== null ? `₹${ind.sma20.toLocaleString('en-IN')}` : '--');
  setText('ind-sma-note', ind.sma50 !== null ? `SMA50: ₹${ind.sma50.toLocaleString('en-IN')}` : 'SMA50 pending');
  setText('ind-bb', ind.bollingerPosition);
  setText('ind-vol', `${data.risk.annualizedVolatilityPct.toFixed(1)}%`);
  setText('ind-sharpe', `Sharpe ${data.risk.sharpeRatio.toFixed(2)} • MaxDD -${data.risk.maxDrawdownPct.toFixed(1)}%`);
  setText('ind-var', `-${data.risk.valueAtRisk95Pct.toFixed(2)}%`);
  setText('ind-ret', `${data.risk.periodReturnPct >= 0 ? '+' : ''}${data.risk.periodReturnPct.toFixed(1)}% (${data.range})`);
}

function drawMarketPriceChart(data: ClientMarketHistoryResponse): void {
  const canvas = document.getElementById('market-price-chart') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  if (APP.charts.marketPrice) APP.charts.marketPrice.destroy();

  const labels = data.candles.map((c) => c.date);
  const closes = data.candles.map((c) => c.close);

  APP.charts.marketPrice = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Close (INR)',
          data: closes,
          borderColor: '#c9a84c',
          backgroundColor: 'rgba(201, 168, 76, 0.08)',
          borderWidth: 2.5,
          fill: true,
          pointRadius: 0,
          tension: 0.15,
        },
        {
          label: 'SMA 20',
          data: data.indicators.sma20,
          borderColor: '#38bdf8',
          borderWidth: 1.5,
          pointRadius: 0,
          tension: 0.2,
        },
        {
          label: 'SMA 50',
          data: data.indicators.sma50,
          borderColor: '#a855f7',
          borderWidth: 1.5,
          borderDash: [4, 4],
          pointRadius: 0,
          tension: 0.2,
        },
        {
          label: 'BB Upper',
          data: data.indicators.bollinger.upper,
          borderColor: 'rgba(34, 197, 94, 0.35)',
          borderWidth: 1,
          borderDash: [2, 3],
          pointRadius: 0,
        },
        {
          label: 'BB Lower',
          data: data.indicators.bollinger.lower,
          borderColor: 'rgba(239, 68, 68, 0.35)',
          borderWidth: 1,
          borderDash: [2, 3],
          pointRadius: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          labels: { color: '#94a3b8', boxWidth: 12, font: { size: 10 } },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#94a3b8', maxTicksLimit: 8, font: { size: 10 } } },
        y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#94a3b8', font: { size: 10 } } },
      },
    },
  });
}

function drawMarketRsiChart(data: ClientMarketHistoryResponse): void {
  const canvas = document.getElementById('market-rsi-chart') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  if (APP.charts.marketRsi) APP.charts.marketRsi.destroy();

  const labels = data.candles.map((c) => c.date);

  APP.charts.marketRsi = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          type: 'line',
          label: 'RSI (14)',
          data: data.indicators.rsi14,
          borderColor: '#e0c87d',
          borderWidth: 2,
          pointRadius: 0,
          yAxisID: 'yRsi',
          tension: 0.25,
        },
        {
          type: 'bar',
          label: 'MACD Histogram',
          data: data.indicators.macd.histogram,
          backgroundColor: data.indicators.macd.histogram.map((v) =>
            v !== null && v >= 0 ? 'rgba(34, 197, 94, 0.55)' : 'rgba(239, 68, 68, 0.55)'
          ),
          yAxisID: 'yMacd',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#94a3b8', boxWidth: 12, font: { size: 10 } } },
      },
      scales: {
        x: { display: false },
        yRsi: {
          position: 'left',
          min: 0,
          max: 100,
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: '#94a3b8', font: { size: 10 } },
        },
        yMacd: {
          position: 'right',
          grid: { display: false },
          ticks: { color: '#94a3b8', font: { size: 10 } },
        },
      },
    },
  });
}

function renderForecastPanel(forecast: ClientForecastResponse, history: ClientMarketHistoryResponse): void {
  const winnerEl = document.getElementById('forecast-selected-model');
  const metaEl = document.getElementById('forecast-validation-meta');
  const benchBody = document.getElementById('forecast-benchmark-body');

  if (winnerEl) winnerEl.textContent = forecast.selectedModel;
  if (metaEl) {
    metaEl.textContent = `Walk-forward splits: ${forecast.validationSteps} out-of-sample steps (min train ${forecast.trainingWindowMin}d) • ${forecast.horizonDays}d horizon`;
  }

  if (benchBody) {
    benchBody.innerHTML = forecast.benchmarks
      .map((b, idx) => {
        const isBest = idx === 0;
        return `
          <tr class="border-b border-white/5 ${isBest ? 'bg-gold/10 text-gold font-bold' : 'text-secondary'}">
            <td class="py-2.5 pr-3">${escapeHtml(b.model)}${isBest ? ' ★' : ''}</td>
            <td class="py-2.5 px-2 mono text-right">${b.mae.toFixed(2)}</td>
            <td class="py-2.5 px-2 mono text-right">${b.rmse.toFixed(2)}</td>
            <td class="py-2.5 px-2 mono text-right">${b.mapePct.toFixed(2)}%</td>
            <td class="py-2.5 pl-2 mono text-right">${b.directionalAccuracyPct.toFixed(1)}%</td>
          </tr>`;
      })
      .join('');
  }

  const canvas = document.getElementById('market-forecast-chart') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  if (APP.charts.marketForecast) APP.charts.marketForecast.destroy();

  const recentHist = history.candles.slice(-25);
  const histLabels = recentHist.map((c) => c.date);
  const fcLabels = forecast.forecast.map((f) => f.date);
  const allLabels = [...histLabels, ...fcLabels];

  const histSeries: Array<number | null> = [...recentHist.map((c) => c.close), ...fcLabels.map(() => null)];
  const padCount = recentHist.length - 1;
  const lastActual = recentHist[recentHist.length - 1]?.close ?? forecast.lastClose;

  const predSeries: Array<number | null> = [
    ...new Array(padCount).fill(null),
    lastActual,
    ...forecast.forecast.map((f) => f.predicted),
  ];
  const upper95Series: Array<number | null> = [
    ...new Array(padCount).fill(null),
    lastActual,
    ...forecast.forecast.map((f) => f.upper95),
  ];
  const lower95Series: Array<number | null> = [
    ...new Array(padCount).fill(null),
    lastActual,
    ...forecast.forecast.map((f) => f.lower95),
  ];

  APP.charts.marketForecast = new Chart(ctx, {
    type: 'line',
    data: {
      labels: allLabels,
      datasets: [
        {
          label: 'Actual Close',
          data: histSeries,
          borderColor: '#94a3b8',
          borderWidth: 2,
          pointRadius: 1.5,
          tension: 0.2,
        },
        {
          label: `${forecast.selectedModel} Forecast`,
          data: predSeries,
          borderColor: '#c9a84c',
          borderWidth: 2.5,
          pointRadius: 3,
          pointBackgroundColor: '#c9a84c',
          tension: 0.2,
        },
        {
          label: '95% Upper Bound',
          data: upper95Series,
          borderColor: 'rgba(34, 197, 94, 0.45)',
          borderDash: [4, 4],
          borderWidth: 1.2,
          pointRadius: 0,
        },
        {
          label: '95% Lower Bound',
          data: lower95Series,
          borderColor: 'rgba(239, 68, 68, 0.45)',
          borderDash: [4, 4],
          borderWidth: 1.2,
          pointRadius: 0,
          fill: '-1',
          backgroundColor: 'rgba(201, 168, 76, 0.08)',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#94a3b8', boxWidth: 10, font: { size: 10 } } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#94a3b8', maxTicksLimit: 8, font: { size: 10 } } },
        y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#94a3b8', font: { size: 10 } } },
      },
    },
  });
}

export async function runPortfolioRiskAnalysis(): Promise<void> {
  const resultBox = document.getElementById('portfolio-risk-result');
  const btn = document.getElementById('portfolio-risk-btn') as HTMLButtonElement | null;
  if (btn) btn.disabled = true;

  const checked = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="portfolio-symbol"]:checked')
  ).map((el) => el.value);

  if (checked.length < 2) {
    showToast('Select at least 2 NSE equities for portfolio risk analysis', 'info');
    if (btn) btn.disabled = false;
    return;
  }

  try {
    const equalWeight = 100 / checked.length;
    const data = await apiComputePortfolioRisk({
      range: APP.selectedRange,
      holdings: checked.map((symbol) => ({ symbol, weight: equalWeight })),
    });

    if (resultBox) {
      resultBox.classList.remove('hidden');
      resultBox.innerHTML = `
        <div class="grid grid-cols-2 md:grid-cols-3 gap-3">
          <div class="p-3 rounded-xl bg-white/5 border border-white/5">
            <p class="text-[10px] text-secondary uppercase font-bold">Portfolio Ann. Return</p>
            <p class="text-lg font-bold mono ${data.portfolio.annualizedReturnPct >= 0 ? 'text-green-400' : 'text-red-400'}">${data.portfolio.annualizedReturnPct >= 0 ? '+' : ''}${data.portfolio.annualizedReturnPct.toFixed(2)}%</p>
          </div>
          <div class="p-3 rounded-xl bg-white/5 border border-white/5">
            <p class="text-[10px] text-secondary uppercase font-bold">Annualized Volatility</p>
            <p class="text-lg font-bold mono text-gold">${data.portfolio.annualizedVolatilityPct.toFixed(2)}%</p>
          </div>
          <div class="p-3 rounded-xl bg-white/5 border border-white/5">
            <p class="text-[10px] text-secondary uppercase font-bold">Sharpe (Rf ${data.riskFreeRatePct}%)</p>
            <p class="text-lg font-bold mono">${data.portfolio.sharpeRatio.toFixed(2)}</p>
          </div>
          <div class="p-3 rounded-xl bg-white/5 border border-white/5">
            <p class="text-[10px] text-secondary uppercase font-bold">Max Drawdown</p>
            <p class="text-lg font-bold mono text-red-400">-${data.portfolio.maxDrawdownPct.toFixed(2)}%</p>
          </div>
          <div class="p-3 rounded-xl bg-white/5 border border-white/5">
            <p class="text-[10px] text-secondary uppercase font-bold">Daily 95% VaR</p>
            <p class="text-lg font-bold mono text-red-400">-${data.portfolio.valueAtRisk95Pct.toFixed(2)}%</p>
          </div>
          <div class="p-3 rounded-xl bg-white/5 border border-white/5">
            <p class="text-[10px] text-secondary uppercase font-bold">Diversification Ratio</p>
            <p class="text-lg font-bold mono text-emerald-400">${data.portfolio.diversificationRatio.toFixed(2)}x</p>
          </div>
        </div>
        <p class="text-[10px] text-secondary mono pt-2">Aligned across ${data.alignedTradingDays} common trading sessions (${escapeHtml(data.range)}).</p>
      `;
    }
    showToast('Portfolio risk analytics computed', 'success');
  } catch (err) {
    showToast((err as Error).message || 'Portfolio risk calculation failed', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function runMarketAiSynthesis(): Promise<void> {
  const box = document.getElementById('market-ai-synthesis');
  const btn = document.getElementById('market-ai-btn') as HTMLButtonElement | null;
  if (!box) return;
  if (btn) btn.disabled = true;

  box.classList.remove('hidden');
  box.innerHTML = `<p class="text-xs text-gold italic">Synthesizing live indicators & news catalysts for ${escapeHtml(APP.selectedSymbol)}...</p>`;

  try {
    const data = await apiGenerateMarketSynthesis(APP.selectedSymbol, APP.selectedRange);
    const stanceColor =
      data.stance === 'Constructive'
        ? 'text-green-400 border-green-500/30 bg-green-500/10'
        : data.stance === 'Cautious'
          ? 'text-red-400 border-red-500/30 bg-red-500/10'
          : 'text-gold border-gold/30 bg-gold/10';

    const sourcesHtml =
      data.sources.length > 0
        ? `<div class="pt-3 border-t border-white/10 space-y-1">
            <p class="text-[10px] text-gold font-bold uppercase tracking-widest">Grounded News Sources</p>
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

    box.innerHTML = `
      <div class="flex items-center justify-between gap-2 mb-3">
        <span class="text-[10px] font-bold text-gold uppercase tracking-widest">AI Technical + News Synthesis</span>
        <span class="px-2.5 py-0.5 rounded-full border text-[10px] font-bold uppercase ${stanceColor}">${escapeHtml(data.stance)}</span>
      </div>
      <p class="text-xs leading-relaxed mb-2"><strong class="text-gold">Technical Readout:</strong> ${escapeHtml(data.technicalReadout)}</p>
      <p class="text-xs text-secondary leading-relaxed mb-3"><strong class="text-gold">News Catalysts:</strong> ${escapeHtml(data.newsCatalystSummary)}</p>
      <div class="space-y-1.5 mb-3">
        <p class="text-[10px] text-secondary uppercase font-bold tracking-widest">Key Risk Factors</p>
        ${(data.riskFactors || []).map((r) => `<p class="text-xs text-secondary">• ${escapeHtml(r)}</p>`).join('')}
      </div>
      ${sourcesHtml}
    `;
    refreshIcons();
  } catch (err) {
    box.innerHTML = `<p class="text-xs text-red-400">${escapeHtml((err as Error).message || 'AI synthesis unavailable')}</p>`;
  } finally {
    if (btn) btn.disabled = false;
  }
}
