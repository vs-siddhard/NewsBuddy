import { APP } from '../state/appState.ts';
import { apiGenerateVideoScript, type VideoScene } from '../services/apiClient.ts';
import { escapeHtml } from '../utils/sanitize.ts';
import { refreshIcons } from '../utils/icons.ts';
import { shareContent, showToast } from './ui.ts';

let isPlaying = false;
let isExporting = false;

export async function generateVideoScript(): Promise<void> {
  const input = (document.getElementById('studio-input') as HTMLTextAreaElement | null)?.value.trim() || '';
  if (!input) return;

  const btnText = document.getElementById('video-btn-text');
  const spinner = document.getElementById('video-btn-spinner');
  btnText?.classList.add('hidden');
  spinner?.classList.remove('hidden');

  try {
    const lang = (document.getElementById('video-lang') as HTMLSelectElement | null)?.value || 'en-IN';
    const data = await apiGenerateVideoScript(input, lang);

    APP.videoScript = data.scenes;
    renderStoryboard();
    document.getElementById('video-status')?.classList.add('hidden');
    document.getElementById('play-btn')?.classList.remove('hidden');
    document.getElementById('video-share-btn')?.classList.remove('hidden');
    document.getElementById('video-export-btn')?.classList.remove('hidden');
    showToast('Editable storyboard ready', 'success');
  } catch (e) {
    showToast((e as Error).message || 'Storyboard generation failed', 'error');
  } finally {
    btnText?.classList.remove('hidden');
    spinner?.classList.add('hidden');
  }
}

export function updateVideoRatio(): void {
  const ratio = ((document.getElementById('video-ratio') as HTMLSelectElement | null)?.value || '9/16') as
    | '9/16'
    | '16/9'
    | '1/1';
  APP.videoRatio = ratio;
  const preview = document.querySelector<HTMLElement>('.video-preview');
  const parent = preview?.parentElement?.parentElement;
  const canvas = document.getElementById('video-canvas');
  if (!preview || !parent || !canvas) return;

  preview.style.aspectRatio = ratio;

  if (ratio === '16/9') {
    preview.style.maxWidth = '100%';
    parent.style.width = '560px';
    canvas.classList.replace('p-8', 'p-12');
  } else if (ratio === '1/1') {
    preview.style.maxWidth = '400px';
    parent.style.width = '400px';
    canvas.classList.replace('p-12', 'p-8');
  } else {
    preview.style.maxWidth = '320px';
    parent.style.width = '360px';
    canvas.classList.replace('p-12', 'p-8');
  }
}

export function renderStoryboard(): void {
  const list = document.getElementById('scene-list');
  if (!list || !APP.videoScript) return;

  list.innerHTML = '';
  const fragment = document.createDocumentFragment();

  APP.videoScript.forEach((scene, i) => {
    const card = document.createElement('div');
    card.className = 'glass p-4 rounded-2xl border border-white/10 space-y-3';
    card.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2.5">
          <div class="w-7 h-7 rounded-full bg-gold/20 text-gold flex items-center justify-center font-bold text-xs">${i + 1}</div>
          <span class="text-[10px] font-bold text-secondary uppercase tracking-widest">Scene ${i + 1} (Editable)</span>
        </div>
        <div class="flex items-center gap-2 text-[10px] text-secondary mono">
          <label class="flex items-center gap-1">
            <span>Sec:</span>
            <input data-field="duration" type="number" min="2" max="15" value="${escapeHtml(scene.duration)}" class="w-12 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs focus:outline-none focus:border-gold" />
          </label>
          <label class="flex items-center gap-1">
            <span>Tag:</span>
            <input data-field="keyword" type="text" maxlength="24" value="${escapeHtml(scene.keyword)}" class="w-24 bg-white/5 border border-white/10 rounded px-1.5 py-0.5 text-xs focus:outline-none focus:border-gold" />
          </label>
        </div>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input data-field="headline" type="text" maxlength="120" value="${escapeHtml(scene.headline)}" placeholder="Scene headline" class="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs font-bold focus:outline-none focus:border-gold" />
        <input data-field="subtitle" type="text" maxlength="120" value="${escapeHtml(scene.subtitle)}" placeholder="Scene subtitle" class="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs text-gold focus:outline-none focus:border-gold" />
      </div>
      <textarea data-field="narration" rows="2" maxlength="400" class="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs text-secondary focus:outline-none focus:border-gold resize-none" placeholder="Voiceover narration">${escapeHtml(scene.narration)}</textarea>
    `;

    card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-field]').forEach((input) => {
      input.addEventListener('input', () => {
        if (!APP.videoScript || !APP.videoScript[i]) return;
        const field = input.getAttribute('data-field') as keyof VideoScene;
        if (field === 'duration') {
          const parsed = Number(input.value);
          APP.videoScript[i].duration = Number.isFinite(parsed) ? Math.min(15, Math.max(2, parsed)) : 5;
        } else {
          APP.videoScript[i][field] = input.value;
        }
      });
    });

    fragment.appendChild(card);
  });

  list.appendChild(fragment);
  refreshIcons();
}

function getSceneImageUrl(scene: VideoScene): string {
  const seed = encodeURIComponent((scene.keyword || scene.headline.split(' ')[0] || 'finance').replace(/[^a-zA-Z0-9_-]/g, ''));
  const [w, h] = APP.videoRatio === '16/9' ? [1280, 720] : APP.videoRatio === '1/1' ? [960, 960] : [720, 1280];
  return `https://picsum.photos/seed/${seed}/${w}/${h}`;
}

function preloadImage(scene: VideoScene): void {
  const url = getSceneImageUrl(scene);
  if (!APP.imageCache.has(url)) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    APP.imageCache.set(url, img);
  }
}

export async function playVideo(): Promise<void> {
  if (isPlaying || !APP.videoScript) return;

  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  isPlaying = true;
  document.getElementById('play-btn')?.classList.add('hidden');
  document.getElementById('video-overlay')?.classList.add('hidden');

  const lang = (document.getElementById('video-lang') as HTMLSelectElement | null)?.value || 'en-IN';

  try {
    for (let i = 0; i < APP.videoScript.length; i++) {
      if (i + 1 < APP.videoScript.length) preloadImage(APP.videoScript[i + 1]);
      await playScene(APP.videoScript[i], lang);
    }
  } catch (err) {
    showToast(`Playback error: ${(err as Error).message}`, 'error');
  } finally {
    isPlaying = false;
    document.getElementById('play-btn')?.classList.remove('hidden');
    document.getElementById('video-overlay')?.classList.remove('hidden');
    const status = document.getElementById('video-status');
    if (status) {
      status.textContent = 'Replay Story';
      status.classList.remove('hidden');
    }
  }
}

async function playScene(scene: VideoScene, lang: string): Promise<void> {
  return new Promise((resolve) => {
    const headline = document.getElementById('preview-headline');
    const subtitle = document.getElementById('preview-subtitle');
    const progress = document.getElementById('video-progress');
    const bg = document.getElementById('video-bg');
    const canvas = document.getElementById('video-canvas');
    if (!headline || !subtitle || !progress || !bg || !canvas) {
      resolve();
      return;
    }

    canvas.style.opacity = '0';
    canvas.style.transform = 'scale(0.95)';

    setTimeout(() => {
      headline.textContent = scene.headline;
      subtitle.textContent = scene.subtitle;
      bg.style.backgroundImage = `url('${getSceneImageUrl(scene)}')`;

      canvas.style.opacity = '1';
      canvas.style.transform = 'scale(1)';

      bg.style.transition = `transform ${scene.duration + 1}s ease-out`;
      bg.style.transform = 'scale(1.1)';
      setTimeout(() => {
        bg.style.transform = 'scale(1.28) rotate(1deg)';
      }, 50);

      progress.style.transition = 'none';
      progress.style.width = '0%';

      let resolved = false;
      const finish = () => {
        if (resolved) return;
        resolved = true;
        resolve();
      };

      setTimeout(() => {
        progress.style.transition = `width ${scene.duration}s linear`;
        progress.style.width = '100%';
      }, 50);

      if ('speechSynthesis' in window) {
        const utterance = new SpeechSynthesisUtterance(scene.narration);
        utterance.lang = lang;
        utterance.rate = 1.0;
        utterance.onend = finish;
        utterance.onerror = finish;
        window.speechSynthesis.speak(utterance);
      }

      setTimeout(finish, (scene.duration + 2) * 1000);
    }, 350);
  });
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  startY: number,
  maxWidth: number,
  lineHeight: number
): number {
  const words = text.split(/\s+/);
  let line = '';
  let y = startY;
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width > maxWidth && line) {
      ctx.fillText(line, x, y);
      line = word;
      y += lineHeight;
    } else {
      line = candidate;
    }
  }
  if (line) {
    ctx.fillText(line, x, y);
    y += lineHeight;
  }
  return y;
}

export async function exportStoryboardVideo(): Promise<void> {
  if (isExporting || !APP.videoScript || APP.videoScript.length === 0) return;
  if (typeof MediaRecorder === 'undefined') {
    showToast('Video recording is not supported in this browser.', 'error');
    return;
  }

  isExporting = true;
  const exportBtn = document.getElementById('video-export-btn') as HTMLButtonElement | null;
  if (exportBtn) exportBtn.disabled = true;
  showToast('Rendering storyboard video...', 'info');

  try {
    const [w, h] = APP.videoRatio === '16/9' ? [1280, 720] : APP.videoRatio === '1/1' ? [720, 720] : [720, 1280];
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    const mimeCandidates = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: BlobPart[] = [];

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const stopped = new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    });

    recorder.start();

    for (let sIdx = 0; sIdx < APP.videoScript.length; sIdx++) {
      const scene = APP.videoScript[sIdx];
      const durationMs = Math.max(2000, Math.min(8000, scene.duration * 1000));
      const frames = Math.max(24, Math.round((durationMs / 1000) * 24));

      for (let f = 0; f < frames; f++) {
        const progress = f / frames;
        // Dark editorial gradient background with subtle motion
        const grad = ctx.createLinearGradient(0, 0, w * (0.3 + progress * 0.4), h);
        grad.addColorStop(0, '#050a14');
        grad.addColorStop(0.55, '#0d1526');
        grad.addColorStop(1, '#1a2338');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        // Subtle gold accent glow
        const glow = ctx.createRadialGradient(w * (0.2 + progress * 0.5), h * 0.25, 20, w * 0.5, h * 0.3, w * 0.7);
        glow.addColorStop(0, 'rgba(201, 168, 76, 0.22)');
        glow.addColorStop(1, 'rgba(5, 10, 20, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);

        // Progress bar at top
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fillRect(48, 42, w - 96, 8);
        ctx.fillStyle = '#c9a84c';
        ctx.fillRect(48, 42, (w - 96) * ((sIdx + progress) / APP.videoScript.length), 8);

        // Brand tag
        ctx.fillStyle = '#c9a84c';
        ctx.font = 'bold 20px sans-serif';
        ctx.fillText(`NEWSBUDDY STUDIO • SCENE ${sIdx + 1}/${APP.videoScript.length}`, 48, 96);

        // Headline & Subtitle
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${w >= 1000 ? 52 : 42}px Georgia, serif`;
        const nextY = wrapCanvasText(ctx, scene.headline, 48, h * 0.48, w - 96, w >= 1000 ? 64 : 52);

        ctx.fillStyle = '#e0c87d';
        ctx.font = 'bold 24px sans-serif';
        const subEndY = wrapCanvasText(ctx, scene.subtitle.toUpperCase(), 48, nextY + 24, w - 96, 32);

        ctx.fillStyle = '#cbd5e1';
        ctx.font = '22px sans-serif';
        wrapCanvasText(ctx, scene.narration, 48, subEndY + 28, w - 96, 30);

        await new Promise((r) => setTimeout(r, 40));
      }
    }

    recorder.stop();
    const blob = await stopped;
    const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `newsbuddy-storyboard.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast(`Storyboard exported (.${ext})`, 'success');
  } catch (err) {
    showToast(`Video export failed: ${(err as Error).message}`, 'error');
  } finally {
    isExporting = false;
    if (exportBtn) exportBtn.disabled = false;
  }
}

export function shareVideo(): void {
  if (!APP.videoScript || APP.videoScript.length === 0) return;
  const headline = APP.videoScript[0].headline;
  const summary = APP.videoScript.map((s) => s.headline).join(' -> ');
  void shareContent(`Video Story: ${headline}`, summary);
}
