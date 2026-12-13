import { APP, saveToDB } from '../state/appState.ts';
import { safeHttpUrl } from '../utils/sanitize.ts';
import { refreshIcons } from '../utils/icons.ts';

export function showToast(msg: string, type: 'info' | 'success' | 'error' = 'info'): void {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast glass border ${
    type === 'success' ? 'border-green-500/50' : type === 'error' ? 'border-red-500/50' : 'border-gold/50'
  }`;

  const icon = type === 'success' ? 'check-circle' : type === 'error' ? 'alert-circle' : 'info';
  const iconEl = document.createElement('i');
  iconEl.setAttribute('data-lucide', icon);
  iconEl.className = `w-5 h-5 ${
    type === 'success' ? 'text-green-500' : type === 'error' ? 'text-red-500' : 'text-gold'
  }`;
  const spanEl = document.createElement('span');
  spanEl.className = 'text-xs font-medium';
  spanEl.textContent = String(msg);
  toast.appendChild(iconEl);
  toast.appendChild(spanEl);

  container.appendChild(toast);
  refreshIcons();

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(100%)';
    setTimeout(() => toast.remove(), 300);
  }, 3200);
}

export async function shareContent(title: string, text: string, sourceUrl?: string): Promise<void> {
  const shareData = {
    title,
    text: `${text}\n\nCheck out this AI-powered business insight on NewsBuddy!`,
    url: safeHttpUrl(sourceUrl) || window.location.href,
  };

  try {
    if (navigator.share) {
      await navigator.share(shareData);
      showToast('Shared successfully', 'success');
    } else {
      await navigator.clipboard.writeText(`${shareData.title}\n${shareData.text}\n${shareData.url}`);
      showToast('Link copied to clipboard', 'success');
    }
  } catch (err) {
    if ((err as { name?: string })?.name !== 'AbortError') {
      showToast('Sharing failed', 'error');
    }
  }
}

export function speakText(text: string, lang: string): void {
  if (!('speechSynthesis' in window)) {
    showToast('Browser speech synthesis is unavailable on this device.', 'error');
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  window.speechSynthesis.speak(utterance);
}

export function toggleSidebar(): void {
  APP.isSidebarOpen = !APP.isSidebarOpen;
  document.querySelector('.sidebar')?.classList.toggle('active', APP.isSidebarOpen);
}

export function updateThemeIcon(): void {
  const icon = document.getElementById('theme-icon');
  if (!icon) return;
  icon.setAttribute('data-lucide', APP.theme === 'dark' ? 'sun' : 'moon');
  refreshIcons();
}

export function toggleTheme(): void {
  APP.theme = APP.theme === 'dark' ? 'light' : 'dark';
  document.body.classList.toggle('light-theme', APP.theme === 'light');
  saveToDB('settings', 'theme', APP.theme).catch(() => undefined);
  updateThemeIcon();
}

export function updateOnlineStatus(): void {
  APP.isOnline = navigator.onLine;
  document.body.classList.toggle('is-offline', !APP.isOnline);
  if (APP.isOnline) {
    showToast('Connection re-established. Refresh to fetch latest news.', 'success');
  } else {
    showToast('You are offline. Viewing saved content.', 'error');
  }
}
