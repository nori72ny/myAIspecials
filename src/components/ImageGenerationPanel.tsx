import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { applyOriginImageStyle, type OriginImageStyleChoice } from '../creative/originImageStyle';
import OriginComposer from './OriginComposer';

type ImageRatio = '1:1' | '16:9' | '9:16' | '4:5' | '3:2' | '2:3';
type ImageResolution = '1024' | '1536';

type Props = {
  language: 'ja' | 'en';
  onClose: () => void;
  onGenerate: (prompt: string, width: number, height: number) => void;
  /** ホーム文・前回の下書きの引き継ぎ（UI/UX P0）。 */
  initialPrompt?: string;
  /** 引き継ぎ文が既存の下書きと違うときの上書き確認対象。 */
  pendingPrompt?: string | null;
  onPromptChange?: (prompt: string) => void;
  onResolvePendingPrompt?: (replace: boolean) => void;
};

const RATIOS: readonly ImageRatio[] = ['1:1', '16:9', '9:16', '4:5', '3:2', '2:3'];

const RATIO_LABELS_JA: Record<ImageRatio, string> = {
  '1:1': '1:1（正方形）',
  '16:9': '16:9（横長）',
  '9:16': '9:16（縦長）',
  '4:5': '4:5（やや縦長）',
  '3:2': '3:2（やや横長）',
  '2:3': '2:3（縦長）',
};

export default function ImageGenerationPanel({ language, onClose, onGenerate, initialPrompt = '', pendingPrompt = null, onPromptChange, onResolvePendingPrompt }: Props) {
  const [prompt, setPrompt] = useState(initialPrompt);
  // 上書き確認で「置き換える」を選んだら、引き継ぎ文を反映する。
  useEffect(() => { if (!pendingPrompt) setPrompt(initialPrompt); }, [initialPrompt, pendingPrompt]);
  const [ratio, setRatio] = useState<ImageRatio>('1:1');
  const [resolution, setResolution] = useState<ImageResolution>('1024');
  const [style, setStyle] = useState<OriginImageStyleChoice>('auto');
  const [error, setError] = useState('');
  const dialogRef = useRef<HTMLElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  useEffect(() => {
    promptRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled]), select:not([disabled]), input:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])',
      ) ?? []).filter((element) => {
        // Controls inside a closed <details> are not rendered and cannot
        // take focus; its <summary> stays focusable so the disclosure can
        // still be opened from the keyboard.
        const details = element.closest('details');
        return !details || details.open || element.tagName === 'SUMMARY';
      });
      if (!focusable.length) { event.preventDefault(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
        event.preventDefault(); first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previouslyFocusedRef.current?.focus();
    };
  }, [onClose]);

  const dimensions = useMemo(() => {
    const [ratioWidthText, ratioHeightText] = ratio.split(':');
    const ratioWidth = Number(ratioWidthText);
    const ratioHeight = Number(ratioHeightText);
    const longestEdge = Number(resolution);
    const scale = longestEdge / Math.max(ratioWidth, ratioHeight);
    return {
      width: Math.max(256, Math.round(ratioWidth * scale)),
      height: Math.max(256, Math.round(ratioHeight * scale)),
    };
  }, [ratio, resolution]);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = prompt.normalize('NFKC').trim();
    if (!value) {
      setError(language === 'ja' ? '作りたい画像の内容を書いてください。' : 'Write what you want the image to show.');
      return;
    }
    if (value.length > 2_000) {
      setError(language === 'ja' ? '作りたい画像は2,000文字以内にしてください。' : 'Keep the image description within 2,000 characters.');
      return;
    }
    onGenerate(applyOriginImageStyle(value, style), dimensions.width, dimensions.height);
  };

  const ja = language === 'ja';
  // Availability is decided per request by the server-side free-proof
  // pipeline: it proves $0.00 cost before any inference runs and fails
  // closed when it cannot. The panel therefore does not pre-check a
  // status endpoint; it lets the generation result (or its failure
  // reason) speak for itself. The contract itself is unchanged, but it
  // is no longer restated as visible copy in the sheet (owner decision
  // 2026-11-11: keep the sheet to the essentials).

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-[var(--scrim)] p-0 backdrop-blur-[3px] sm:items-center sm:p-4 sm:pb-5" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="origin-image-panel-title" data-testid="origin-image-generation-panel" className="origin-surface origin-sheet-safe-area-bottom max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-[var(--border-default)] p-4 shadow-2xl sm:rounded-3xl sm:p-6">
        <header className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 id="origin-image-panel-title" className="m-0 mt-1 text-lg font-semibold">{ja ? '画像を生成' : 'Generate an image'}</h2>
            <p className="origin-muted m-0 mt-1 text-sm">{ja ? '作りたい画像の内容を書いてください。縦横比や解像度は「詳細設定」で変えられます。' : 'Write what you want the image to show. Aspect ratio and resolution can be changed under “Advanced settings.”'}</p>
          </div>
          <button type="button" aria-label={ja ? '閉じる' : 'Close'} onClick={onClose} className="origin-secondary-button origin-close-button"><X aria-hidden="true" size={18} /></button>
        </header>
        {/* The global light/dark overrides in index.css paint every <form>
            as a bordered pale card (built for the bottom composer). Inside
            this sheet that card became a second frame within the sheet's
            own frame and squeezed the content, so the form opts out with
            important utilities (layered !important outranks the unlayered
            !important overrides) and the sheet surface stays the only
            background. */}
        <form onSubmit={submit} className="grid gap-4 rounded-none! border-none! bg-transparent! shadow-none!">
          {pendingPrompt && <div data-testid="origin-image-handoff-confirm" role="alert" className="origin-surface-muted grid gap-2 rounded-xl px-3 py-2 text-sm">
            <span className="font-semibold">{ja ? 'チャットで書いた文章があります。今の下書きを置き換えますか？' : 'You wrote text in chat. Replace the current draft with it?'}</span>
            <span className="origin-muted break-words">{pendingPrompt}</span>
            <span className="flex flex-wrap gap-2">
              <button type="button" data-testid="origin-image-handoff-replace" onClick={() => onResolvePendingPrompt?.(true)} className="origin-primary-button min-h-11 px-3 text-sm font-semibold">{ja ? '置き換える' : 'Replace'}</button>
              <button type="button" data-testid="origin-image-handoff-keep" onClick={() => onResolvePendingPrompt?.(false)} className="origin-secondary-button min-h-11 px-3 text-sm font-semibold">{ja ? '今の下書きを残す' : 'Keep current draft'}</button>
            </span>
          </div>}
          <label className="grid gap-2 text-sm font-medium">
            {ja ? '作りたい画像' : 'Image brief'}
            <OriginComposer autoResize={{ min: 112, max: 176 }} ref={promptRef} data-testid="origin-image-prompt" value={prompt} onChange={(event) => { setPrompt(event.target.value); onPromptChange?.(event.target.value); setError(''); }} maxLength={2000} rows={4} placeholder={ja ? '例：夕暮れの海辺、映画のワンシーンのような光、人物なし' : 'Example: a quiet beach at sunset, cinematic lighting, no people'} className="origin-input min-h-28 w-full resize-none rounded-2xl border border-[var(--border-default)] bg-transparent p-3 text-base leading-6" />
          </label>
          <label className="grid gap-2 text-sm font-medium">
            {ja ? '画風' : 'Style'}
            <select data-testid="origin-image-style" value={style} onChange={(event) => setStyle(event.target.value as OriginImageStyleChoice)} className="origin-input min-h-11 rounded-xl border border-[var(--border-default)] bg-transparent px-3 text-base">
              <option value="auto">{ja ? 'おまかせ（依頼文から判定）' : 'Auto (from your request)'}</option>
              <option value="photo">{ja ? '写真風' : 'Photorealistic'}</option>
              <option value="illustration">{ja ? 'イラスト風' : 'Illustration'}</option>
              <option value="manga">{ja ? 'マンガ風' : 'Manga'}</option>
              <option value="watercolor">{ja ? '水彩風' : 'Watercolor'}</option>
              <option value="anime">{ja ? 'アニメ風' : 'Anime'}</option>
              <option value="chibi">{ja ? 'ちびキャラ' : 'Chibi'}</option>
              <option value="ukiyoe">{ja ? '浮世絵風' : 'Ukiyo-e'}</option>
              <option value="pixel">{ja ? 'ピクセルアート' : 'Pixel art'}</option>
              <option value="oil">{ja ? '油彩風' : 'Oil painting'}</option>
              <option value="render3d">{ja ? '3Dレンダー' : '3D render'}</option>
              <option value="flat">{ja ? 'フラットデザイン' : 'Flat design'}</option>
              <option value="lineart">{ja ? '線画' : 'Line art'}</option>
              <option value="cinematic">{ja ? 'シネマティック' : 'Cinematic'}</option>
              <option value="fantasy">{ja ? '幻想的' : 'Fantasy'}</option>
              <option value="retro">{ja ? 'レトロ風' : 'Retro'}</option>
              <option value="minimal">{ja ? 'ミニマル' : 'Minimal'}</option>
            </select>
          </label>
          <details data-testid="origin-image-advanced-settings">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">{ja ? '詳細設定' : 'Advanced settings'}<ChevronRight className="origin-image-advanced-settings__chevron ml-auto h-4 w-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" /></summary>
            <div className="mt-3 grid gap-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="grid gap-2 text-sm font-medium">
                  {ja ? '縦横比' : 'Aspect ratio'}
                  <select data-testid="origin-image-ratio" value={ratio} onChange={(event) => setRatio(event.target.value as ImageRatio)} className="origin-input min-h-11 rounded-xl border border-[var(--border-default)] bg-transparent px-3 text-base">
                    {RATIOS.map((value) => <option key={value} value={value}>{ja ? RATIO_LABELS_JA[value] : value}</option>)}
                  </select>
                </label>
                <label className="grid gap-2 text-sm font-medium">
                  {ja ? '解像度（長辺）' : 'Resolution (long edge)'}
                  <select data-testid="origin-image-resolution" value={resolution} onChange={(event) => setResolution(event.target.value as ImageResolution)} className="origin-input min-h-11 rounded-xl border border-[var(--border-default)] bg-transparent px-3 text-base">
                    <option value="1024">1K · 1024px</option>
                    <option value="1536">1.5K · 1536px</option>
                  </select>
                </label>
              </div>
              <p data-testid="origin-image-dimensions" className="origin-muted m-0 text-sm tabular-nums">{dimensions.width} × {dimensions.height}px · {ratio}</p>
            </div>
          </details>
          {error && <p role="alert" className="m-0 text-sm text-[var(--danger)]">{error}</p>}
          <footer className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="submit" data-testid="origin-image-generate-submit" className="origin-primary-button min-h-11 rounded-xl px-5 text-sm font-semibold">{ja ? '画像を生成する' : 'Generate image'}</button>
          </footer>
        </form>
      </section>
    </div>
  );
}
