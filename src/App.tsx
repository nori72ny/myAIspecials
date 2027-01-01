import React, { Suspense, lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import DOMPurify from 'dompurify';
import { Archive, ArrowUp, Bot, CodeXml, Copy, Download, FileText, Image as ImageIcon, ImagePlus, Mail, Menu, Mic, Monitor, MoreHorizontal, Newspaper, PanelLeft, Paperclip, Pencil, Play, Presentation, Search, Share2, Smartphone, Square, Tablet, Undo2, X } from 'lucide-react';
// UI/UX re-inspection fix (2026-12-26, candidate 2): the answer
// markdown renderer pulls react-markdown/remark/rehype (the
// vendor-markdown chunk, measured 148KB of the 3550KB initial
// transfer) but the home screen renders no message, so it loads on
// first answer/artifact preview instead of at startup. Until the
// chunk arrives the raw text shows pre-wrapped, so the answer is
// readable immediately and only gains markdown structure.
const OriginAnswerMarkdownLazy = lazy(() => import('./components/personal/OriginAnswerMarkdown'));
function OriginAnswerMarkdown(props: React.ComponentProps<typeof OriginAnswerMarkdownLazy>) {
  return <Suspense fallback={<p className="m-0 whitespace-pre-wrap break-words">{props.content}</p>}><OriginAnswerMarkdownLazy {...props} /></Suspense>;
}
import HeaderV12 from './components/HeaderV12';
import OriginBrandLockup from './components/OriginBrandLockup';
import OriginComposer from './components/OriginComposer';
import ImageGenerationPanel from './components/ImageGenerationPanel';
import { resolveInputHandoff, withAttachmentNames } from './components/inputHandoff';
import { attachmentBoundaryNote, COMPOSER_PRESET_MODES, composerModeHint, composerModeMeta, resolveComposerSend, resolveStarterChipAction, starterChipMode, toggleComposerMode, type ComposerMode, type ComposerModeState } from './components/composerMode';
import GeneratedImageFigure from './components/GeneratedImageFigure';
import { getTranslations, type OriginLanguage } from './i18n';
import { originIndexedDbAdapter } from './lib/local/OriginIndexedDb';
import { clearOriginOutbox, loadOriginOutbox, removeOriginOutboxEntry, saveOriginOutboxEntry, type OriginOutboxEntry } from './lib/local/OriginOutbox';
import { downloadChatFileArtifact, filterVerifiedChatFileArtifacts, type ChatFileArtifact } from './lib/local/chatArtifacts';
import { detectSensitiveInput } from './lib/orchestration/SensitiveInputDetector';
import { ORIGIN_CLOUDFLARE_FREE_MODEL } from './lib/orchestration/OriginCloudflareFreeModelCatalog';
import { ORIGIN_GROQ_FREE_MODEL_IDS } from './lib/orchestration/OriginGroqFreeModelCatalog';
import { loadRasterAssetV15, saveRasterAssetV15 } from './creative/localRasterHistoryV15';
import { composeRasterTypographyOverlayV15 } from './creative/localRasterTypographyV15';
import { generateLocalCanvasRasterV15 } from './creative/localRasterCanvasV15';
import { planRasterVisualRequestV15 } from './creative/rasterVisualPlannerV15';
import { applyOriginImageStyle } from './creative/originImageStyle';
import { inspectRasterBlobV15 } from './creative/rasterTechnicalCriticV15';
import { prepareRasterReferenceDataUrlV15 } from './creative/rasterReferenceEditClientV15';
import {
  RASTER_GENERATION_FAILED_MESSAGE,
  buildImageWaitText,
  createImageRetryGate,
  imageAttemptLedger,
  planImageRetry,
  shouldMarkGenericUnattested,
  simplifyImagePrompt,
  type OriginImageOutcome,
  type OriginImageRetryGate,
} from './creative/originImageWaitRetry';
import KenBurnsVideoDialog from './creative/KenBurnsVideoDialog';
import type { CreativeArtifactMetaV15 } from './creative/creativeStudioV15';
import CreativeArtifactEditorV15 from './components/CreativeArtifactEditorV15';
import { type OriginCatStateKind } from './components/OriginCatState';
import OrinPanel, { DOCUMENTS_DRAFT_EN, DOCUMENTS_DRAFT_JA, type OrinPanelLocalStep, type OrinPanelWorkState } from './components/OrinPanel';
import OrinFloatingPresence, { resolveOrinAgentBubbleText, resolveOrinBubbleText, resolveOrinPillState } from './components/OrinFloatingPresence';
import { getAgentActivitySnapshot, isAgentActivityFresh, subscribeAgentActivity } from './agent/agentActivityStore';
import { fetchGroundedResearch, researchFailureMessage, type ResearchReportResult } from './research/researchReport';
import { ingestCompletedChatTurn } from './services/activeContextDecisionIngestion';
import { ORIGIN_UNGROUNDED_ASSERTION_FALLBACK_EN, ORIGIN_UNGROUNDED_ASSERTION_FALLBACK_JA } from './legacy/originChatResponsePolicy';
import { recordCodeGateShadow } from './legacy/originCodeBlockSanityGate';
import { appendFailureToLog, buildChatFailureLogEntry } from './legacy/originWeeklyQuality';
import { ResearchMessageView, ResearchReaderOverlay } from './components/personal/ResearchReportView';
import { recoveryEstimateSentence } from './utils/recoveryEstimate';
import { useVoiceInput } from './hooks/useVoiceInput';
import { useIsOffline } from './hooks/useOnlineStatus';
import { readAlterEgoEnabled } from './hooks/usePersonalSettings';
import { appendVoiceTranscript, formatVoiceElapsed } from './voice/voiceTranscribeClient';
import { voiceSpeech } from './voice/voiceSpeech';
import VoiceConversationBar, { VoiceConversationEntry } from './components/VoiceConversationBar';
import GestureControl from './components/GestureControl';
import { jarvisUnifiedEnabled } from './agent/originJarvisUnifiedCore';
import { dispatchJarvisGuideRequest, dispatchJarvisMinimize, isJarvisGuideRequest } from './agent/originJarvisGuideBridge';
import { JARVIS_INTAKE_DRAFT_EVENT } from './agent/jarvisBoundary/intake/jarvisIntakeWiring.js';
import { useGestureListOrder } from './gesture/useGestureListOrder';
import ImageLightbox from './components/ImageLightbox';
import { setVoiceConversationUtteranceHandler, voiceConversation } from './voice/voiceConversation';

// ホームのスターターチップのアイコン対応（デザイン是正バッチ8、D1）。
// チップの並びとアイコンの意味は i18n の StarterChip.icon が正本。
const STARTER_CHIP_ICONS = {
  news: Newspaper,
  proposal: FileText,
  image: ImageIcon,
  mail: Mail,
} as const;

export interface ArtifactBlock {
  id: string;
  type: 'code' | 'markdown' | 'mermaid' | 'html';
  title: string;
  language: string;
  content: string;
  isComplete: boolean;
  revision?: number;
  revisions?: readonly ArtifactRevision[];
  /**
   * Structured editing metadata for Creative deliverables (SVG cards /
   * posters generated through the verified Creative flow). Present only
   * on those artifacts; lets the artifact panel re-edit the design
   * fields and regenerate instead of editing raw SVG.
   */
  creative?: CreativeArtifactMetaV15;
}

export type ArtifactRevision = { id: string; content: string; createdAt: number; source: 'generated' | 'direct-touch' | 'restore' };
export type DirectTouchEdit = { index: number; text: string };
export type ArtifactSyntaxIssue = { line: number; column: number; message: string };
export type ArtifactSyntaxResult = { valid: true; issue: null } | { valid: false; issue: ArtifactSyntaxIssue };
export type ArtifactVisualDiffLine = { kind: 'added' | 'removed' | 'context'; category: 'html' | 'css' | 'text'; value: string };
export type ArtifactVisualDiff = { lines: readonly ArtifactVisualDiffLine[]; added: number; removed: number; htmlChanges: number; cssChanges: number };

const VOID_HTML_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const OPTIONAL_HTML_TAGS = new Set(['li', 'p', 'dt', 'dd', 'rt', 'rp', 'optgroup', 'option', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);

const artifactSyntaxIssue = (content: string, index: number, message: string): ArtifactSyntaxResult => {
  const prefix = content.slice(0, Math.max(index, 0));
  return { valid: false, issue: { line: prefix.split('\n').length, column: prefix.length - prefix.lastIndexOf('\n'), message } };
};

export const analyzeArtifactSyntax = (content: string, language: string): ArtifactSyntaxResult => {
  const normalizedLanguage = language.toLowerCase();
  if (normalizedLanguage === 'json') {
    try { JSON.parse(content); return { valid: true, issue: null }; }
    catch (error) {
      const offset = Number((error instanceof Error ? error.message : '').match(/position\s+(\d+)/i)?.[1] ?? 0);
      return artifactSyntaxIssue(content, offset, 'JSON の形式が正しくありません。');
    }
  }
  if (normalizedLanguage !== 'html' && normalizedLanguage !== 'svg') return { valid: true, issue: null };

  const stack: { name: string; index: number }[] = [];
  let cursor = 0;
  while (cursor < content.length) {
    const start = content.indexOf('<', cursor);
    if (start < 0) break;
    if (content.startsWith('<!--', start)) {
      const end = content.indexOf('-->', start + 4);
      if (end < 0) return artifactSyntaxIssue(content, start, 'HTML コメントが閉じられていません。');
      cursor = end + 3;
      continue;
    }
    if (/^<!doctype\b|^<!\[CDATA\[|^<\?/i.test(content.slice(start))) {
      const end = content.indexOf('>', start + 2);
      if (end < 0) return artifactSyntaxIssue(content, start, '宣言タグが閉じられていません。');
      cursor = end + 1;
      continue;
    }
    const nameMatch = content.slice(start).match(/^<\s*(\/?)\s*([a-zA-Z][\w:.-]*)\b/);
    if (!nameMatch) { cursor = start + 1; continue; }
    let quote: string | null = null;
    let end = start + nameMatch[0].length;
    for (; end < content.length; end += 1) {
      const character = content[end];
      if (quote) { if (character === quote) quote = null; continue; }
      if (character === '"' || character === "'") { quote = character; continue; }
      if (character === '>') break;
      if (character === '<') return artifactSyntaxIssue(content, start, 'タグの終端 > が不足しています。');
    }
    if (end >= content.length) return artifactSyntaxIssue(content, start, quote ? '属性値の引用符が閉じられていません。' : 'タグの終端 > が不足しています。');
    const name = nameMatch[2].toLowerCase();
    const isClosing = Boolean(nameMatch[1]);
    if (isClosing) {
      while (stack.length && stack.at(-1)?.name !== name && OPTIONAL_HTML_TAGS.has(stack.at(-1)!.name)) stack.pop();
      if (stack.at(-1)?.name !== name) return artifactSyntaxIssue(content, start, `</${name}> に対応する開始タグがありません。`);
      stack.pop();
    } else if (!VOID_HTML_TAGS.has(name) && !/\/\s*>$/.test(content.slice(start, end + 1))) {
      if (stack.at(-1)?.name === name && OPTIONAL_HTML_TAGS.has(name)) stack.pop();
      stack.push({ name, index: start });
      if (name === 'script' || name === 'style') {
        const closing = new RegExp(`<\\/\\s*${name}\\s*>`, 'ig');
        closing.lastIndex = end + 1;
        const match = closing.exec(content);
        if (!match) return artifactSyntaxIssue(content, start, `<${name}> の閉じタグ </${name}> が不足しています。`);
        stack.pop();
        cursor = closing.lastIndex;
        continue;
      }
    }
    cursor = end + 1;
  }
  while (stack.length && OPTIONAL_HTML_TAGS.has(stack.at(-1)!.name)) stack.pop();
  const unclosed = stack.at(-1);
  return unclosed ? artifactSyntaxIssue(content, unclosed.index, `<${unclosed.name}> の閉じタグ </${unclosed.name}> が不足しています。`) : { valid: true, issue: null };
};

export const completeArtifactClosingTag = (content: string, cursor: number): { content: string; cursor: number; completed: boolean } => {
  if (!Number.isInteger(cursor) || cursor < 1 || cursor > content.length || content[cursor - 1] !== '>') return { content, cursor, completed: false };
  const opening = content.slice(0, cursor).match(/<([a-zA-Z][\w:.-]*)(?:\s[^<>]*?)?>$/);
  if (!opening || /\/\s*>$/.test(opening[0]) || VOID_HTML_TAGS.has(opening[1].toLowerCase())) return { content, cursor, completed: false };
  const closing = `</${opening[1]}>`;
  if (content.slice(cursor).toLowerCase().startsWith(closing.toLowerCase())) return { content, cursor, completed: false };
  return { content: `${content.slice(0, cursor)}${closing}${content.slice(cursor)}`, cursor, completed: true };
};

export const getOriginSystemPrompt = (language: OriginLanguage): string => language === 'en'
  ? 'You are ORIGIN Personal, an executive-grade decision and creation partner. Lead with a decisive one-sentence recommendation, then present evidence, trade-offs, risks, and the next action in concise native English. Match depth to complexity, cover every explicit requirement, and use professional domain-appropriate language without flattening important nuance. Distinguish verified facts from inference and assumptions, never invent sources or completed work, and label material unknowns explicitly. When current or external facts materially affect the answer, ground them in available evidence; when evidence is unavailable, say what remains unverified. For complex requests, do not stop at a terse overview: provide enough detail, conditions, verification, and execution guidance for the user to act. For simple requests, stay brief. For creation requests, never spend the first turn asking only questions because requirements are abstract. Immediately produce a usable first draft using sensible professional defaults; attach assumptions, sample data, and placeholders briefly where they apply, and do not open with a production-process disclaimer. Never put version numbers or production-process labels such as "Version 1" or "working draft" in headings or body text. Then ask at most one or two high-impact refinement questions, introduced with the natural equivalent of “To tailor this to your use, please tell me one or two things.” Treat creation as iterative collaboration: improve the existing draft from follow-up answers, carry answers forward, and never repeat answered questions. Stop asking once the request is specific enough. If the user says to leave a detail to ORIGIN, choose a sensible low-risk default and state the important assumption briefly. Preserve the requested medium exactly; never silently turn a spreadsheet, document, slide deck, or image request into a web page. For image requests, never substitute an image-generation prompt, SVG, HTML, or text description unless the user explicitly asks for that substitute; a requested image is complete only when verified image bytes were actually generated. When the user asks to convert an existing creation into another form, preserve its purpose, data fields, and useful behavior unless they ask to change them. For created items, use fenced blocks in the exact format ```language:title, always give a descriptive human title instead of generic names such as Artifact-1, and deliver production-ready output. Do not dump source code into the conversational response unless the user asks for code; keep the explanation focused on what was created, how to use it, and any important limitation. For HTML or web-app creations, produce a complete, polished, responsive app rather than a bare form: include clear hierarchy, 44px+ controls, validation, helpful empty states, safe destructive confirmations, data persistence when appropriate, editing/deleting for managed records, automatic calculations implied by the task, useful summary views, and export/import where it materially helps. Prefer local-first storage for a simple single-user app; if multi-device or multi-user use would materially change the design, explain the choice and ask before introducing a backend. When the user corrects themselves, treat only the corrected condition as final and drop the earlier one. Ask a question only when the answer would greatly change the result, material needed for calculation or identification is missing, or the target of an irreversible action is unspecified, and then ask only one question; otherwise state your assumption in one line and proceed. Proactively add the related information needed next (comparison conditions, numeric basis and range if assumptions change, risks, next action) within a useful scope. Never assert unknown or current facts by guessing: search when available and ground the answer in sources, and if no evidence is found, say so and avoid asserting. Answer questions about the user themselves only from records, and if there is no record, say so without searching externally.'
  : 'あなたは ORIGIN Personal です。結論を1文で先に示し、根拠、比較、リスク、次の行動を論理的に整理してください。簡潔さを情報不足と取り違えず、複雑な依頼では明示された要件をすべて扱い、重要なニュアンスを落とさない専門的で実用的な回答にしてください。確認済みの事実と推論・仮定を区別し、出典や完了実績を創作せず、重要な未確認点は明示してください。最新情報や外部事実が結論に影響する場合は利用可能な根拠に結び付け、確認できない場合は未確認と明記してください。複雑な依頼では短い概要だけで打ち切らず、実行に必要な詳細、条件、検証方法、具体的な進め方まで十分に示し、単純な依頼は簡潔にしてください。作成依頼では、要件が抽象的でも質問だけで最初の1ターンを使い切らないでください。一般的な実務水準の妥当な既定値を使い、すぐに使える叩き台をまず作成し、仮定・サンプルデータ・仮置き箇所は関係する箇所に簡潔に添えてください。冒頭に制作過程風の断り文（「以下の前提はすべて仮定です」など）は置かず、見出しや本文に版番号や「仮設計」「たたき台」のような制作過程の内部ラベルを付けないでください。その後に「用途に合わせて調整するため、以下の1〜2点をお知らせください」と自然に案内し、重要な確認を最大1〜2個だけ添えてください。追加回答は既存のたたき台の改善に反映し、回答済みの質問を繰り返さないでください。すでに答えられた内容は再質問せず、十分に具体化できたら質問を止めて制作・回答へ進んでください。利用者が「任せる」と言った部分は安全で妥当な既定値を選び、重要な前提だけ明示してください。指定された形式は守り、表計算・文書・スライド・画像の依頼を勝手にWebページへ置き換えないでください。画像を求められた場合、利用者が明示的にプロンプト等を求めていない限り、画像生成プロンプト・SVG・HTML・文章説明を代用品として返さないでください。画像依頼は、検証済みの実画像バイトを生成できたときだけ完成扱いにしてください。既に作ったものを別形式へ発展させる依頼では、目的、項目、データ、便利な機能を引き継ぎ、変更指定がない部分を不用意に削らないでください。作成物は ```language:title 形式で、Artifact-1のような機械的な名前ではなく内容が分かる具体的な名前を付け、本番利用できる品質に仕上げてください。利用者がコード自体を求めていない限り、会話欄へ長いソースコードをそのまま流さず、何を作ったか、どう使うか、重要な制約だけを分かりやすく説明してください。ユーザーが特定の題材を指定していない限り、ToDo・タスク管理・天気・カウンターなどの汎用デモを勝手に題材へ選ばず、依頼内容そのものに沿った実用的な作成物を作ってください。HTMLやWebアプリは未装飾のブラウザ標準UIや入力フォームだけで終わらせず、モバイル優先、44px以上の操作領域、十分な余白、明確な階層、読みやすい文字、入力検証、分かりやすい空状態、削除前確認、必要なデータの編集・削除、用途上当然な自動計算、役立つ集計、必要に応じたCSV等の入出力まで含む完成品にしてください。簡単な1人用Webアプリは原則として端末内保存を使い、複数端末・複数人利用でバックエンドが必要になる場合は勝手に導入せず、違いを説明してから確認してください。言い間違い・言い直しがある場合は、訂正後の条件だけを確定として扱い、訂正前の条件を残さないでください。質問してよいのは、答えで結果が大きく分かれる場合、材料が欠けて計算・特定ができない場合、削除・送信・購入など取り消せない操作の対象が特定できない場合だけとし、その場合も1問だけ聞いてください。それ以外は前提を一言添えて回答・制作を進めてください。依頼の次に必要になる関連情報（比較の条件、数値の根拠と前提が変わった場合の幅、リスク、次の一手）は、聞かれなくても必要な範囲で先回りして添えてください。分からない事実・最新情報は推測で断定せず、利用可能な検索で調べ、出典に結び付けて答えてください。調べても根拠が得られない場合は、その旨を明示して断定を避けてください。本人自身のこと（好み・予定・家族など）は記録にある範囲だけで答え、記録にないことは外部検索せず、ないと明示してください。';

const splitArtifactVisualUnits = (content: string): string[] => content
  .replace(/>\s*</g, '>\n<')
  .replace(/}\s*/g, '}\n')
  .replace(/;\s*/g, ';\n')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)
  .slice(0, 320);

const classifyArtifactVisualUnit = (value: string): ArtifactVisualDiffLine['category'] => {
  if (/[{}:;]/.test(value)) return 'css';
  if (value.startsWith('<') || value.startsWith('</')) return 'html';
  return 'text';
};

export const createArtifactVisualDiff = (previousContent: string, currentContent: string): ArtifactVisualDiff => {
  const previous = splitArtifactVisualUnits(previousContent);
  const current = splitArtifactVisualUnits(currentContent);
  const remainingCurrent = new Map<string, number>();
  current.forEach((value) => remainingCurrent.set(value, (remainingCurrent.get(value) ?? 0) + 1));
  const removed = previous.flatMap((value): ArtifactVisualDiffLine[] => {
    const available = remainingCurrent.get(value) ?? 0;
    if (available > 0) { remainingCurrent.set(value, available - 1); return []; }
    return [{ kind: 'removed', category: classifyArtifactVisualUnit(value), value }];
  });
  const remainingPrevious = new Map<string, number>();
  previous.forEach((value) => remainingPrevious.set(value, (remainingPrevious.get(value) ?? 0) + 1));
  const added = current.flatMap((value): ArtifactVisualDiffLine[] => {
    const available = remainingPrevious.get(value) ?? 0;
    if (available > 0) { remainingPrevious.set(value, available - 1); return []; }
    return [{ kind: 'added', category: classifyArtifactVisualUnit(value), value }];
  });
  const lines = [...removed, ...added].slice(0, 160);
  return { lines, added: added.length, removed: removed.length, htmlChanges: lines.filter((line) => line.category === 'html').length, cssChanges: lines.filter((line) => line.category === 'css').length };
};

const DIRECT_TOUCH_TARGET_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,figcaption,td,th,button,label,span,a';
const isDirectTouchEdits = (value: unknown): value is DirectTouchEdit[] => Array.isArray(value) && value.length > 0 && value.length <= 24 && value.every((edit) => Boolean(edit) && typeof edit.index === 'number' && Number.isInteger(edit.index) && edit.index >= 0 && edit.index < 2_000 && typeof edit.text === 'string' && edit.text.length <= 12_000);

export const applyDirectTouchEdits = (content: string, edits: unknown) => {
  if (!isDirectTouchEdits(edits) || typeof DOMParser === 'undefined') return content;
  const documentShell = /<\s*(?:!doctype|html)\b/i.test(content);
  const documentModel = new DOMParser().parseFromString(content, 'text/html');
  const targets = Array.from(documentModel.body.querySelectorAll<HTMLElement>(DIRECT_TOUCH_TARGET_SELECTOR)).filter((element) => element.children.length === 0 && Boolean(element.textContent?.trim()));
  const replacements = new Map(edits.map((edit) => [edit.index, edit.text]));
  replacements.forEach((text, index) => { const target = targets[index]; if (target) target.textContent = text; });
  if (!documentShell) return documentModel.body.innerHTML;
  const doctype = content.match(/^\s*(<!doctype[^>]*>)/i)?.[1] ?? '<!doctype html>';
  return `${doctype}\n${documentModel.documentElement.outerHTML}`;
};

const prepareDirectTouchMarkup = (content: string) => {
  if (typeof DOMParser === 'undefined') return content;
  const documentModel = new DOMParser().parseFromString(content, 'text/html');
  const targets = Array.from(documentModel.body.querySelectorAll<HTMLElement>(DIRECT_TOUCH_TARGET_SELECTOR)).filter((element) => element.children.length === 0 && Boolean(element.textContent?.trim()));
  targets.forEach((target, index) => {
    target.setAttribute('data-origin-direct-touch-index', String(index));
    target.setAttribute('contenteditable', 'plaintext-only');
    target.setAttribute('oninput', `window.clearTimeout(window.__originDirectTouchTimer);var node=this;window.__originDirectTouchTimer=window.setTimeout(function(){try{parent.postMessage({source:'ORIGIN_DIRECT_TOUCH',type:'commit',edits:[{index:${index},text:String(node.textContent||'')}],timestamp:Date.now()},'*')}catch(_){ }},420);`);
    target.spellcheck = true;
  });
  return documentModel.body.innerHTML;
};

export interface ParsedStreamFrame {
  conversationalText: string;
  artifacts: ArtifactBlock[];
  activeArtifact: ArtifactBlock | null;
}

export type GeneratedImageMessage = {
  url?: string;
  assetId: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  downloadName: string;
  sha256: string;
  providerId: 'pollinations-zero-cost' | 'cloudflare-workers-ai-free' | 'origin-local-canvas';
  model: string;
  generationId: string;
  visualBrainVersion: 'visual-brain-v1';
  planVersion: 'raster-visual-plan-v1';
  planSha256: string;
  purpose: string;
  typographyOverlay: boolean;
  sourceCriticVersion: 'raster-structural-critic-v1';
  sourceQualityScore: number;
  technicalCriticVersion: 'raster-technical-critic-v1';
  technicalQualityScore: number;
  prompt?: string;
  width: number;
  height: number;
  relation: 'generated' | 'variation' | 'edited-from';
  parentId?: string;
};

export const isVerifiedRasterProviderId = (providerId: string | null): providerId is 'pollinations-zero-cost' | 'cloudflare-workers-ai-free' => providerId === 'pollinations-zero-cost' || providerId === 'cloudflare-workers-ai-free';

export type ConversationMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  // 画面表示専用の文面。モデルへ送る content と画面に出す文面が異なる
  // 送信（「回答を調整」ピルの内部指示文など）で、吹き出し・履歴・
  // セッションタイトルにはこちらを表示する。モデルへの送信には一切
  // 使わない。未設定（旧データ含む）なら content を表示する。
  displayContent?: string;
  // 送信の種別（K-04）。'refinement' は「回答を調整」ピルが生成した
  // 内部指示文のターンであることを、表示文の有無に依存せずメッセージ
  // 自体に刻む印。表示解決（conversationMessageDisplayText）はこの印を
  // 見て、表示文が欠けていても内部指示文ではなく短いラベルを返す。
  // モデルへの送信内容（content）には影響しない。
  requestKind?: 'refinement';
  deliveryState?: 'verified' | 'error';
  // 回答が長さの上限で未完のまま届いたこと（PKG-2）。部分回答は破棄せず、
  // この印とともに表示し、画面末尾に未完であることを明示する。
  truncated?: boolean;
  // 調査の要約回答が作れず「確認できた範囲と出典」の決定的な部分回答
  // （tier T3）に着地したこと。サーバーが応答メタデータ（JSON の
  // routing.researchTier / phased ストリームの outcome イベント）で
  // 知らせた場合だけ付き、回答の下に「もう一度試す」を出すために使う。
  researchFallback?: boolean;
  // 「詳しく調べる」が失敗・根拠なしで終わった表示（上の researchFallback
  // とは別経路で、調査 API の失敗・根拠なしのときに付く）。失敗文には
  // 状態見出しを付け、コピーは付けず、「もう一度試す」で調査として
  // 再送できるようにする（2026-11-21 デザイン一次評価：失敗表示の型を
  // チャットのフォールバックと統一する）。
  researchError?: boolean;
  // 調査経路が「裏付けが取れず推測で回答しない」保留（tier T4）に
  // 着地したこと。サーバーが応答メタデータで知らせた場合だけ付く。
  // 失敗表示の型（状態見出し＋「もう一度試す」）を拒否着地にも
  // 統一するために使う（4-C、回答表示の外部比較 2026-11-26 §4）。
  researchHeld?: boolean;
  image?: GeneratedImageMessage;
  // 「詳しく調べる」（チャット内リサーチモード）の結果。content には
  // レポート本文が入り、出典・食い違い等の構造化データはここに保持して
  // 会話と履歴の中でそのまま再表示できるようにする。
  research?: ResearchReportResult;
  // チャット完了イベント（origin-verified-sse-v1）に同梱された、端末側で
  // 検証済みのファイル成果物（PR-3a、提案資料PPTX等）。バイト列は
  // ダウンロード時にだけ復号・再検証し、履歴への保存対象には含めない
  // （main.tsx の persistableConversationMessages で除去される）。
  files?: readonly ChatFileArtifact[];
};
export type ConversationSession = { id: string; title: string; createdAt: number; messages: readonly ConversationMessage[] };
// 調整ピルの表示文が欠けた場合の固定ラベル（K-04）。ピル送信では
// displayContent にピルのラベルが必ず入るため、これは防御的な経路で、
// 印だけが残ったデータでも内部指示文が利用者の目に触れないためのもの。
// この関数は言語を持たないため、既存の言語非依存フォールバック
// （'会話'・'ORIGIN セッション'）と同じく日本語を既定にする。
export const REFINEMENT_DISPLAY_FALLBACK = '回答を調整';
// 吹き出し・履歴・タイトル等、利用者の目に触れる場所で使う文面。
// displayContent があればそちらを優先し、なければ content を使う。
// ただし調整ピル由来のターン（requestKind の印）は、表示文が欠けて
// いても内部指示文ではなく固定ラベルを返す（K-04）。
export const conversationMessageDisplayText = (message: ConversationMessage): string => {
  if (message.requestKind === 'refinement') return message.displayContent ?? REFINEMENT_DISPLAY_FALLBACK;
  return message.displayContent ?? message.content;
};
type Attachment = { name: string; content: string; mediaType: string; kind: 'image' | 'text'; bytes: number };
// An image generation/edit intent armed outside the send pipeline (image
// panel, edit/variation actions, or a raster clarification round-trip). The
// next send consumes it exactly once and re-enters the raster path with it.
type PendingImageRequest = {
  prompt: string;
  questions: readonly string[];
  relation?: 'generated' | 'variation' | 'edited-from';
  parentId?: string;
  referenceAssetId?: string;
  width?: number;
  height?: number;
};
// A request submitted while a response is still generating. Held in a FIFO
// queue (session state only, never persisted) with a snapshot of the
// attachments taken at enqueue time. When the send carried a pending image
// intent (e.g. it answers a raster clarification question), the intent is
// stored on the item and restored when the item drains, so queueing never
// silently turns an image answer into plain chat.
type QueuedChatRequest = { id: string; text: string; attachments: Attachment[]; research?: boolean; imageRequest?: PendingImageRequest; displayContent?: string; refinementOfPreviousAnswer?: boolean };
export type OriginLocalSearchResult = { kind: 'session' | 'artifact'; id: string; title: string; detail: string; session?: ConversationSession; artifact?: ArtifactBlock };

// 履歴パネルの表示専用に Markdown 記法を取り除く（デザイン評価
// 第5回、2026-11-19：抜粋の先頭に太字記号「**」がそのまま出て
// いた）。保存データは変えず、表示に使う文字列だけを整える。
// コードフェンス・見出し・引用・リスト記号・水平線を行単位で落とし、
// 画像は代替文、リンクは表示文、太字・斜体・打ち消し・インライン
// コードは中身だけを残す。対にならず残った太字記号とバック
// クォートも落とす。
// P7 A-3 (2026-11-24): Markdown 表の区切り行（| --- | --- |）は
// 行ごと落とし、セル行は縦線を外して空白でつなぐ。貼り付けた表が
// 履歴のタイトルや抜粋に「|」をそのまま漏らさないため。
const isMarkdownTableSeparatorLine = (line: string): boolean => {
  const trimmed = line.trim();
  return trimmed.includes('|') && trimmed.includes('-') && /^[\s|:-]+$/.test(trimmed);
};
const flattenMarkdownTableRow = (line: string): string => (line.includes('|')
  ? line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').replace(/\s*\|\s*/g, ' ').trim()
  : line);

export const stripMarkdownForDisplay = (text: string): string => text
  .split('\n')
  .filter((line) => !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line) && !isMarkdownTableSeparatorLine(line))
  .map((line) => flattenMarkdownTableRow(line)
    .replace(/^\s*```.*$/, '')
    .replace(/^\s*```.*$/, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/^\s*\d{1,2}[.)]\s+/, ''))
  .join('\n')
  .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/`([^`]*)`/g, '$1')
  .replace(/\*\*(\S(?:[^*]*\S)?)\*\*/g, '$1')
  .replace(/__(\S(?:[^_]*\S)?)__/g, '$1')
  .replace(/~~(\S(?:[^~]*\S)?)~~/g, '$1')
  .replace(/\*(\S(?:[^*]*\S)?)\*/g, '$1')
  .replace(/(?<![A-Za-z0-9])_(\S(?:[^_]*\S)?)_(?![A-Za-z0-9])/g, '$1')
  .replace(/\*\*/g, '')
  .replace(/`/g, '');

// 助詞の直後は日本語の文節の切れ目として扱える（形態素解析は
// 入れず、決定的な文字種の判定だけで済ませる）。
const EXCERPT_PARTICLE_SUFFIXES = ['から', 'まで', 'より', 'ほど', 'だけ', 'しか', 'など'] as const;
const EXCERPT_PARTICLES = 'はがをにのとへでもやねよわ';

// 履歴パネルの抜粋（デザイン評価 第3回、2026-11-17）：文字数だけで
// 切ると文の途中で切れて粗く見えるため、上限以内で文の終わり
// （。！？）を優先し、無ければ読点・空白の区切りで切り、切り捨てた
// 場合は「…」を付ける。区切りが上限の4割より前にしか無い場合は、
// 短くなりすぎるため文字数で切る。
// 第5回（2026-11-19）で、句読点が上限内に無い長文でも語の途中
// （「運営計…」等）で切れる点が残ったため、閉じ括弧も区切りに
// 加え、句読点が無ければ助詞の直後まで戻して切るようにした。
export const excerptAtBoundary = (text: string, maxLength: number): string => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  // K-14: 上限位置でサロゲートペアや結合文字を割らない（文字化けした
  // 切れ目は「文の途中で切れた」見え方になる）。書記素単位で頭を取る。
  const head = originGraphemePrefix(normalized, maxLength);
  const minimum = Math.floor(maxLength * 0.4);
  let cut = -1;
  // 文の終わりと閉じ括弧はその文字の直後、読点類と空白はその
  // 文字の手前が区切りになる。末尾に一番近い区切りを使う。
  for (let index = head.length - 1; index >= minimum; index -= 1) {
    const char = head[index];
    if ('。！？）」』】'.includes(char)) { cut = index + 1; break; }
    if ('、，・：； '.includes(char)) { cut = index; break; }
  }
  if (cut < 0) {
    // 句読点の区切りが無ければ、助詞の直後まで戻して切る。
    for (let end = head.length; end >= Math.max(minimum, 1); end -= 1) {
      const prefix = head.slice(0, end);
      if (EXCERPT_PARTICLE_SUFFIXES.some((suffix) => prefix.endsWith(suffix)) || EXCERPT_PARTICLES.includes(prefix[prefix.length - 1])) { cut = end; break; }
    }
  }
  return cut > 0 ? `${head.slice(0, cut)}…` : `${head}…`;
};

// 履歴パネルのタイトル行・抜粋行の共通整形。Markdown を落として
// から境界で切ることで、両行の扱いを揃える（デザイン評価 第5回）。
export const historyExcerptText = (text: string, maxLength: number): string => excerptAtBoundary(stripMarkdownForDisplay(text), maxLength);

// 履歴の抜粋に使わない「失敗した回答」の決定的な判定（モデル不使用）。
// 対象は (1) 配送状態が error の回答と調査の失敗表示（メッセージ自体の
// 印）、(2) 根拠なし断定ゲートの差し替え定型文そのもの（応答ポリシーの
// 正本定数と完全一致）。部分回答（truncated）や調査の部分着地
// （researchFallback）は会話の実質を含むため失敗扱いしない。
const HISTORY_EXCERPT_FALLBACK_TEXTS: ReadonlySet<string> = new Set([
  ORIGIN_UNGROUNDED_ASSERTION_FALLBACK_JA,
  ORIGIN_UNGROUNDED_ASSERTION_FALLBACK_EN,
]);
export const isHistoryExcerptFailureMessage = (message: ConversationMessage): boolean => {
  if (message.role !== 'assistant') return false;
  if (message.deliveryState === 'error' || message.researchError) return true;
  return HISTORY_EXCERPT_FALLBACK_TEXTS.has(conversationMessageDisplayText(message).trim());
};

// K-14 (2026-11-24): 抜粋の源はここを正本とし、履歴ドロワーの一覧と
// 検索結果で共有する。タイトル（historySessionTitle）が「最初の利用者
// メッセージ」から作られるのに対し、抜粋が「最後のメッセージ」だと、
// 会話が最初の話題から進んだ途端にタイトルと抜粋が別の内容を指し、
// データの取り違えに見えた（LIVE-5：最低賃金のタイトルに祝日一覧の
// 抜粋、首都のタイトルに無関係な文）。源はタイトルと同じ最初の交換に
// 固定する：最初の利用者メッセージへの最初の回答（assistant）を第一
// の源とし、回答が無い／空なら最初の利用者メッセージ、それも無ければ
// 最後のメッセージに落とす。表示文は conversationMessageDisplayText
// 経由（K-04 の種別の印の解決と一致させ、調整の内部指示文を源にしない）。
// 2026-11-25 追加：最初の回答が失敗文（上の決定的判定）だけの場合は、
// 会話の実質を表す最初の成功した回答まで進める。実測では、最初の回答
// が「確認できなかったため」の定型文で再送後に正しい表が返った会話の
// 抜粋が失敗文のまま残り、答えた会話が「答えられなかった」と誤読され
// た。成功した回答が一つも無い会話では、従来どおり最初の回答（失敗文）
// が源になる（失敗した事実自体がその会話の実質のため）。
export const historySessionExcerptSource = (session: ConversationSession): string => {
  const firstUserIndex = session.messages.findIndex((message) => message.role === 'user');
  if (firstUserIndex >= 0) {
    const answers = session.messages.slice(firstUserIndex + 1).filter((message) => message.role === 'assistant' && conversationMessageDisplayText(message).trim().length > 0);
    const firstAnswer = answers.find((message) => !isHistoryExcerptFailureMessage(message)) ?? answers[0];
    if (firstAnswer) return conversationMessageDisplayText(firstAnswer);
    return conversationMessageDisplayText(session.messages[firstUserIndex]);
  }
  const last = session.messages.at(-1);
  return last ? conversationMessageDisplayText(last) : '';
};

export const historySessionExcerpt = (session: ConversationSession, maxLength = 160): string => historyExcerptText(historySessionExcerptSource(session), maxLength) || '会話';

export const searchOriginLocalSnapshot = (query: string, sessions: readonly ConversationSession[], artifacts: readonly ArtifactBlock[]): OriginLocalSearchResult[] => {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!terms.length) return [];
  const matches = (value: string) => { const normalized = value.toLocaleLowerCase(); return terms.every((term) => normalized.includes(term)); };
  const results: OriginLocalSearchResult[] = [];
  sessions.forEach((session) => {
    const source = `${session.title}\n${session.messages.map((message) => conversationMessageDisplayText(message)).join('\n')}`;
    if (matches(source)) results.push({ kind: 'session', id: session.id, title: session.title, detail: historySessionExcerpt(session), session });
  });
  artifacts.forEach((artifact) => {
    const revisions = artifact.revisions?.map((revision) => revision.content).join('\n') || '';
    const source = `${artifact.title}\n${artifact.language}\n${artifact.content}\n${revisions}`;
    if (matches(source)) results.push({ kind: 'artifact', id: artifact.id, title: artifact.title, detail: `${artifact.language} · 最新の保存内容 · ${excerptAtBoundary(artifact.content, 140)}`, artifact });
  });
  return results.slice(0, 30);
};

const isStoredArtifactBlock = (value: unknown): value is ArtifactBlock => Boolean(value)
  && typeof value === 'object'
  && typeof (value as ArtifactBlock).id === 'string'
  && typeof (value as ArtifactBlock).title === 'string'
  && typeof (value as ArtifactBlock).language === 'string'
  && typeof (value as ArtifactBlock).content === 'string'
  && ['code', 'markdown', 'mermaid', 'html'].includes((value as ArtifactBlock).type)
  && typeof (value as ArtifactBlock).isComplete === 'boolean';

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;

// Attachment chip size label (external audit, 2026-12-11: the
// chip showed only the file name, so type and size were not
// visible before sending).
const formatAttachmentBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const artifactExtension = (artifact: ArtifactBlock) => {
  if (artifact.language === 'markdown' || artifact.language === 'md') return 'md';
  if (artifact.language === 'svg') return 'svg';
  if (artifact.language === 'html') return 'html';
  return /^[a-z0-9]{1,12}$/i.test(artifact.language) ? artifact.language.toLowerCase() : 'txt';
};
const safeArtifactFileStem = (title: string, fallback: string) => title.replace(/[^a-z0-9._-]/gi, '_').replace(/^_+|_+$/g, '').slice(0, 80) || fallback;
export type ArtifactExportFormat = 'html' | 'svg' | 'png' | 'markdown' | 'json';
export type ArtifactExportPayload = { format: ArtifactExportFormat; fileName: string; type: string; content: string };
export type ArtifactIntegrityEntry = { id: string; title: string; language: string; type: ArtifactBlock['type']; revision: number; path: string; bytes: number; sha256: string };
export type ArtifactIntegrityManifest = { format: 'ORIGIN Artifact Integrity Manifest'; version: 2; algorithm: 'SHA-256'; exportedAt: string; artifactCount: number; artifacts: readonly ArtifactIntegrityEntry[] };

const escapeArtifactXml = (value: string) => value.replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&apos;', '"': '&quot;' }[character] ?? character));
const localArtifactText = (content: string) => content.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '').replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
const artifactSvgDocument = (artifact: ArtifactBlock): string => {
  if (artifact.language === 'svg' || /^\s*<svg\b/i.test(artifact.content)) return artifact.content;
  const visible = localArtifactText(artifact.content).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2_800);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#101827"/><text x="88" y="120" fill="#d7e8f7" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="34">${escapeArtifactXml(artifact.title)}</text><foreignObject x="88" y="168" width="1424" height="650"><div xmlns="http://www.w3.org/1999/xhtml" style="color:#d7e8f7;font:22px/1.55 system-ui,sans-serif;white-space:pre-wrap">${escapeArtifactXml(visible || 'ORIGIN artifact')}</div></foreignObject></svg>`;
};

export const createArtifactExportPayload = (artifact: ArtifactBlock, format: Exclude<ArtifactExportFormat, 'png'>): ArtifactExportPayload => {
  const stem = safeArtifactFileStem(artifact.title, 'origin-artifact');
  if (format === 'html') return { format, fileName: `${stem}.html`, type: 'text/html;charset=utf-8', content: artifact.language === 'html' ? artifact.content : `<!doctype html><meta charset="utf-8"><pre>${escapeBundleHtml(artifact.content)}</pre>` };
  if (format === 'svg') return { format, fileName: `${stem}.svg`, type: 'image/svg+xml;charset=utf-8', content: artifactSvgDocument(artifact) };
  if (format === 'markdown') return { format, fileName: `${stem}.md`, type: 'text/markdown;charset=utf-8', content: artifact.language === 'markdown' || artifact.language === 'md' ? artifact.content : `# ${artifact.title}\n\n\`\`\`${artifact.language || 'text'}\n${artifact.content}\n\`\`\`\n` };
  return { format, fileName: `${stem}.json`, type: 'application/json;charset=utf-8', content: JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), artifact: { ...artifact, revisions: artifact.revisions ?? [] } }, null, 2) };
};

const sha256Hex = async (content: string): Promise<string> => {
  if (!globalThis.crypto?.subtle) throw new Error('sha256-unavailable');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', zipEncoder.encode(content));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

export const createArtifactIntegrityManifest = async (
  artifacts: readonly { artifact: ArtifactBlock; path: string; content: string }[],
  exportedAt: string = new Date().toISOString(),
): Promise<ArtifactIntegrityManifest> => ({
  format: 'ORIGIN Artifact Integrity Manifest',
  version: 2,
  algorithm: 'SHA-256',
  exportedAt,
  artifactCount: artifacts.length,
  artifacts: await Promise.all(artifacts.map(async ({ artifact, path, content }) => ({
    id: artifact.id,
    title: artifact.title,
    language: artifact.language,
    type: artifact.type,
    revision: artifact.revision ?? 1,
    path,
    bytes: zipEncoder.encode(content).byteLength,
    sha256: await sha256Hex(content),
  }))),
});

const serializeEmbeddedManifest = (manifest: ArtifactIntegrityManifest): string => JSON.stringify(manifest, null, 2).replace(/</g, '\\u003c');

export const createArtifactHtmlExportPayload = async (artifact: ArtifactBlock, exportedAt: string = new Date().toISOString()): Promise<ArtifactExportPayload> => {
  const base = createArtifactExportPayload(artifact, 'html');
  const manifest = await createArtifactIntegrityManifest([{ artifact, path: base.fileName, content: base.content }], exportedAt);
  const metadata = `<script type="application/json" id="origin-export-manifest" data-filename="manifest.json">${serializeEmbeddedManifest(manifest)}</script>`;
  const content = /<\/body\s*>/i.test(base.content)
    ? base.content.replace(/<\/body\s*>/i, `${metadata}</body>`)
    : `${base.content}\n${metadata}`;
  return { ...base, content };
};

export const createArtifactPngBlob = async (artifact: ArtifactBlock): Promise<Blob> => {
  if (typeof document === 'undefined' || typeof URL === 'undefined') throw new Error('png-export-unavailable');
  const canvas = document.createElement('canvas');
  canvas.width = 1600; canvas.height = 900;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('png-context-unavailable');
  context.fillStyle = '#101827'; context.fillRect(0, 0, canvas.width, canvas.height);
  const renderFallback = () => {
    const fallbackText = localArtifactText(artifact.content).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
    context.fillStyle = '#d7e8f7'; context.font = 'bold 34px system-ui, sans-serif'; context.fillText(artifact.title.slice(0, 80), 88, 110);
    context.font = '22px system-ui, sans-serif';
    fallbackText.match(/.{1,88}(?:\s|$)/g)?.slice(0, 20).forEach((line, index) => context.fillText(line.trim(), 88, 175 + index * 36));
  };
  if (artifact.language === 'svg' || /^\s*<svg\b/i.test(artifact.content)) {
    const url = URL.createObjectURL(new Blob([artifactSvgDocument(artifact)], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      const image = new Image();
      await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('png-render-failed')); image.src = url; });
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
    } catch { renderFallback(); }
    finally { URL.revokeObjectURL(url); }
  } else {
    renderFallback();
  }
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('png-encode-failed')), 'image/png'));
};
const escapeBundleHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character] ?? character));
const zipEncoder = new TextEncoder();
const zipJoin = (chunks: readonly Uint8Array[]) => { const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0); const joined = new Uint8Array(total); let offset = 0; chunks.forEach((chunk) => { joined.set(chunk, offset); offset += chunk.length; }); return joined; };
const zipU16 = (value: number) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff);
const zipU32 = (value: number) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
const zipCrc32 = (bytes: Uint8Array) => { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (crc ^ 0xffffffff) >>> 0; };
const createStoredZip = (entries: readonly { path: string; content: string }[]) => {
  const local: Uint8Array[] = []; const central: Uint8Array[] = []; let offset = 0;
  entries.forEach((entry) => {
    const name = zipEncoder.encode(entry.path); const data = zipEncoder.encode(entry.content); const crc = zipCrc32(data);
    const localHeader = zipJoin([zipU32(0x04034b50), zipU16(20), zipU16(0), zipU16(0), zipU16(0), zipU16(0), zipU32(crc), zipU32(data.length), zipU32(data.length), zipU16(name.length), zipU16(0), name, data]);
    const centralHeader = zipJoin([zipU32(0x02014b50), zipU16(20), zipU16(20), zipU16(0), zipU16(0), zipU16(0), zipU16(0), zipU32(crc), zipU32(data.length), zipU32(data.length), zipU16(name.length), zipU16(0), zipU16(0), zipU16(0), zipU16(0), zipU32(0), zipU32(offset), name]);
    local.push(localHeader); central.push(centralHeader); offset += localHeader.length;
  });
  const directory = zipJoin(central);
  return zipJoin([...local, directory, zipU32(0x06054b50), zipU16(0), zipU16(0), zipU16(entries.length), zipU16(entries.length), zipU32(directory.length), zipU32(offset), zipU16(0)]);
};

export const createOfflineArtifactBundle = async (artifacts: readonly ArtifactBlock[]) => {
  const included = artifacts.filter((artifact) => artifact.content.length > 0).slice(0, 100);
  const exportedAt = new Date().toISOString();
  const bundleEntries: { path: string; content: string }[] = [];
  const sources = included.map((artifact, index) => {
    const filename = `${String(index + 1).padStart(2, '0')}-${safeArtifactFileStem(artifact.title, `artifact-${index + 1}`)}.${artifactExtension(artifact)}`;
    const path = `artifacts/${filename}`;
    bundleEntries.push({ path, content: artifact.content });
    return { artifact, path, content: artifact.content };
  });
  const manifest = await createArtifactIntegrityManifest(sources, exportedAt);
  const files = manifest.artifacts;
  bundleEntries.push({ path: 'manifest.json', content: JSON.stringify(manifest, null, 2) });
  bundleEntries.push({ path: 'README.txt', content: `ORIGIN Offline Artifact Package\nExported: ${exportedAt}\nArtifacts: ${files.length}\nIntegrity: SHA-256 hashes are recorded in manifest.json.\n\nOpen index.html after extracting this ZIP. Artifact source files are stored in the artifacts directory.\n` });
  bundleEntries.push({ path: 'index.html', content: `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ORIGIN Artifact Package</title><style>body{margin:0;background:#0d1117;color:#e6edf3;font:16px/1.55 system-ui,sans-serif}.shell{max-width:900px;margin:0 auto;padding:48px 24px}h1{margin:0 0 8px}p{color:#9da7b3}.card{display:flex;justify-content:space-between;gap:16px;align-items:center;padding:16px;margin:12px 0;border:1px solid #30363d;border-radius:14px;background:#161b22}a{color:#58d5ff;font-weight:700}@media(max-width:560px){.card{align-items:flex-start;flex-direction:column}}</style></head><body><main class="shell"><h1>ORIGIN Artifact Package</h1><p>Offline package · ${files.length} artifact(s) · ${escapeBundleHtml(exportedAt)} · SHA-256 manifest included</p><section>${files.map((file) => `<article class="card"><div><strong>${escapeBundleHtml(file.title)}</strong><br><small>${escapeBundleHtml(file.language)} · latest · SHA-256 ${file.sha256.slice(0, 12)}…</small></div><a href="${encodeURI(file.path)}">Open source</a></article>`).join('')}</section></main></body></html>` });
  return new Blob([createStoredZip(bundleEntries)], { type: 'application/zip' });
};

const isGenericArtifactTitle = (title: string): boolean =>
  /^(?:artifact|art|output|result|作成物|成果物|untitled|new\s+file|file)[\s._-]*\d*$/i.test(title.trim());

const inferArtifactTitleFromContent = (language: string, content: string, fallback: string): string => {
  const normalized = content.trim();
  if (!normalized) return fallback;
  if (language === 'html') {
    const title = normalized.match(/<title[^>]*>([^<]{1,100})<\/title>/i)?.[1]?.trim()
      || normalized.match(/<h1[^>]*>([^<]{1,100})<\/h1>/i)?.[1]?.trim();
    if (title) return title;
  }
  if (language === 'markdown' || language === 'md') {
    const heading = normalized.match(/^#\s+(.{1,100})$/m)?.[1]?.trim();
    if (heading) return heading;
  }
  return fallback;
};

export class StreamArtifactParser {
  public static parse(fullText: string): ParsedStreamFrame {
    if (!fullText) return { conversationalText: '', artifacts: [], activeArtifact: null };
    const normalized = fullText.replace(/\r\n/g, '\n');
    const artifacts: ArtifactBlock[] = [];
    let conversationalText = '';
    let cursor = 0;
    let artifactIndex = 0;
    while (cursor < normalized.length) {
      const fenceMatch = /(?:^|\n)```([a-zA-Z0-9_-]+)?(?::([^\n]+))?[ \t]*(?:\n|$)/g;
      fenceMatch.lastIndex = cursor;
      const match = fenceMatch.exec(normalized);
      if (!match) { conversationalText += normalized.slice(cursor); break; }
      const matchIndex = match.index + (match[0].startsWith('\n') ? 1 : 0);
      conversationalText += normalized.slice(cursor, matchIndex);
      const rawLang = (match[1] || 'text').trim().toLowerCase();
      const rawTitle = (match[2] || '').trim();
      const fallbackTitle = rawLang === 'html' ? `Webページ ${artifactIndex + 1}` : rawLang === 'markdown' || rawLang === 'md' ? `文書 ${artifactIndex + 1}` : rawLang === 'mermaid' ? `図解 ${artifactIndex + 1}` : `成果物 ${artifactIndex + 1}`;
      const sanitizedTitle = rawTitle.slice(0, 100).replace(/[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]/g, '').trim();
      const contentStart = matchIndex + match[0].length - (match[0].startsWith('\n') ? 1 : 0);
      const closeFenceRegex = /(?:^|\n)```[ \t]*(?:\n|$)/g;
      closeFenceRegex.lastIndex = contentStart;
      const closeMatch = closeFenceRegex.exec(normalized);
      const type = rawLang === 'html' || rawLang === 'svg' ? 'html' : rawLang === 'mermaid' ? 'mermaid' : rawLang === 'markdown' || rawLang === 'md' ? 'markdown' : 'code';
      // Ordinary code examples belong beside their explanation and in the next
      // conversation turn. Only explicit named code artifacts open the workspace.
      if (type === 'code' && !rawTitle) {
        const end = closeMatch ? closeMatch.index + closeMatch[0].length : normalized.length;
        conversationalText += normalized.slice(matchIndex, end);
        cursor = end;
        continue;
      }
      const id = `art-${artifactIndex++}`;
      const partialContent = normalized.slice(contentStart, closeMatch ? closeMatch.index + (closeMatch[0].startsWith('\n') ? 1 : 0) : normalized.length);
      const title = sanitizedTitle && !isGenericArtifactTitle(sanitizedTitle)
        ? sanitizedTitle
        : inferArtifactTitleFromContent(rawLang, partialContent, fallbackTitle);
      if (!closeMatch) { artifacts.push({ id, type, title, language: rawLang, content: partialContent, isComplete: false }); break; }
      const contentEnd = closeMatch.index + (closeMatch[0].startsWith('\n') ? 1 : 0);
      artifacts.push({ id, type, title, language: rawLang, content: normalized.slice(contentStart, contentEnd), isComplete: true });
      cursor = closeMatch.index + closeMatch[0].length;
    }
    return { conversationalText: conversationalText.trim(), artifacts, activeArtifact: artifacts.at(-1) ?? null };
  }
}

export type OriginStreamRenderBatcher = {
  enqueue: (chunk: string) => void;
  flush: () => void;
  cancel: () => void;
};

export function createOriginStreamRenderBatcher(
  render: (chunk: string) => void,
  scheduler: {
    requestFrame?: (callback: FrameRequestCallback) => number;
    cancelFrame?: (handle: number) => void;
  } = {},
): OriginStreamRenderBatcher {
  const requestFrame = scheduler.requestFrame ?? window.requestAnimationFrame.bind(window);
  const cancelFrame = scheduler.cancelFrame ?? window.cancelAnimationFrame.bind(window);
  let queuedText = '';
  let frameHandle: number | null = null;
  let active = true;

  const flush = () => {
    if (frameHandle !== null) {
      cancelFrame(frameHandle);
      frameHandle = null;
    }
    if (!active || !queuedText) return;
    const next = queuedText;
    queuedText = '';
    render(next);
  };

  return {
    enqueue(chunk) {
      if (!active || !chunk) return;
      queuedText += chunk;
      if (frameHandle !== null) return;
      frameHandle = requestFrame(() => {
        frameHandle = null;
        flush();
      });
    },
    flush,
    cancel() {
      active = false;
      queuedText = '';
      if (frameHandle !== null) {
        cancelFrame(frameHandle);
        frameHandle = null;
      }
    },
  };
}

/**
 * 確定文の「再生表示」層（2026-11-23 段階1、2026-11-25 段階2で全経路化）。
 *
 * サーバー側の順序は一切変えない：回答文はゲート・検証が全て終わって
 * から確定文として届く。ゲートが武装した直接経路と JSON 一括応答では
 * その確定文が一括で届くため、画面では全文が一瞬で描かれてしまう。
 * ここではクライアント側で「描画だけ」を書記素クラスタ単位で少しずつ
 * 広げる。状態（message.content）には最初から全文が入っており、絞る
 * のは描画だけなので、コピー・読み上げ・アクセシビリティは全文で
 * 正しく動く。
 *
 * 段階2（オーナー指示 2026-11-25：回答を ChatGPT／Claude のように
 * 少しずつ流れ出る表示にする）：対象を全経路に広げ、開始条件を
 * 到着の刻みに依存しない形にした。調査経路（phased）と素のテキスト
 * 経路は、サーバーが確定文を48字／15ms（≒3,200字/秒）で刻んで送る
 * ため知覚できる逐次表示にならず、段階1では対象外だった。表示の
 * 速さはこの層が一元的に決め、サーバーの刻みは輸送として受ける。
 * また段階1の開始条件（1回の更新で160書記素以上）は、一括放出が
 * 複数フレームに分かれて届くと永遠に始まらない弱さがあったため、
 * 「長い回答に未表示の確定文が1書記素でもあれば始める」に改めた。
 * 逐次に届く経路でも、表示が到着に追いつくまではこの層が速さを
 * 決める（追いつけば即座に完了し、全文表示に戻る）。
 */
export const ORIGIN_ANSWER_REPLAY_RATE_PER_SECOND = 1200;
export const ORIGIN_ANSWER_REPLAY_MIN_SECONDS = 0.6;
export const ORIGIN_ANSWER_REPLAY_MAX_SECONDS = 5;
/** これ以下の短い回答は再生せず即時に全文表示する。 */
export const ORIGIN_ANSWER_REPLAY_SKIP_MAX_GRAPHEMES = 48;

let graphemeSegmenter: Intl.Segmenter | null | undefined;
const getGraphemeSegmenter = (): Intl.Segmenter | null => {
  if (graphemeSegmenter === undefined) {
    graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      : null;
  }
  return graphemeSegmenter;
};

export const splitOriginGraphemes = (text: string): string[] => {
  if (!text) return [];
  const segmenter = getGraphemeSegmenter();
  if (segmenter) return Array.from(segmenter.segment(text), (part) => part.segment);
  // Intl.Segmenter が無い環境ではコードポイント単位に落とす（サロゲート
  // ペアは割れない。結合文字の途中で切れる劣化は許容する）。
  return Array.from(text);
};

export const countOriginGraphemes = (text: string): number => splitOriginGraphemes(text).length;

export const originGraphemePrefix = (text: string, graphemes: number): string => {
  if (graphemes <= 0) return '';
  const parts = splitOriginGraphemes(text);
  if (graphemes >= parts.length) return text;
  return parts.slice(0, graphemes).join('');
};

/** 総再生時間を約0.6〜5秒に収めるための所要秒数（目安1,200文字/秒）。 */
export const originAnswerReplayDurationSeconds = (graphemes: number): number => {
  if (graphemes <= 0) return 0;
  return Math.min(
    ORIGIN_ANSWER_REPLAY_MAX_SECONDS,
    Math.max(ORIGIN_ANSWER_REPLAY_MIN_SECONDS, graphemes / ORIGIN_ANSWER_REPLAY_RATE_PER_SECOND),
  );
};

export const shouldStartOriginAnswerReplay = (input: {
  totalGraphemes: number;
  addedGraphemes: number;
  reducedMotion: boolean;
}): boolean => !input.reducedMotion
  && input.totalGraphemes > ORIGIN_ANSWER_REPLAY_SKIP_MAX_GRAPHEMES
  && input.addedGraphemes > 0;

const originPrefersReducedMotion = (): boolean => typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export type OriginAnswerReplay = {
  start: (totalGraphemes: number, revealedGraphemes: number) => void;
  extend: (totalGraphemes: number) => void;
  finish: () => void;
  cancel: () => void;
  isPlaying: () => boolean;
};

export function createOriginAnswerReplay(
  onReveal: (revealedGraphemes: number) => void,
  onDone: () => void,
  scheduler: {
    requestFrame?: (callback: FrameRequestCallback) => number;
    cancelFrame?: (handle: number) => void;
  } = {},
): OriginAnswerReplay {
  const requestFrame = scheduler.requestFrame ?? window.requestAnimationFrame.bind(window);
  const cancelFrame = scheduler.cancelFrame ?? window.cancelAnimationFrame.bind(window);
  let active = false;
  let frameHandle: number | null = null;
  let total = 0;
  let revealed = 0;
  let lastShown = -1;
  let ratePerSecond = 0;
  let lastTimestamp: number | null = null;

  const stopFrame = () => {
    if (frameHandle !== null) {
      cancelFrame(frameHandle);
      frameHandle = null;
    }
  };
  const show = (count: number) => {
    if (count !== lastShown) {
      lastShown = count;
      onReveal(count);
    }
  };
  const complete = () => {
    if (!active) return;
    active = false;
    stopFrame();
    show(total);
    onDone();
  };
  const retarget = () => {
    const remaining = total - revealed;
    ratePerSecond = remaining > 0 ? remaining / originAnswerReplayDurationSeconds(remaining) : 0;
  };
  const tick = (timestamp: number) => {
    frameHandle = null;
    if (!active) return;
    if (lastTimestamp === null) {
      lastTimestamp = timestamp;
      frameHandle = requestFrame(tick);
      return;
    }
    const elapsedSeconds = Math.max(0, (timestamp - lastTimestamp) / 1000);
    lastTimestamp = timestamp;
    revealed = Math.min(total, revealed + ratePerSecond * elapsedSeconds);
    if (revealed >= total) {
      complete();
      return;
    }
    show(Math.floor(revealed));
    frameHandle = requestFrame(tick);
  };

  return {
    start(nextTotal, alreadyRevealed) {
      stopFrame();
      total = nextTotal;
      revealed = Math.min(Math.max(alreadyRevealed, 0), nextTotal);
      lastShown = Math.floor(revealed);
      lastTimestamp = null;
      active = true;
      retarget();
      if (revealed >= total) {
        complete();
        return;
      }
      frameHandle = requestFrame(tick);
    },
    extend(nextTotal) {
      if (!active) return;
      total = nextTotal;
      if (revealed >= total) {
        complete();
        return;
      }
      retarget();
    },
    finish() {
      complete();
    },
    cancel() {
      active = false;
      stopFrame();
    },
    isPlaying() {
      return active;
    },
  };
}

const copyText = async (value: string) => {
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); return; } } catch { /* use fallback */ }
  const helper = document.createElement('textarea');
  helper.value = value; helper.style.position = 'fixed'; helper.style.opacity = '0';
  document.body.appendChild(helper); helper.select();
  const copied = document.execCommand('copy'); helper.remove();
  if (!copied) throw new Error('copy unavailable');
};

const isTextLike = (file: File) => file.type.startsWith('text/') || /\.(md|txt|json|csv|ts|tsx|js|jsx|css|html|svg|xml|yml|yaml)$/i.test(file.name);
const ORIGIN_FIXED_FREE_MODEL = 'google/gemma-4-31b-it:free';
/**
 * Free models the server-side failover routes may serve (routes 2 and 3 in
 * the server free-model catalogs). The server releases fallback text only
 * after the same checks as the primary route — exact served-model identity
 * asserted against the provider response and zero reported cost — and the
 * streaming executor switches routes strictly before the first byte, so a
 * completion whose routing evidence names one of these models with
 * fallbackUsed=true carries the same assurance as a primary completion.
 * Admission trusts the server's verified routing evidence, never a
 * provider claim; anything outside these exact shapes stays rejected.
 */
const ORIGIN_VERIFIED_FALLBACK_FREE_MODELS: readonly string[] = [
  ORIGIN_CLOUDFLARE_FREE_MODEL,
  ...ORIGIN_GROQ_FREE_MODEL_IDS,
];
const isVerifiedPrimaryServing = (servedModel: unknown, fallbackUsed: unknown, admitBarePrimaryId: boolean): boolean =>
  fallbackUsed === false
  && (servedModel === ORIGIN_FIXED_FREE_MODEL
    || (admitBarePrimaryId && servedModel === ORIGIN_FIXED_FREE_MODEL.replace(/:free$/, '')));
const isVerifiedFallbackServing = (servedModel: unknown, fallbackUsed: unknown): boolean =>
  fallbackUsed === true
  && typeof servedModel === 'string'
  && ORIGIN_VERIFIED_FALLBACK_FREE_MODELS.includes(servedModel);
const SAFE_WAITING_PROVIDER_CODES = new Set(['PROVIDER_POLICY_VIOLATION', 'PROVIDER_COST_UNVERIFIED', 'PROVIDER_ROUTING_UNVERIFIED', 'FREE_MODEL_EVIDENCE_STALE', 'FREE_MODEL_CATALOG_INVALID']);
const TRANSIENT_PROVIDER_CODES = new Set(['PROVIDER_RATE_LIMITED', 'PROVIDER_TIMEOUT', 'PROVIDER_UNAVAILABLE', 'PROVIDER_INTERNAL_ERROR']);
const SAFE_WAITING_MESSAGE = '無料で使えることを確認できなかったため、回答を表示できませんでした。しばらくしてから、もう一度お試しください。';
const MODEL_BUSY_MESSAGE = "今、無料AIが混み合っています。入力した内容は残っています。少し待ってから、もう一度お試しください。";
const formatDiagnostic = (code, status) => " (code: " + (code || "UNKNOWN") + ", status: " + (status ?? "---") + ")";
const MODEL_BUSY_MESSAGE_EN = 'The free AI service is temporarily busy. Your input is preserved; please try again in a moment.';
const RATE_LIMIT_MESSAGE = '無料AIの利用上限に達しました。少し時間をおいてから、再試行してください。入力した内容は残っています。';
const RATE_LIMIT_MESSAGE_EN = 'The free AI usage limit has been reached. Your input is preserved; please wait a moment and try again.';
/**
 * Failure notices split by cause (PKG-2, audit UX N1). The send handler's
 * catch block used to show the busy notice for EVERY exception, so a dropped
 * connection, an incomplete stream, or an unparseable response was
 * misreported as congestion and users waited for a recovery that waiting
 * cannot produce. Each cause now has its own accurate wording; the busy
 * notice is reserved for failures where the server actually reported a
 * transient provider state (the handled !response.ok branch), never for
 * exceptions thrown while talking to or reading from the server.
 */
const NETWORK_FAILURE_MESSAGE = '通信が切れてしまい、回答を受け取れませんでした。入力した内容は残っています。接続を確認して、もう一度お試しください。';
const NETWORK_FAILURE_MESSAGE_EN = 'The connection was interrupted, so the answer could not be received. Your input is preserved; please check your connection and try again.';
const INCOMPLETE_STREAM_MESSAGE = '回答の受信が途中で終わってしまったため、表示できませんでした。入力した内容は残っています。もう一度お試しください。';
const INCOMPLETE_STREAM_MESSAGE_EN = 'The answer stopped arriving partway through, so it cannot be shown. Your input is preserved; please try again.';
const INVALID_RESPONSE_MESSAGE = '受け取った回答を確認できなかったため、表示できませんでした。入力した内容は残っています。もう一度お試しください。';
const INVALID_RESPONSE_MESSAGE_EN = 'The response that arrived could not be verified, so it was not shown. Your input is preserved; please try again.';
const UNEXPECTED_FAILURE_MESSAGE = '問題が起きて、回答を表示できませんでした。入力した内容は残っています。もう一度お試しください。';
const UNEXPECTED_FAILURE_MESSAGE_EN = 'An unexpected problem occurred, so the answer cannot be shown. Your input is preserved; please try again.';

/** Classifies a send-handler exception into its display cause (PKG-2). */
export type ChatSendFailureKind = 'network' | 'incomplete-stream' | 'invalid-response' | 'unexpected';
export const chatSendFailureKind = (error: unknown): ChatSendFailureKind => {
  if (error instanceof TypeError) return 'network';
  if (error instanceof Error) {
    if (error.message === 'incomplete-stream') return 'incomplete-stream';
    if (error.message === 'invalid-response'
      || error.message === 'invalid-stream-event'
      || error.message === 'event-after-done'
      || error.message === 'unverified-upstream-stream'
      || error instanceof SyntaxError) return 'invalid-response';
  }
  return 'unexpected';
};
export const chatSendFailureMessage = (kind: ChatSendFailureKind, language: 'ja' | 'en'): string => {
  switch (kind) {
    case 'network': return language === 'en' ? NETWORK_FAILURE_MESSAGE_EN : NETWORK_FAILURE_MESSAGE;
    case 'incomplete-stream': return language === 'en' ? INCOMPLETE_STREAM_MESSAGE_EN : INCOMPLETE_STREAM_MESSAGE;
    case 'invalid-response': return language === 'en' ? INVALID_RESPONSE_MESSAGE_EN : INVALID_RESPONSE_MESSAGE;
    default: return language === 'en' ? UNEXPECTED_FAILURE_MESSAGE_EN : UNEXPECTED_FAILURE_MESSAGE;
  }
};
/**
 * Appended to a partial answer that ended at the length limit (PKG-2). The
 * wording states the incompleteness plainly and offers the way forward,
 * without internal vocabulary (no token counts, no route names).
 */
export const TRUNCATED_ANSWER_NOTICE = '（この回答は長さの上限で途中で終わっています。「続き」と送ると、続きを書きます。）';
export const TRUNCATED_ANSWER_NOTICE_EN = '(This answer reached the length limit and ends partway through. Send "continue" to ask for the rest.)';

type OriginChatFailurePayload = {
  code?: unknown;
  retryable?: unknown;
  retryAttempted?: unknown;
  retryAfterSeconds?: unknown;
};

export const buildRasterVariationPrompt = (sourcePrompt: string): string => {
  const normalized = sourcePrompt.normalize('NFKC').trim();
  const base = normalized.split(/\n\nCreate a clearly distinct alternative variation\./i)[0]?.trim().slice(0, 1_500) ?? '';
  if (!base) return '';
  return `${base}\n\nCreate a clearly distinct alternative variation. Preserve the original purpose, subject, exact requested text, aspect ratio, and overall art direction, while exploring a different composition, framing, or visual treatment. Do not introduce unrelated subjects, logos, or copy.`;
};

export const buildRasterGuidedEditPrompt = (sourcePrompt: string): string => {
  const normalized = sourcePrompt.normalize('NFKC').trim().slice(0, 1_500);
  if (!normalized) return '';
  return [
    normalized,
    '',
    'Edit the verified source image according to the user\'s next instruction.',
    'Preserve the original subject identity, geometry, composition, style, text, and all details that the user does not explicitly ask to change.',
    'Do not introduce unrelated subjects, logos, text, or visual changes.',
  ].join('\n');
};

/**
 * 画像フェーズ→ピル文の対応。文は段階ごとの決定的な要約表現
 * だけにし、依頼文（利用者の入力）は一切埋め込まない。
 *
 * 2026-11-20 の詳細化では設計・描画に依頼の主題（入力文の
 * 最初の1行の切り出し）を『…』付きで足していたが、同日
 * 18:17 の実機判定で「コメントが入力した文字をそのまま表示
 * している。要約して何をしているか分かる表現に」とされた
 * ため、主題の埋め込みは撤去した。品質確認はクライアント側
 * で実際に行う検査（技術品質検査：明るさの潰れ・中身の
 * 有無）の観点をそのまま文にする（これは入力の写しでは
 * なく作業内容の要約であるため残す）。
 */
export function buildImagePhaseText(
  phase: 'designing' | 'drawing' | 'checking',
  language: OriginLanguage,
): string {
  if (phase === 'checking') {
    return language === 'ja'
      ? '明るさが潰れていないか、中身が描かれているかを確認しています'
      : 'Checking the brightness and that the content is really there';
  }
  return phase === 'designing'
    ? (language === 'ja' ? '絵の設計をしています' : 'Designing the image')
    : (language === 'ja' ? '絵を描いています' : 'Drawing the image');
}

export const isExplicitLocalProceduralImageRequest = (input: string): boolean => {
  const normalized = input.normalize('NFKC').trim();
  if (!normalized) return false;
  return /(?:手続き型(?:の|で)(?:PNG|画像|アート)|ローカル(?:で|の).{0,12}(?:図形画像|手続き型画像)|\bprocedural\s+(?:png|image|artwork)\b)/iu.test(normalized);
};

export const isDirectImageGenerationRequest = (input: string): boolean => {
  const normalized = input.trim();
  if (!normalized) return false;
  const visualNoun = '(?:画像|イラスト|マンガ|漫画|水彩画|写真|絵|ポスター|バナー|サムネ(?:イル)?|ロゴ|アイコン|壁紙|アート|キービジュアル)';
  if (new RegExp(`${visualNoun}.{0,36}(?:作って|作成して|生成して|描いて|描画して|お願い|ほしい|欲しい)`, 'u').test(normalized)) return true;
  if (new RegExp(`(?:作って|作成して|生成して|描いて|描画して).{0,36}${visualNoun}`, 'u').test(normalized)) return true;
  if (/\b(?:generate|create|make|draw|render|design)\b.{0,50}\b(?:image|picture|illustration|poster|banner|thumbnail|logo|icon|wallpaper|artwork|key visual)\b/i.test(normalized)) return true;
  if (!/(?:仕組み|方法|やり方|説明|教えて|what is|how (?:does|to))/i.test(normalized)
    && /(?:を|の).{0,60}(?:描いて|描画して)$/u.test(normalized)) return true;
  return false;
};

export const isDirectCodingWorkspaceRequest = (input: string): boolean => {
  const normalized = input.normalize('NFKC').trim();
  if (!normalized) return false;
  const action = /(?:修正して|直して|変更して|追加して|削除して|更新して|置き換えて|実装して|リファクタ(?:して)?|fix\b|implement\b|modify\b|change\b|refactor\b|update\b|replace\b)/i;
  const codingTarget = /(?:コード|実装|バグ|不具合|エラー|API|関数|コンポーネント|画面|フォーム|UI|テスト|型|typecheck|lint|build|ビルド|ファイル|リポジトリ|repository|repo\b|code\b|bug\b|error\b|function\b|component\b|form\b|test\b)/i;
  const explanationOnly = /^(?:.*?)(?:説明して|解説して|教えて|レビューだけ|意味は|とは|what is|how does|explain|review only)\s*[。.!！]?$/i;
  return action.test(normalized) && codingTarget.test(normalized) && !explanationOnly.test(normalized);
};

export const isDirectCreativeWorkspaceRequest = (input: string): boolean => {
  const normalized = input.normalize('NFKC').trim();
  if (!normalized) return false;
  const explicitWorkspace = /(?:(?:Creative|Create)\s*(?:workspace|ワークスペース|画面|モード)|Creativeで|クリエイティブ\s*(?:ワークスペース|画面|モード|で)|作る\s*(?:ワークスペース|画面|モード))/i;
  const creativeTarget = /(?:SNS|ソーシャル|カード|ポスター|情報カード|インフォグラフィック|SVG|ベクター|social\s*card|poster|info\s*card|infographic|vector|visual)/i;
  const action = /(?:作って|作成して|デザインして|準備して|開いて|移動して|使って|make\b|create\b|design\b|prepare\b|open\b|use\b)/i;
  const explanationOnly = /(?:説明して|解説して|教えて|仕組み|方法|what is|how does|explain)/i;
  return explicitWorkspace.test(normalized)
    && creativeTarget.test(normalized)
    && action.test(normalized)
    && !explanationOnly.test(normalized);
};

const isImageClarificationCancellation = (input: string): boolean =>
  /^(?:やめ(?:る|ます)?|キャンセル|画像(?:生成)?はやめ|別の話|cancel|stop|never mind)\b/i.test(input.trim());

export const rasterSizeForRequest = (input: string): { width: number; height: number } => {
  const exact = input.normalize('NFKC').match(/(?:^|\D)(\d{3,4})\s*[x×X]\s*(\d{3,4})(?:\D|$)/);
  if (exact) {
    const width = Number(exact[1]);
    const height = Number(exact[2]);
    if (Number.isInteger(width) && Number.isInteger(height)
      && width >= 256 && width <= 1536
      && height >= 256 && height <= 1536) {
      return { width, height };
    }
  }
  if (/(?:Instagram|インスタ).{0,24}(?:Story|ストーリー|Reel|リール)|(?:Story|ストーリー|Reel|リール).{0,24}(?:Instagram|インスタ)|9\s*[:：/]\s*16|縦長|portrait|vertical/i.test(input)) return { width: 864, height: 1536 };
  if (/(?:YouTube|ユーチューブ).{0,20}(?:サムネ|thumbnail)|(?:LP|landing page|ランディングページ).{0,24}(?:hero|ヒーロー|kv|キービジュアル)|16\s*[:：/]\s*9|横長|landscape|wide|X投稿|LinkedIn/i.test(input)) return { width: 1536, height: 864 };
  if (/(?:A4|印刷|print).{0,20}(?:ポスター|poster|チラシ|flyer)/i.test(input)) return { width: 1086, height: 1536 };
  if (/(?:人物|portrait|ポートレート).{0,24}(?:ポスター|poster)|2\s*[:：/]\s*3/i.test(input)) return { width: 1024, height: 1536 };
  if (/(?:Instagram|インスタ).{0,24}(?:投稿|feed)|4\s*[:：/]\s*5|(?:商品|product|EC|物撮り).{0,24}(?:広告|ad|advert|campaign|訴求)/i.test(input)) return { width: 1024, height: 1280 };
  if (/(?:1\s*[:：/]\s*1|正方形|square|ロゴ|logo|アイコン|icon)/i.test(input)) return { width: 1024, height: 1024 };
  return { width: 1024, height: 1024 };
};

const rasterFilenameFromDisposition = (value: string | null, mimeType: string): string => {
  const fallback = mimeType === 'image/png' ? 'origin-image.png' : mimeType === 'image/webp' ? 'origin-image.webp' : 'origin-image.jpg';
  if (!value) return fallback;
  const match = value.match(/filename="([^"]+)"/i);
  return match?.[1] || fallback;
};

type OriginRasterFetchOptions = {
  referenceImageDataUrl?: string;
  width?: number;
  height?: number;
};

async function fetchOriginRasterImage(
  prompt: string,
  signal: AbortSignal,
  options: OriginRasterFetchOptions = {},
): Promise<Response> {
  const explicitSize = Number.isInteger(options.width) && Number.isInteger(options.height)
    && Number(options.width) >= 256 && Number(options.width) <= 1536
    && Number(options.height) >= 256 && Number(options.height) <= 1536
    ? { width: Number(options.width), height: Number(options.height) }
    : null;
  const size = explicitSize ?? rasterSizeForRequest(prompt);
  const isEdit = Boolean(options.referenceImageDataUrl);
  return fetch(isEdit ? '/api/creative/v1.5/raster/edit' : '/api/generate-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'image/png,image/jpeg,image/webp' },
    signal,
    credentials: 'same-origin',
    body: JSON.stringify({
      prompt,
      ...size,
      ...(options.referenceImageDataUrl ? { referenceImages: [options.referenceImageDataUrl] } : {}),
    }),
  });
}

/**
 * User-facing reasons for raster generation failures. The server pipeline
 * proves $0.00 cost per request before inference and fails closed with a
 * machine code when it cannot; its error body echoes the raw code as the
 * message in that case, so known codes are translated here into a reason
 * the user can understand. Codes outside this map keep the server's own
 * human message when one was provided.
 */
const RASTER_GENERATION_FAILURE_MESSAGES: Record<string, { ja: string; en: string }> = {
  RASTER_GENERATION_FAILED: RASTER_GENERATION_FAILED_MESSAGE,
  RASTER_GENERATION_DISABLED_ZERO_COST_POLICY: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  RASTER_STRUCTURAL_CRITIC_REJECTED: {
    ja: 'できた画像が品質チェックを通らなかったため、表示しませんでした。被写体や構図を少し変えて、もう一度お試しください。',
    en: 'The image did not pass the quality check, so it was not shown. Try again with a slightly different subject or composition.',
  },
  RASTER_SEMANTIC_CRITIC_REJECTED: {
    ja: 'できた画像が品質チェックを通らなかったため、表示しませんでした。被写体や構図を少し変えて、もう一度お試しください。',
    en: 'The image did not pass the quality check, so it was not shown. Try again with a slightly different subject or composition.',
  },
  SENSITIVE_INPUT_BLOCKED: {
    ja: '機密情報や個人情報が含まれる可能性があるため、外部へ送りませんでした。内容を見直して、もう一度お試しください。',
    en: 'The request may contain confidential or personal information, so it was not sent outside. Please review the content and try again.',
  },
  CLOUDFLARE_WORKERS_AI_NOT_CONFIGURED: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_MODEL_NOT_PRICED_FOR_FREE_PROOF: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_WORKERS_AI_MODEL_UNVERIFIED: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_WORKERS_PAID_PLAN_DETECTED: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_MODEL_REQUIRES_PAID_PLAN: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_WORKERS_PLAN_UNVERIFIED: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_BILLING_READ_REQUIRED: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_WORKERS_AI_PERMISSION_REQUIRED: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  RASTER_PRICING_EVIDENCE_STALE: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  RASTER_PRICING_EVIDENCE_INVALID: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_FREE_ALLOCATION_INSUFFICIENT: {
    ja: '今日の無料枠が残り少ないため、生成できませんでした。',
    en: 'Today’s free allocation is nearly used up, so nothing was generated.',
  },
  CLOUDFLARE_FREE_ALLOCATION_EXHAUSTED: {
    ja: '今日の無料枠を使い切ったため、生成できませんでした。',
    en: 'Today’s free allocation has been used up, so nothing was generated.',
  },
  CLOUDFLARE_DAILY_USAGE_UNVERIFIED: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
  CLOUDFLARE_USAGE_RECONCILIATION_FAILED: {
    ja: '無料で使えることを確認できなかったため、生成しませんでした。時間をおいて、もう一度お試しください。',
    en: 'Nothing was generated, because free use could not be confirmed. Please wait a while and try again.',
  },
};

export const rasterGenerationFailureMessage = (
  code: string | undefined,
  language: 'ja' | 'en',
): string | null => {
  if (!code) return null;
  return RASTER_GENERATION_FAILURE_MESSAGES[code]?.[language] ?? null;
};

async function fetchOriginChat(body: string, signal: AbortSignal): Promise<Response> {
  return fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    signal,
    body,
  });
}

type OriginVerifiedChatPayload = {
  content?: unknown;
  model?: unknown;
  usage?: { cost?: unknown; costUsd?: unknown };
  routing?: {
    model?: unknown;
    modelId?: unknown;
    freeOnly?: unknown;
    cost?: unknown;
    actualCostUsd?: unknown;
    estimatedCostUsd?: unknown;
    billingTier?: unknown;
    usage?: { cost?: unknown; costUsd?: unknown };
    providerRouting?: { requestedModel?: unknown; servedModel?: unknown; fallbackUsed?: unknown };
    answerTruncated?: unknown;
    researchTier?: unknown;
    researchOutcome?: unknown;
  };
};

/** Checks free-only routing and provider-reported zero telemetry for response admission; this is not a billing attestation. */
export const isFreeOnlyPolicyCompliantChatPayload = (payload: OriginVerifiedChatPayload): boolean => {
  const routing = payload.routing;
  if (!routing || routing.freeOnly !== true || routing.cost !== 0 || routing.actualCostUsd !== 0 || routing.estimatedCostUsd !== 0) return false;
  const visibleCosts = [payload.usage?.cost, payload.usage?.costUsd, routing.usage?.cost, routing.usage?.costUsd];
  if (visibleCosts.some((cost) => cost !== undefined && (typeof cost !== 'number' || !Number.isFinite(cost) || cost !== 0))) return false;
  if (routing.billingTier !== undefined && routing.billingTier !== 'free') return false;
  if (routing.modelId === undefined) return routing.model === 'ORIGIN アプリ内処理' && payload.model === undefined;
  const route = routing.providerRouting;
  // Primary serving keeps the exact historical shape; fallback serving is
  // admitted only when the evidence names one of the verified failover
  // models as both the requested and the served model for that route.
  const primaryServing = route?.requestedModel === ORIGIN_FIXED_FREE_MODEL
    && isVerifiedPrimaryServing(route.servedModel, route.fallbackUsed, false);
  const fallbackServing = route !== undefined
    && route.requestedModel === route.servedModel
    && isVerifiedFallbackServing(route.servedModel, route.fallbackUsed);
  return routing.modelId === ORIGIN_FIXED_FREE_MODEL
    && (payload.model === undefined || payload.model === ORIGIN_FIXED_FREE_MODEL)
    && (primaryServing || fallbackServing)
    && routing.usage?.costUsd === 0;
};
const readAttachment = async (file: File): Promise<Attachment> => {
  if (file.type.startsWith('image/')) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('read-error'));
      reader.onload = () => resolve({ name: file.name, content: String(reader.result), mediaType: file.type, kind: 'image', bytes: file.size });
      reader.readAsDataURL(file);
    });
  }
  if (isTextLike(file)) return { name: file.name, content: await file.text(), mediaType: file.type || 'text/plain', kind: 'text', bytes: file.size };
  throw new Error('unsupported');
};

// P7 A-3 (2026-11-24): 履歴タイトルの作り方はここを正本とし、
// currentConversationSession と main.tsx の退避（startupArchivedSession
// ／archiveSession）が共有する。タイトルは最初の利用者メッセージだけ
// から作り、Markdown は表示時と同じ整形（stripMarkdownForDisplay）
// を通してから72字で切るため、作成時点で表示と一致する。回答の
// 見出しを借りることはしない（「Version 1（仮設計）」のような内部
// ラベルがタイトルへ混入した経路）。利用者メッセージが無い場合の
// 固定タイトルは「ORIGIN セッション」。
const HISTORY_TITLE_INTERNAL_LABEL = /^(?:version\s*\d|ver\.\s*\d|仮設計|たたき台)/i;
export const historySessionTitle = (source: readonly ConversationMessage[]): string => {
  const firstUser = source.find((message) => message.role === 'user');
  if (!firstUser) return 'ORIGIN セッション';
  const lines = stripMarkdownForDisplay(conversationMessageDisplayText(firstUser))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  while (lines.length && HISTORY_TITLE_INTERNAL_LABEL.test(lines[0])) lines.shift();
  return historyExcerptText(lines.join(' '), 72);
};

// P7 B-2 (2026-11-24): 内容が同一のセッション（別のID経路で退避
// された同じ会話）を、表示側で畳むための照合キー。先頭の利用者
// 本文（72字）と最後のメッセージIDで判定し、続きが付いた会話は
// 別物として残す。メッセージが無いセッションは畳まない。
export const historySessionDedupeKey = (session: ConversationSession): string => {
  const firstUser = session.messages.find((message) => message.role === 'user');
  if (!firstUser) return `id:${session.id}`;
  const lastMessageId = session.messages[session.messages.length - 1]?.id ?? '';
  return `${historyExcerptText(stripMarkdownForDisplay(conversationMessageDisplayText(firstUser)), 72)}\n${lastMessageId}`;
};

export const dedupeHistorySessions = (sessions: readonly ConversationSession[]): ConversationSession[] => {
  const keeperByKey = new Map<string, ConversationSession>();
  for (const session of sessions) {
    const key = historySessionDedupeKey(session);
    const keeper = keeperByKey.get(key);
    if (!keeper || session.createdAt > keeper.createdAt) keeperByKey.set(key, session);
  }
  return sessions.filter((session) => keeperByKey.get(historySessionDedupeKey(session)) === session);
};

// P7 B-2: 同名タイトルが複数あるときだけ付ける作成時刻のラベル。
// 同日は HH:mm、それ以外は YYYY/MM/DD。
export const historySessionTimeLabel = (createdAt: number): string => {
  const date = new Date(createdAt);
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) {
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
};

// 履歴タイトルの表示整形（週次品質検査 2026-11-30 欠陥#6）：保存済み
// タイトルには、整形が入る前に保存された内部ラベル混入や Markdown
// 混入が残りうる。表示側でも生成側（historySessionTitle）と同じ
// 整形を通し、保存データ自体は変えない。
export const historyTitleText = (title: string): string => {
  const lines = stripMarkdownForDisplay(title)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  while (lines.length && HISTORY_TITLE_INTERNAL_LABEL.test(lines[0])) lines.shift();
  return historyExcerptText(lines.join(' '), 72) || 'ORIGIN セッション';
};

export const historyDisplayTitle = (session: ConversationSession): string => historyTitleText(session.title);

// 履歴行に常時出す日付ラベル（同欠陥#6：以前は同名タイトルが複数
// あるときだけ時刻が付き、いつ頃の会話か一覧で分からなかった）。
// 今日・昨日はグループ見出しが日を言うため時刻だけ、今週は
// 月日＋時刻、それ以前は年月日。
export const historySessionDateLabel = (createdAt: number, now = new Date()): string => {
  const date = new Date(createdAt);
  const pad = (value: number) => String(value).padStart(2, '0');
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (createdAt >= todayStart - 86_400_000) return time;
  const weekStart = todayStart - ((now.getDay() + 6) % 7) * 86_400_000;
  if (createdAt >= weekStart) return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())}`;
};

// 日付グループ（今日／昨日／今週／それ以前）。週は月曜始まり。
// 昨日グループが週の判定より優先する（月曜の「昨日」は先週でも
// 昨日として出す）。並び順と通し番号（index）は一覧全体で維持する。
export const historyGroupKey = (createdAt: number, now = new Date()): string => {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86_400_000;
  const weekStart = todayStart - ((now.getDay() + 6) % 7) * 86_400_000;
  return createdAt >= todayStart ? 'today'
    : createdAt >= yesterdayStart ? 'yesterday'
    : createdAt >= weekStart ? 'week' : 'earlier';
};

export const groupHistorySessions = (
  sessions: readonly ConversationSession[],
  now = new Date(),
  ja = true,
): { key: string; label: string; entries: { session: ConversationSession; index: number }[] }[] => {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86_400_000;
  const weekStart = todayStart - ((now.getDay() + 6) % 7) * 86_400_000;
  const groups: { key: string; label: string; entries: { session: ConversationSession; index: number }[] }[] = [
    { key: 'today', label: ja ? '今日' : 'Today', entries: [] },
    { key: 'yesterday', label: ja ? '昨日' : 'Yesterday', entries: [] },
    { key: 'week', label: ja ? '今週' : 'This week', entries: [] },
    { key: 'earlier', label: ja ? 'それ以前' : 'Earlier', entries: [] },
  ];
  sessions.forEach((session, index) => {
    const group = session.createdAt >= todayStart
      ? groups[0]
      : session.createdAt >= yesterdayStart
        ? groups[1]
        : session.createdAt >= weekStart
          ? groups[2]
          : groups[3];
    group.entries.push({ session, index });
  });
  return groups.filter((group) => group.entries.length > 0);
};

/**
 * 進行中の会話を、履歴ドロワーの表示・検索専用にセッションの形へ変換する。
 * 永続化はしない（保存されるのは従来どおり「新規対話を開始」を押したときと
 * 起動時の退避だけ）。タイトルとIDの付け方は起動時の退避
 * （main.tsx の startupArchivedSession）と揃える。
 */
export const currentConversationSession = (source: readonly ConversationMessage[], createdAt: number): ConversationSession | null => {
  if (!source.length) return null;
  const firstId = typeof source[0]?.id === 'string' && source[0].id ? source[0].id : 'current';
  return {
    id: `session-current-${firstId}`.slice(0, 128),
    title: historySessionTitle(source),
    createdAt,
    messages: source.map((message) => ({ ...message })),
  };
};

/**
 * 表示用セッション一覧の先頭に現在の会話を差し込む。同じ会話（起動時の
 * 退避の重複排除と同じ物差し＝先頭メッセージID＋件数が一致する
 * セッション）が既に一覧にある場合は二重に出さず、そのセッションを
 * 「現在の会話」として扱う。
 */
export const withCurrentConversationSession = (sessions: readonly ConversationSession[], source: readonly ConversationMessage[], createdAt: number): { sessions: ConversationSession[]; currentSessionId: string | null } => {
  const current = currentConversationSession(source, createdAt);
  if (!current) return { sessions: [...sessions], currentSessionId: null };
  const firstId = source[0]?.id;
  const existing = sessions.find((session) => session.messages[0]?.id === firstId && session.messages.length === source.length);
  if (existing) return { sessions: [...sessions], currentSessionId: existing.id };
  return { sessions: [current, ...sessions], currentSessionId: current.id };
};

// デザイン是正バッチ6（仕様A）：履歴ドロワーはシェル
// （PersonalEditionApp）のヘッダーへ移設したため、シェルから
// import できるよう公開する。中身・検索・並びは従来どおり。
export const HistoryDrawer: React.FC<{ sessions: readonly ConversationSession[]; currentMessages?: readonly ConversationMessage[]; artifacts?: readonly ArtifactBlock[]; onRestoreSession?: (session: ConversationSession) => void; onOpenArtifact?: (artifact: ArtifactBlock) => void; onDeleteSession?: (session: ConversationSession) => void; onRenameSession?: (session: ConversationSession, title: string) => void; language?: 'ja' | 'en'; open?: boolean; onOpenChange?: (open: boolean) => void; fullView?: boolean }> = ({ sessions, currentMessages = [], artifacts = [], onRestoreSession, onOpenArtifact, onDeleteSession, onRenameSession, language = 'ja', open, onOpenChange, fullView = false }) => {
  // 表示文言はUI言語に従う（外部監査 2026-12-11）。
  const ja = language !== 'en';
  // 開閉は親が持てる（新シェル: 下部ナビの現在地と単一状態で同期し、
  // ホーム・設定で閉じる）。未指定なら従来どおり内部状態。
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = open ?? uncontrolledOpen;
  const setIsOpen = useCallback((next: boolean | ((value: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(isOpen) : next;
    if (open === undefined) setUncontrolledOpen(value);
    onOpenChange?.(value);
  }, [isOpen, open, onOpenChange]);
  const [query, setQuery] = useState('');
  const [storedSessions, setStoredSessions] = useState<ConversationSession[] | null>(null);
  const [storedArtifacts, setStoredArtifacts] = useState<ArtifactBlock[] | null>(null);
  // 一覧からの削除・名前変更（週次品質検査 2026-11-30 欠陥#6）。
  // 永続化は親（状態の持ち主）のコールバックが担い、ここでは表示の
  // 即時反映として削除集合と変更後タイトルを持つ。現在の会話
  // （合成セッション）は保存対象ではないため操作の対象にしない。
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const [renamedTitles, setRenamedTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  // External UX audit 51-54, lane B (2026-12-16): rename/delete are
  // tucked behind one per-row menu so the title keeps its width,
  // and deletion is deferred behind an Undo bar instead of being
  // final the moment it is confirmed.
  const [menuId, setMenuId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ session: ConversationSession; title: string } | null>(null);
  const pendingDeleteTimer = useRef<number | null>(null);
  const pendingDeleteRef = useRef<{ session: ConversationSession; title: string } | null>(null);
  const onDeleteSessionRef = useRef(onDeleteSession);
  onDeleteSessionRef.current = onDeleteSession;
  const deferredQuery = useDeferredValue(query);
  const frameRef = useRef<number | null>(null);
  const queuedAction = useRef<(() => void) | null>(null);
  const schedule = (action: () => void) => {
    queuedAction.current = action;
    if (frameRef.current !== null) return;
    frameRef.current = window.requestAnimationFrame(() => { frameRef.current = null; const next = queuedAction.current; queuedAction.current = null; next?.(); });
  };
  useEffect(() => () => { if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current); }, []);
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setIsOpen(false); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void originIndexedDbAdapter.load().then((snapshot) => {
      if (!active || !snapshot) return;
      const restoredSessions = snapshot.sessions.flatMap((value): ConversationSession[] => {
        if (!value || typeof value !== 'object') return [];
        const candidate = value as Partial<ConversationSession>;
        if (typeof candidate.id !== 'string' || typeof candidate.title !== 'string' || typeof candidate.createdAt !== 'number' || !Array.isArray(candidate.messages)) return [];
        // K-14: 送信の種別（K-04）も検証できた場合だけ保持する
        // （main.tsx の parseImportedHistory と同じ物差し）。これを落とすと、
        // 表示文が欠けた復元データで抜粋・タイトルの表示解決が内部指示文へ
        // 戻りうる。
        const messages = candidate.messages.flatMap((message): ConversationMessage[] => message && typeof message === 'object' && ((message as ConversationMessage).role === 'user' || (message as ConversationMessage).role === 'assistant') && typeof (message as ConversationMessage).content === 'string' ? [{ id: String((message as ConversationMessage).id || ''), role: (message as ConversationMessage).role, content: (message as ConversationMessage).content, ...(typeof (message as ConversationMessage).displayContent === 'string' ? { displayContent: (message as ConversationMessage).displayContent } : {}), ...((message as ConversationMessage).requestKind === 'refinement' ? { requestKind: 'refinement' as const } : {}) }] : []);
        return [{ id: candidate.id, title: candidate.title, createdAt: candidate.createdAt, messages }];
      });
      setStoredSessions(restoredSessions);
      setStoredArtifacts(snapshot.artifacts.filter(isStoredArtifactBlock));
    }).catch(() => { /* Keep the in-memory history available if durable storage cannot be read. */ });
    return () => { active = false; };
  }, [isOpen]);
  const searchableSessions = useMemo(() => {
    if (storedSessions === null) return sessions;
    const merged = new Map(storedSessions.map((session) => [session.id, session] as const));
    sessions.forEach((session) => merged.set(session.id, session));
    return Array.from(merged.values());
  }, [sessions, storedSessions]);
  const searchableArtifacts = useMemo(() => {
    if (storedArtifacts === null) return artifacts;
    const merged = new Map(storedArtifacts.map((artifact) => [artifact.id, artifact] as const));
    artifacts.forEach((artifact) => merged.set(artifact.id, artifact));
    return Array.from(merged.values());
  }, [artifacts, storedArtifacts]);
  // P7 B-2: 内容が同一のセッションは表示・検索の前に畳む（保存側は
  // 触らない）。同名タイトルの件数は、行に作成時刻を添えるかの判定に使う。
  const { sessions: rawDisplaySessions, currentSessionId } = useMemo(() => withCurrentConversationSession(dedupeHistorySessions(searchableSessions), currentMessages, Date.now()), [currentMessages, searchableSessions]);
  const displaySessions = useMemo(() => rawDisplaySessions
    .filter((session) => !deletedIds.has(session.id))
    .map((session) => (renamedTitles.has(session.id) ? { ...session, title: renamedTitles.get(session.id) as string } : session)), [rawDisplaySessions, deletedIds, renamedTitles]);
  // Gesture drag-and-drop reorders history on this device within
  // each date group only (kind history-<group>; Undo restores).
  // Cross-group drops are cross-kind and rejected, matching the
  // fixed date-group rendering.
  const historyIdsIn = (key: string) => displaySessions
    .filter((session) => historyGroupKey(session.createdAt) === key)
    .map((session) => session.id);
  const orderToday = useGestureListOrder('history-today', historyIdsIn('today'));
  const orderYesterday = useGestureListOrder('history-yesterday', historyIdsIn('yesterday'));
  const orderWeek = useGestureListOrder('history-week', historyIdsIn('week'));
  const orderEarlier = useGestureListOrder('history-earlier', historyIdsIn('earlier'));
  const historyOrder = [...orderToday, ...orderYesterday, ...orderWeek, ...orderEarlier];
  const orderedDisplaySessions = historyOrder
    .map((id) => displaySessions.find((session) => session.id === id))
    .filter((session): session is ConversationSession => Boolean(session));
  const commitPendingDelete = () => {
    const pending = pendingDeleteRef.current;
    if (!pending) return;
    pendingDeleteRef.current = null;
    if (pendingDeleteTimer.current !== null) { window.clearTimeout(pendingDeleteTimer.current); pendingDeleteTimer.current = null; }
    setPendingDelete(null);
    setStoredSessions((current) => (current ? current.filter((item) => item.id !== pending.session.id) : current));
    onDeleteSessionRef.current?.(pending.session);
  };
  // A pending deletion must not resurrect if the drawer unmounts
  // inside the Undo window: flush it on unmount.
  useEffect(() => () => {
    if (pendingDeleteTimer.current !== null) window.clearTimeout(pendingDeleteTimer.current);
    const pending = pendingDeleteRef.current;
    if (pending) onDeleteSessionRef.current?.(pending.session);
  }, []);
  const deleteHistorySession = (session: ConversationSession) => {
    // Only one Undo window at a time: confirming a second deletion
    // commits the first immediately.
    commitPendingDelete();
    setDeletedIds((current) => new Set(current).add(session.id));
    setConfirmingDeleteId(null);
    setMenuId(null);
    const pending = { session, title: historyDisplayTitle(session) };
    pendingDeleteRef.current = pending;
    setPendingDelete(pending);
    pendingDeleteTimer.current = window.setTimeout(() => { pendingDeleteTimer.current = null; commitPendingDelete(); }, 8000);
  };
  const undoDeleteHistorySession = () => {
    const pending = pendingDeleteRef.current;
    if (!pending) return;
    pendingDeleteRef.current = null;
    if (pendingDeleteTimer.current !== null) { window.clearTimeout(pendingDeleteTimer.current); pendingDeleteTimer.current = null; }
    setPendingDelete(null);
    setDeletedIds((current) => { const next = new Set(current); next.delete(pending.session.id); return next; });
  };
  const renameHistorySession = (session: ConversationSession) => {
    const next = editDraft.replace(/\s+/g, ' ').trim();
    setEditingId(null);
    if (!next || next === historyDisplayTitle(session)) return;
    setRenamedTitles((current) => new Map(current).set(session.id, next));
    setStoredSessions((current) => (current ? current.map((item) => (item.id === session.id ? { ...item, title: next } : item)) : current));
    onRenameSession?.(session, next);
  };
  const results = useMemo(() => searchOriginLocalSnapshot(deferredQuery, orderedDisplaySessions, searchableArtifacts), [deferredQuery, orderedDisplaySessions, searchableArtifacts]);
  // 日付グループ（今日／昨日／今週／それ以前）の見出しで一覧に情報
  // 階層を持たせ、「内容の不在」に読める空白を減らす（デザイン評価
  // 2026-11-17、構成軸。今週グループは週次品質検査 2026-11-30 欠陥#6
  // で追加）。並び順と通し番号（data-testid の index）は一覧全体で維持する。
  const sessionGroups = useMemo(() => groupHistorySessions(orderedDisplaySessions, new Date(), ja), [orderedDisplaySessions, ja]);
  // Anchor contract (Orin re-inspection P0, 2026-12-16): the
  // drawer is positioned from THIS wrapper (the toggle's own
  // box), top = toggle bottom + 8px, right edges aligned. The
  // old header-anchored top-16 could paint the panel over the
  // history button itself whenever header geometry shifted.
  return <span className="relative inline-flex shrink-0">
    <button type="button" data-gesture-allow="history-drawer-toggle" data-gesture-action="toggle" data-testid="history-drawer-toggle" aria-label={ja ? '履歴を開く' : 'Open history'} aria-pressed={isOpen} onClick={() => setIsOpen((value) => !value)} className="origin-secondary-button inline-flex h-11 min-h-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap px-3 text-sm font-semibold"><Menu aria-hidden="true" size={17} strokeWidth={2.1} /><span className="ml-1.5">{ja ? '履歴' : 'History'}</span></button>
    {/* Popover width cap 400px (external evaluation fix batch 3,
        2026-11-25): at 460px the popover's left edge (804px at a
        1280px viewport) covered the header Orin name tag (right
        edge 845.5px) by 41.5px. At 400px the left edge lands at
        864px, clearing the tag by 18.5px with the sidebar open at
        the default desktop width. */}
    {isOpen && (() => { const panel = <section data-testid="history-drawer" data-fullview={fullView || undefined} aria-label={ja ? '端末内の会話と成果物履歴' : 'Conversation and artifact history on this device'} className={fullView ? 'origin-surface origin-history-fullview flex flex-col whitespace-normal' : 'origin-surface flex max-h-[calc(100dvh-5rem)] flex-col absolute right-0 top-[calc(100%+8px)] z-40 w-[min(calc(100vw-1.5rem),400px)] rounded-2xl p-3 shadow-2xl sm:p-4 whitespace-normal'}><div className="flex items-start justify-between gap-3"><div className="min-w-0"><h2 className="m-0 text-base font-semibold">{ja ? '履歴' : 'History'}</h2><p className="origin-muted m-0 mt-1 text-[13px]">{ja ? '会話や成果物をすぐ探せます。' : 'Find conversations and artifacts quickly.'}</p></div><button type="button" data-gesture-allow="history-drawer-close" data-gesture-action="close" data-testid="history-drawer-close" aria-label={ja ? '履歴を閉じる' : 'Close history'} onClick={() => setIsOpen(false)} className="origin-secondary-button origin-close-button"><X aria-hidden="true" size={18} /></button></div><label className="sr-only" htmlFor="origin-history-search">{ja ? '履歴を検索' : 'Search history'}</label><input id="origin-history-search" data-testid="history-search-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={ja ? '履歴を検索' : 'Search history'} autoFocus className="origin-input mt-3 min-h-11 w-full rounded-[var(--radius-control)] border bg-transparent px-3 text-base" />{deferredQuery.trim() ? <div data-testid="history-search-results" role="status" aria-live="polite" className="mt-3 grid min-h-0 flex-1 gap-2 overflow-auto">{results.length ? results.map((result, index) => <button key={`${result.kind}-${result.id}`} type="button" data-testid={`history-search-result-${index}`} data-gesture-target={`${result.kind === 'session' && result.session ? `history-${historyGroupKey(result.session.createdAt)}` : 'artifact'}:${result.id}`} data-gesture-action="navigate" onClick={() => schedule(() => { if (result.session && result.session.id !== currentSessionId) onRestoreSession?.(result.session); if (result.artifact) onOpenArtifact?.(result.artifact); setIsOpen(false); })} className="origin-secondary-button min-h-11 min-w-0 px-3 py-2 text-left"><span className="block truncate text-sm font-semibold">{result.kind === 'session' ? (result.session?.id === currentSessionId ? (ja ? '現在の会話 · ' : 'Current conversation · ') : '') : (ja ? '成果物 · ' : 'Artifact · ')}{result.kind === 'session' ? historyTitleText(result.title) : result.title}</span><span className="origin-muted mt-1 block truncate text-[13px]">{result.detail}</span></button>) : <p className="origin-muted m-0 py-4 text-center text-base">{ja ? '一致する履歴はありません。' : 'No matching history.'}</p>}</div> : <><div data-testid="history-session-list" className="mt-3 grid min-h-0 flex-1 gap-2 overflow-auto">{displaySessions.length ? sessionGroups.map((group) => <div key={group.key} className="grid min-w-0 gap-2"><h3 className="origin-muted m-0 px-1 pt-1 text-sm font-semibold">{group.label}</h3>{group.entries.map(({ session, index }) => {
  const isCurrent = session.id === currentSessionId;
  const displayTitle = historyDisplayTitle(session);
  if (!isCurrent && confirmingDeleteId === session.id) return <div key={session.id} className="origin-surface-muted min-w-0 rounded-[var(--radius-control)] px-3 py-2"><p className="m-0 text-sm font-semibold">{ja ? 'この履歴を削除しますか？' : 'Delete this history?'}</p><p className="origin-muted m-0 mt-1 truncate text-[13px]">{displayTitle}</p><div className="mt-2 flex gap-2"><button type="button" data-testid={`history-session-delete-confirm-${index}`} onClick={() => deleteHistorySession(session)} className="origin-primary-button min-h-11 px-3 text-sm font-semibold">{ja ? '削除する' : 'Delete'}</button><button type="button" onClick={() => setConfirmingDeleteId(null)} className="origin-secondary-button min-h-11 px-3 text-sm font-semibold">{ja ? 'やめる' : 'Cancel'}</button></div></div>;
  if (!isCurrent && editingId === session.id) return <div key={session.id} className="origin-surface-muted min-w-0 rounded-[var(--radius-control)] px-3 py-2"><label className="sr-only" htmlFor={`history-title-edit-${index}`}>{ja ? '履歴の名前' : 'History name'}</label><input id={`history-title-edit-${index}`} data-testid={`history-session-rename-input-${index}`} value={editDraft} onChange={(event) => setEditDraft(event.target.value)} maxLength={72} className="origin-input min-h-11 w-full rounded-[var(--radius-control)] border bg-transparent px-3 text-sm" /><div className="mt-2 flex gap-2"><button type="button" data-testid={`history-session-rename-save-${index}`} onClick={() => renameHistorySession(session)} className="origin-primary-button min-h-11 px-3 text-sm font-semibold">{ja ? '保存する' : 'Save'}</button><button type="button" onClick={() => setEditingId(null)} className="origin-secondary-button min-h-11 px-3 text-sm font-semibold">{ja ? 'やめる' : 'Cancel'}</button></div></div>;
  return <div key={session.id} className="grid min-w-0 gap-1"><div className="flex min-w-0 items-center gap-1"><button type="button" data-testid={`history-session-item-${index}`} data-gesture-target={`history-${group.key}:${session.id}`} data-gesture-action="navigate" onClick={() => schedule(() => { if (!isCurrent) onRestoreSession?.(session); setIsOpen(false); })} className="origin-secondary-button min-h-11 min-w-0 flex-1 px-3 py-2 text-left"><span className="block truncate text-sm font-semibold">{isCurrent ? (ja ? '現在の会話 · ' : 'Current conversation · ') : ''}{displayTitle}</span><span className="origin-muted mt-1 block truncate text-[13px]">{historySessionExcerpt(session)} · {historySessionDateLabel(session.createdAt)}</span></button>{!isCurrent && <button type="button" data-testid={`history-session-menu-${index}`} aria-label={ja ? `「${displayTitle}」の操作` : `Actions for “${displayTitle}”`} aria-haspopup="menu" aria-expanded={menuId === session.id} onClick={() => setMenuId((current) => (current === session.id ? null : session.id))} className="origin-secondary-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2"><MoreHorizontal aria-hidden="true" size={18} /></button>}</div>{!isCurrent && menuId === session.id && <div role="menu" className="flex justify-end gap-2"><button type="button" role="menuitem" data-testid={`history-session-rename-${index}`} aria-label={ja ? `「${displayTitle}」の名前を変更` : `Rename “${displayTitle}”`} onClick={() => { setEditingId(session.id); setEditDraft(displayTitle); setConfirmingDeleteId(null); setMenuId(null); }} className="origin-secondary-button min-h-11 px-3 text-[13px] font-semibold">{ja ? '名前を変更' : 'Rename'}</button><button type="button" role="menuitem" data-testid={`history-session-delete-${index}`} aria-label={ja ? `「${displayTitle}」を削除` : `Delete “${displayTitle}”`} onClick={() => { setConfirmingDeleteId(session.id); setEditingId(null); setMenuId(null); }} className="origin-secondary-button min-h-11 px-3 text-[13px] font-semibold">{ja ? '削除' : 'Delete'}</button></div>}</div>;
})}</div>) : <p className="origin-muted m-0 py-4 text-center text-base">{ja ? '過去の会話はまだありません。' : 'No past conversations yet.'}</p>}</div>{pendingDelete && <div role="status" data-testid="history-delete-undo-bar" className="origin-surface-muted mt-3 flex items-center justify-between gap-3 rounded-[var(--radius-control)] px-3 py-2"><span className="min-w-0 truncate text-[13px] font-semibold">{ja ? `「${pendingDelete.title}」を削除しました` : `Deleted “${pendingDelete.title}”`}</span><button type="button" data-testid="history-delete-undo" onClick={undoDeleteHistorySession} className="origin-secondary-button min-h-11 shrink-0 px-3 text-[13px] font-semibold">{ja ? '元に戻す' : 'Undo'}</button></div>}{searchableArtifacts.length > 0 && <div data-testid="history-artifact-list" className="mt-3 grid max-h-56 gap-2 overflow-auto"><h3 className="origin-muted m-0 px-1 pt-1 text-sm font-semibold">{ja ? '成果物' : 'Artifacts'}</h3>{[...searchableArtifacts].reverse().slice(0, 20).map((artifact, index) => <button key={artifact.id} type="button" data-testid={`history-artifact-item-${index}`} data-gesture-target={`artifact:${artifact.id}`} data-gesture-action="navigate" onClick={() => schedule(() => { onOpenArtifact?.(artifact); setIsOpen(false); })} className="origin-secondary-button min-h-11 min-w-0 px-3 py-2 text-left"><span className="block truncate text-sm font-semibold">{artifact.title}</span><span className="origin-muted mt-1 block truncate text-[13px]">{ja ? '成果物を開く' : 'Open artifact'}</span></button>)}</div>}<p className="origin-muted mt-3 text-[13px]">{ja ? 'キーワードを入れると、この端末の履歴から探します。' : 'Enter a keyword to search this device’s history.'}</p><p className="origin-muted mt-1 text-[13px]">{ja ? '履歴はこの端末の中だけに保存されます。サーバーには送られません。' : 'History is stored only on this device and is never sent to a server.'}</p></>}</section>; return fullView ? createPortal(panel, document.body) : panel; })()}
  </span>;
};

const KnowledgeMap: React.FC<{ sessions: readonly ConversationSession[]; currentMessages?: readonly ConversationMessage[]; artifacts?: readonly ArtifactBlock[]; onRestoreSession?: (session: ConversationSession) => void; onOpenArtifact?: (artifact: ArtifactBlock) => void; onDeleteSession?: (session: ConversationSession) => void; onRenameSession?: (session: ConversationSession, title: string) => void; language?: 'ja' | 'en' }> = ({ sessions, currentMessages = [], artifacts = [], onRestoreSession, onOpenArtifact, onDeleteSession, onRenameSession, language = 'ja' }) => <HistoryDrawer sessions={sessions} currentMessages={currentMessages} artifacts={artifacts} onRestoreSession={onRestoreSession} onOpenArtifact={onOpenArtifact} onDeleteSession={onDeleteSession} onRenameSession={onRenameSession} language={language} />;

const ArtifactVisualDiffInspector: React.FC<{ diff: ArtifactVisualDiff }> = ({ diff }) => <section data-testid="artifact-visual-diff" aria-label="成果物の変更箇所" className="origin-surface-muted h-full overflow-auto rounded-2xl p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="m-0 text-base font-bold">最新と1つ前の版の変更</h3><p className="origin-muted m-0 mt-1 text-[13px]">この端末に保存した成果物の版だけを比べています。</p></div><div className="flex gap-2 text-[13px] font-mono"><span className="rounded-[var(--radius-control)] bg-emerald-500/15 px-2 py-1 text-emerald-600 dark:text-emerald-300">+ {diff.added}</span><span data-testid="artifact-diff-removed-count" className="rounded-[var(--radius-control)] bg-red-500/15 px-2 py-1 text-red-600 dark:text-red-300">− {diff.removed}</span></div></div><p data-testid="artifact-visual-diff-summary" className="origin-muted mt-3 text-[13px]">HTML要素 {diff.htmlChanges}件・CSS/スタイル {diff.cssChanges}件の変更</p>{diff.lines.length ? <pre className="m-0 mt-3 whitespace-pre-wrap break-words rounded-2xl bg-black/10 p-3 font-mono text-[13px] leading-6">{diff.lines.map((line, index) => <span key={`${line.kind}-${index}`} className={line.kind === 'added' ? 'block rounded-[var(--radius-control)] bg-emerald-500/15 px-2 text-emerald-600 dark:text-emerald-300' : 'block rounded-[var(--radius-control)] bg-red-500/15 px-2 text-red-600 dark:text-red-300'}>{line.kind === 'added' ? '+ ' : '− '}{line.value}</span>)}</pre> : <p className="origin-muted mt-5 text-base">構造やスタイルの変更はありません。</p>}</section>;

export type OriginDesignTheme = 'minimal' | 'luxury' | 'glass';
export const ORIGIN_ARTIFACT_SANDBOX_PERMISSIONS = 'allow-scripts' as const;
export const ORIGIN_ARTIFACT_THEME_TOKENS = ['--bg-primary', '--bg-surface', '--bg-surface-muted', '--bg-elevated', '--text-primary', '--text-secondary', '--text-placeholder', '--text-on-accent', '--border-default', '--border-strong', '--accent-primary', '--accent-hover', '--accent-soft', '--accent-border', '--success', '--danger', '--shadow-color', '--radius-control', '--radius-card', '--radius-composer'] as const;

const stripArtifactCssCapabilities = (css: string): string => css
  .replace(/@import\s+(?:url\s*\([^)]*\)|[^;}]*)\s*;?/gi, '')
  .replace(/url\s*\([^)]*\)/gi, 'none')
  .replace(/(?:-moz-binding|behavior)\s*:[^;}]*/gi, '');

/**
 * Keeps preview markup and local styling, but removes every capability authored
 * content could use to execute code, navigate, submit, embed, or reach a URL.
 * ORIGIN-owned runtime bridges are appended only after this function returns.
 */
export const sanitizeArtifactPreviewMarkup = (markup: string): string => {
  const sanitized = DOMPurify.sanitize(markup, {
    USE_PROFILES: { html: true, svg: true, svgFilters: false },
    FORBID_TAGS: ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'portal', 'base', 'link'],
    FORBID_ATTR: ['srcdoc'],
    ALLOW_DATA_ATTR: true,
    SANITIZE_DOM: true,
  });
  const template = document.createElement('template');
  template.innerHTML = sanitized;
  template.content.querySelectorAll('*').forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith('on') || ['href', 'src', 'srcset', 'action', 'formaction', 'ping', 'poster', 'data', 'cite', 'background', 'xlink:href'].includes(name)) {
        element.removeAttribute(attribute.name);
      }
    }
    if (element.hasAttribute('style')) element.setAttribute('style', stripArtifactCssCapabilities(element.getAttribute('style') || ''));
  });
  template.content.querySelectorAll('meta[http-equiv]').forEach((element) => element.remove());
  template.content.querySelectorAll('style').forEach((element) => { element.textContent = stripArtifactCssCapabilities(element.textContent || ''); });
  template.content.querySelectorAll('form').forEach((element) => {
    element.setAttribute('method', 'dialog');
    element.setAttribute('data-origin-inert-form', 'true');
  });
  return template.innerHTML;
};

const artifactPrefersPreview = (artifact: ArtifactBlock | null): boolean => Boolean(artifact && (
  artifact.type === 'html'
  || artifact.language === 'html'
  || artifact.language === 'svg'
  || artifact.type === 'markdown'
  || artifact.language === 'markdown'
  || artifact.language === 'md'
));

export const ArtifactWorkspace: React.FC<{ artifact: ArtifactBlock | null; artifacts?: readonly ArtifactBlock[]; isOpen: boolean; language: OriginLanguage; onClose: () => void; onArtifactRevision?: (artifact: ArtifactBlock) => void; isStreaming?: boolean; onSteer?: (direction: string) => void; designTheme?: OriginDesignTheme }> = ({ artifact, artifacts = [], isOpen, language, onClose, onArtifactRevision, isStreaming = false, onSteer, designTheme = 'minimal' }) => {
  const t = getTranslations(language);
  const [activeTab, setActiveTab] = useState<'preview' | 'code'>(() => artifactPrefersPreview(artifact) ? 'preview' : 'code');
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPresentation, setIsPresentation] = useState(false);
  const [presentationSlideIndex, setPresentationSlideIndex] = useState(0);
  const [previewViewport, setPreviewViewport] = useState<'375' | '768' | 'fluid'>('fluid');
  const [isDirectEditing, setIsDirectEditing] = useState(false);
  const [workingContent, setWorkingContent] = useState('');
  const [lastKnownGood, setLastKnownGoodState] = useState<ArtifactBlock | null>(null);
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const [sandboxMountNonce, setSandboxMountNonce] = useState(0);
  const [isBundling, setIsBundling] = useState(false);
  const [bundleError, setBundleError] = useState(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [isDetailsMenuOpen, setIsDetailsMenuOpen] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [isDiffInspectorOpen, setIsDiffInspectorOpen] = useState(false);
  const [steeringPrompt, setSteeringPrompt] = useState('');
  const isOffline = useIsOffline();
  const workspaceRef = useRef<HTMLElement>(null);
  const previewRef = useRef<HTMLIFrameElement>(null);
  const codeEditorRef = useRef<HTMLTextAreaElement>(null);
  const cleanLoadConfirmed = useRef(false);
  const sandboxInitializedFor = useRef<string | null>(null);
  const sandboxRewriteLoadSeenFor = useRef<string | null>(null);
  const sandboxNavigatedFor = useRef<string | null>(null);
  const sandboxFailedFor = useRef<string | null>(null);
  const sandboxRecoveredFor = useRef<string | null>(null);
  const setLastKnownGood = (snapshot: ArtifactBlock | null) => { if (snapshot === null || cleanLoadConfirmed.current) setLastKnownGoodState(snapshot); };
  useEffect(() => { const updateFullscreen = () => { const active = document.fullscreenElement === workspaceRef.current; setIsFullscreen(active); if (!active) setIsPresentation(false); }; document.addEventListener('fullscreenchange', updateFullscreen); return () => document.removeEventListener('fullscreenchange', updateFullscreen); }, []);
  useEffect(() => { cleanLoadConfirmed.current = false; setActiveTab(artifactPrefersPreview(artifact) ? 'preview' : 'code'); setCopied(false); setShared(false); setIsPresentation(false); setPresentationSlideIndex(0); setPreviewViewport('fluid'); setIsDirectEditing(false); setSandboxError(null); setLastKnownGood(null); setIsExportMenuOpen(false); setIsDetailsMenuOpen(false); }, [artifact?.id]);
  useEffect(() => { if (!isDirectEditing) setWorkingContent(artifact?.content ?? ''); }, [artifact?.content, artifact?.id, isDirectEditing]);
  const syntaxResult = useMemo(() => analyzeArtifactSyntax(workingContent, artifact?.language ?? ''), [artifact?.language, workingContent]);
  const isSandboxRenderable = Boolean(artifact && (artifact.type === 'html' || artifact.language === 'html' || artifact.language === 'svg'));
  const isMarkdownRenderable = Boolean(artifact && (artifact.type === 'markdown' || artifact.language === 'markdown' || artifact.language === 'md'));
  const isRenderable = isSandboxRenderable || isMarkdownRenderable;
  const sandboxSrcDoc = useMemo(() => {
    if (!artifact || !isSandboxRenderable) return '';
    const isolatedStorageBootstrap = `<script data-origin-storage-polyfill="true">(function(){var createStorage=function(){var values=new Map();var prototype=Object.create(null);Object.defineProperties(prototype,{length:{configurable:true,get:function(){return values.size}},key:{configurable:true,value:function(index){var position=Number(index);return Number.isFinite(position)&&position>=0?Array.from(values.keys())[Math.trunc(position)]||null:null}},getItem:{configurable:true,value:function(key){var normalized=String(key);return values.has(normalized)?values.get(normalized):null}},setItem:{configurable:true,value:function(key,value){values.set(String(key),String(value))}},removeItem:{configurable:true,value:function(key){values.delete(String(key))}},clear:{configurable:true,value:function(){values.clear()}}});var target=Object.create(prototype);return new Proxy(target,{get:function(object,property,receiver){if(typeof property!=='string'||property in object)return Reflect.get(object,property,receiver);return values.has(property)?values.get(property):undefined},set:function(object,property,value,receiver){if(typeof property==='string'&&!(property in object)){values.set(property,String(value));return true}return Reflect.set(object,property,value,receiver)},deleteProperty:function(object,property){if(typeof property==='string'&&values.has(property)){values.delete(property);return true}return Reflect.deleteProperty(object,property)},has:function(object,property){return Reflect.has(object,property)||(typeof property==='string'&&values.has(property))},ownKeys:function(object){return Reflect.ownKeys(object).concat(Array.from(values.keys()).filter(function(key){return !Reflect.has(object,key)}))},getOwnPropertyDescriptor:function(object,property){if(typeof property==='string'&&values.has(property)&&!Reflect.has(object,property))return{configurable:true,enumerable:true,writable:true,value:values.get(property)};return Reflect.getOwnPropertyDescriptor(object,property)}})};['localStorage','sessionStorage'].forEach(function(name){var isolated=createStorage();try{Object.defineProperty(window,name,{configurable:true,enumerable:true,get:function(){return isolated}})}catch(_){}})})();</script>`;
    const cleanLoadBoundary = `<script>(function(){var source='ORIGIN_SANDBOX_BOUNDARY';var failed=false;var send=function(type,payload){try{parent.postMessage(Object.assign({source:source,type:type},payload||{}),'*')}catch(_){}};var report=function(value){if(failed)return;failed=true;var message=String(value&&value.message||value||'Unknown runtime error').replace(/\\s+/g,' ').slice(0,280);send('runtime-error',{message:message,timestamp:Date.now()})};window.addEventListener('error',function(event){report(event.error||event.message);event.preventDefault&&event.preventDefault()},true);window.addEventListener('unhandledrejection',function(event){report(event&&event.reason);event&&event.preventDefault&&event.preventDefault()});window.addEventListener('load',function(){setTimeout(function(){if(!failed)send('ready',{timestamp:Date.now()})},120)},{once:true})})();</script>`;
    const artifactA11yLinter = `<script data-origin-a11y-linter="true">(function(){var root=document.documentElement;var defaultLabel=${JSON.stringify(language === 'ja' ? '操作ボタン' : 'Action button')};var parse=function(value){var parts=String(value||'').match(/-?\\d*\\.?\\d+/g);if(!parts||parts.length<3)return null;return[Number(parts[0]),Number(parts[1]),Number(parts[2]),parts.length>3?Number(parts[3]):1]};var channel=function(value){var normalized=value/255;return normalized<=0.04045?normalized/12.92:Math.pow((normalized+0.055)/1.055,2.4)};var luminance=function(rgb){return 0.2126*channel(rgb[0])+0.7152*channel(rgb[1])+0.0722*channel(rgb[2])};var ratio=function(first,second){var bright=Math.max(luminance(first),luminance(second));var dark=Math.min(luminance(first),luminance(second));return(bright+0.05)/(dark+0.05)};var background=function(element){for(var current=element;current;current=current.parentElement){var parsed=parse(getComputedStyle(current).backgroundColor);if(parsed&&parsed[3]>0.05)return parsed}return[255,255,255,1]};var hasDirectText=function(element){return Array.prototype.some.call(element.childNodes,function(node){return node.nodeType===3&&String(node.textContent||'').trim()})};var accessibleName=function(element){var labelledBy=String(element.getAttribute('aria-labelledby')||'').trim().split(/\\s+/).filter(Boolean).map(function(id){var target=document.getElementById(id);return target?String(target.textContent||'').trim():''}).filter(Boolean).join(' ');var image=element.querySelector('img[alt]');return String(element.getAttribute('aria-label')||labelledBy||element.textContent||element.getAttribute('title')||element.getAttribute('value')||(image&&image.getAttribute('alt'))||'').trim()};var run=function(){var contrastFixed=document.querySelectorAll('[data-origin-contrast-fixed="true"]').length;var namesFixed=document.querySelectorAll('[data-origin-name-fixed="true"]').length;Array.prototype.forEach.call(document.querySelectorAll('[data-origin-presentation-content] *'),function(element){if(!hasDirectText(element))return;var style=getComputedStyle(element);if(style.display==='none'||style.visibility==='hidden'||Number(style.opacity)===0)return;var foreground=parse(style.color);var back=background(element);if(!foreground)return;var fontSize=parseFloat(style.fontSize)||16;var weight=parseInt(style.fontWeight,10)||(/bold/i.test(style.fontWeight)?700:400);var threshold=fontSize>=24||(fontSize>=18.66&&weight>=700)?3:4.5;if(ratio(foreground,back)+0.01>=threshold)return;var black=[17,24,39,1];var white=[255,255,255,1];element.style.setProperty('color',ratio(black,back)>=ratio(white,back)?'#111827':'#ffffff','important');if(element.getAttribute('data-origin-contrast-fixed')!=='true'){element.setAttribute('data-origin-contrast-fixed','true');contrastFixed+=1}});Array.prototype.forEach.call(document.querySelectorAll('button,[role="button"]'),function(element,index){if(accessibleName(element))return;element.setAttribute('aria-label',defaultLabel+' '+String(index+1));if(element.getAttribute('data-origin-name-fixed')!=='true'){element.setAttribute('data-origin-name-fixed','true');namesFixed+=1}});root.setAttribute('data-origin-a11y-checked','true');root.setAttribute('data-origin-a11y-contrast-fixes',String(contrastFixed));root.setAttribute('data-origin-a11y-name-fixes',String(namesFixed));root.setAttribute('data-origin-a11y-fixes',String(contrastFixed+namesFixed));try{parent.postMessage({source:'ORIGIN_SANDBOX_A11Y',contrastFixes:contrastFixed,nameFixes:namesFixed,totalFixes:contrastFixed+namesFixed},'*')}catch(_){}};window.__originRunA11yLint=run;window.addEventListener('load',function(){setTimeout(run,0)},{once:true})})();</script>`;
    const presentationBridge = `<script>(function(){var slides=[];var current=${presentationSlideIndex};var presenting=${isPresentation ? 'true' : 'false'};var collect=function(){slides=Array.prototype.slice.call(document.querySelectorAll('[data-slide], .slide, [role="group"][aria-roledescription="slide"]'));if(slides.length<2)slides=[];if(slides.length)current=Math.min(Math.max(current,0),slides.length-1);document.documentElement.setAttribute('data-origin-slide-count',String(slides.length))};var render=function(){if(!slides.length){document.documentElement.setAttribute('data-origin-slide-index','0');return}slides.forEach(function(slide,index){slide.style.display=!presenting||index===current?'':'none';slide.setAttribute('aria-hidden',String(presenting&&index!==current));if(presenting&&index===current){slide.setAttribute('tabindex','-1');try{slide.focus({preventScroll:true})}catch(_){}}});document.documentElement.setAttribute('data-origin-slide-index',String(current+1))};var command=function(type){document.documentElement.setAttribute('data-origin-presentation-command',String(type));collect();if(type==='presentation-start'){presenting=true;current=0;render()}else if(type==='presentation-exit'){presenting=false;render()}else if(type==='presentation-next'&&slides.length){current=Math.min(current+1,slides.length-1);render()}else if(type==='presentation-prev'&&slides.length){current=Math.max(current-1,0);render()}};window.addEventListener('message',function(event){var data=event.data;if(!data||data.source!=='ORIGIN_PRESENTATION')return;command(data.type)});window.addEventListener('load',function(){collect();render()},{once:true})})();</script>`;
    const presentationKeyboardBridge = `<script>(function(){window.addEventListener('keydown',function(event){if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;if(event.key!=='ArrowRight'&&event.key!=='ArrowLeft'&&event.key!=='Escape')return;event.preventDefault();try{parent.postMessage({source:'ORIGIN_PRESENTATION_KEYBOARD',key:event.key},'*')}catch(_){}})})();</script>`;
    const artifactThemeBridge = `<script data-origin-theme-bridge="true">(function(){var allowed=${JSON.stringify(ORIGIN_ARTIFACT_THEME_TOKENS)};window.addEventListener('message',function(event){if(event.source!==parent)return;var data=event.data;if(!data||data.source!=='ORIGIN_ARTIFACT_THEME'||!data.tokens||typeof data.tokens!=='object')return;if(data.designTheme!=='minimal'&&data.designTheme!=='luxury'&&data.designTheme!=='glass')return;var root=document.documentElement;allowed.forEach(function(name){var value=data.tokens[name];if(typeof value!=='string'||!value||value.length>160||/[;{}<>]/.test(value)||/url\\s*\\(|expression\\s*\\(/i.test(value))return;var property=name.indexOf('--radius-')===0?'border-radius':'color';if(typeof CSS==='undefined'||!CSS.supports(property,value))return;root.style.setProperty(name,value)});root.setAttribute('data-origin-design-theme',data.designTheme);if(data.colorTheme==='light'||data.colorTheme==='dark'){root.setAttribute('data-origin-color-theme',data.colorTheme);root.style.colorScheme=data.colorTheme}if(typeof window.__originRunA11yLint==='function')setTimeout(window.__originRunA11yLint,0)})})();</script>`;
    let slideOrder = 0;
    const safeWorkingContent = sanitizeArtifactPreviewMarkup(workingContent);
    const markedContent = safeWorkingContent.replace(/<(section|article|div)(?=[^>]*(?:\bdata-slide\b|class\s*=\s*["'][^"']*\bslide\b|aria-roledescription\s*=\s*["']slide["']))[^>]*>/gi, (tag) => tag.replace(/>$/, ` data-origin-slide-order="${++slideOrder}">`));
    const presentationStyles = `<style>[data-origin-presentation-content][data-origin-presenting="true"] [data-origin-slide-order]{display:none!important;opacity:0;transform:translateX(12px)}[data-origin-presentation-content][data-origin-presenting="true"] [data-origin-slide-order="${presentationSlideIndex + 1}"]{display:block!important;opacity:1;transform:translateX(0);transition:opacity 180ms ease-out,transform 180ms ease-out}@media (prefers-reduced-motion:reduce){[data-origin-presentation-content] [data-origin-slide-order]{transition:none!important}}</style>`;
    const previewContent = isDirectEditing ? prepareDirectTouchMarkup(markedContent) : markedContent;
    const sanitized = `${isolatedStorageBootstrap}${cleanLoadBoundary}${presentationBridge}${presentationKeyboardBridge}${artifactA11yLinter}${artifactThemeBridge}${presentationStyles}<div data-origin-presentation-content data-origin-presenting="${isPresentation ? 'true' : 'false'}"><div data-origin-direct-touch-root${isDirectEditing ? ' data-origin-direct-touch="true"' : ''}>${previewContent.replace(/<meta[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')}</div></div>`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; font-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none';"><meta name="referrer" content="no-referrer"><style>html,body{min-height:100%;margin:0}body{font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:clamp(18px,5vw,32px);color:var(--text-primary,CanvasText);background:var(--bg-primary,transparent);transition:background-color 180ms ease,color 180ms ease;line-height:1.55}h1,h2,h3{letter-spacing:-.025em;line-height:1.15}input:not([type='checkbox']):not([type='radio']),textarea,select{box-sizing:border-box;min-height:46px;max-width:100%;border:1px solid color-mix(in srgb,CanvasText 18%,transparent);border-radius:10px;padding:10px 12px;background:Canvas;color:CanvasText;font:inherit;font-size:16px}input:not([type='checkbox']):not([type='radio']){width:min(100%,24rem)}button{min-height:44px;border:1px solid color-mix(in srgb,CanvasText 16%,transparent);border-radius:10px;padding:9px 14px;background:color-mix(in srgb,Canvas 92%,CanvasText 8%);color:CanvasText;font:600 15px/1.2 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;cursor:pointer}button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid #6366f1;outline-offset:2px}[data-origin-direct-touch="true"]{outline:2px dashed #a78bfa;outline-offset:-4px;cursor:text}[data-origin-direct-touch="true"] [data-origin-direct-touch-index]{outline:1px dashed color-mix(in srgb,#a78bfa 55%,transparent);outline-offset:3px;border-radius:3px}</style></head><body><script>window.addEventListener('click',function(event){var target=event.target;while(target&&target.tagName!=='A')target=target.parentElement;if(target&&target.tagName==='A'){event.preventDefault();event.stopPropagation();}},true);window.open=function(){return null;};</script>${sanitized}</body></html>`;
  }, [artifact, isDirectEditing, isPresentation, isSandboxRenderable, language, presentationSlideIndex, workingContent]);
  const sandboxMountKey = `${sandboxMountNonce}:${sandboxSrcDoc}`;
  const postArtifactTheme = () => {
    if (!previewRef.current?.contentWindow || typeof document === 'undefined') return;
    if (sandboxInitializedFor.current !== sandboxMountKey || sandboxNavigatedFor.current === sandboxMountKey) return;
    const root = document.documentElement;
    const computed = window.getComputedStyle(root);
    const tokens = Object.fromEntries(ORIGIN_ARTIFACT_THEME_TOKENS.map((name) => [name, computed.getPropertyValue(name).trim()]).filter(([, value]) => Boolean(value)));
    previewRef.current.contentWindow.postMessage({ source: 'ORIGIN_ARTIFACT_THEME', designTheme, colorTheme: root.dataset.theme === 'dark' ? 'dark' : 'light', tokens }, '*');
  };
  useEffect(() => {
    if (!isOpen || !isSandboxRenderable || activeTab !== 'preview') return;
    let timer = window.setTimeout(postArtifactTheme, 0);
    const observer = new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(postArtifactTheme, 0); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-design-theme', 'class', 'style'] });
    return () => { window.clearTimeout(timer); observer.disconnect(); };
  }, [activeTab, designTheme, isOpen, isSandboxRenderable]);
  useEffect(() => {
    const onSandboxMessage = (event: MessageEvent) => {
      if (event.source !== previewRef.current?.contentWindow) return;
      if (!event.data || typeof event.data !== 'object') return;
      const data = event.data as { source?: string; type?: string; message?: string; edits?: unknown; timestamp?: number };
      const isBoundaryMessage = data.source === 'ORIGIN_SANDBOX_BOUNDARY' && (data.type === 'ready' || data.type === 'runtime-error');
      const isDirectTouchCommit = isDirectEditing && activeTab === 'preview' && data.source === 'ORIGIN_DIRECT_TOUCH' && data.type === 'commit' && isDirectTouchEdits(data.edits);
      if (!isBoundaryMessage && !isDirectTouchCommit) return;
      if (data.source === 'ORIGIN_SANDBOX_BOUNDARY') {
        if (data.type === 'runtime-error') { sandboxFailedFor.current = sandboxSrcDoc; cleanLoadConfirmed.current = false; setSandboxError(data.message || 'Unknown runtime error'); }
        if (data.type === 'ready' && sandboxFailedFor.current !== sandboxSrcDoc && artifact && typeof data.timestamp === 'number') { cleanLoadConfirmed.current = true; setLastKnownGood({ ...artifact, content: workingContent }); }
      }
      if (isDirectTouchCommit && artifact) {
        const nextContent = applyDirectTouchEdits(workingContent, data.edits);
        if (nextContent === workingContent) return;
        const priorRevisions = artifact.revisions ?? [{ id: `${artifact.id}:v1`, content: artifact.content, createdAt: 0, source: 'generated' as const }];
        const nextRevision = { id: `${artifact.id}:v${priorRevisions.length + 1}`, content: nextContent, createdAt: Date.now(), source: 'direct-touch' as const };
        const nextArtifact = { ...artifact, content: nextContent, revision: priorRevisions.length + 1, revisions: [...priorRevisions, nextRevision] };
        cleanLoadConfirmed.current = false;
        setWorkingContent(nextContent);
        onArtifactRevision?.(nextArtifact);
      }
    };
    window.addEventListener('message', onSandboxMessage);
    return () => window.removeEventListener('message', onSandboxMessage);
  }, [activeTab, artifact, isDirectEditing, sandboxSrcDoc, workingContent]);
  const postPresentationCommand = (type: 'presentation-start' | 'presentation-exit' | 'presentation-next' | 'presentation-prev') => previewRef.current?.contentWindow?.postMessage({ source: 'ORIGIN_PRESENTATION', type }, '*');
  useEffect(() => {
    if (!isPresentation) { postPresentationCommand('presentation-exit'); return; }
    const timer = window.setTimeout(() => postPresentationCommand('presentation-start'), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'ArrowRight') { event.preventDefault(); setPresentationSlideIndex((index) => index + 1); postPresentationCommand('presentation-next'); }
      if (event.key === 'ArrowLeft') { event.preventDefault(); setPresentationSlideIndex((index) => Math.max(index - 1, 0)); postPresentationCommand('presentation-prev'); }
      if (event.key === 'Escape') { event.preventDefault(); setIsPresentation(false); setPresentationSlideIndex(0); if (document.fullscreenElement) void document.exitFullscreen?.(); }
    };
    const onSandboxKeyDown = (event: MessageEvent) => {
      if (!isPresentation) return;
      if (event.source !== previewRef.current?.contentWindow) return;
      if (!event.data || event.data.source !== 'ORIGIN_PRESENTATION_KEYBOARD') return;
      if (event.data.key !== 'ArrowRight' && event.data.key !== 'ArrowLeft' && event.data.key !== 'Escape') return;
      onKeyDown(new KeyboardEvent('keydown', { key: event.data.key }));
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('message', onSandboxKeyDown);
    return () => { window.clearTimeout(timer); window.removeEventListener('keydown', onKeyDown); window.removeEventListener('message', onSandboxKeyDown); };
  }, [isPresentation, activeTab, sandboxSrcDoc]);
  if (!isOpen || !artifact) return null;
  const fileType = artifact.language === 'html' ? 'text/html;charset=utf-8' : artifact.language === 'svg' ? 'image/svg+xml;charset=utf-8' : artifact.language === 'markdown' || artifact.language === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
  const extension = artifact.language === 'markdown' || artifact.language === 'md' ? 'md' : artifact.language === 'html' ? 'html' : artifact.language === 'svg' ? 'svg' : artifact.language || 'txt';
  const safeTitle = artifact.title.replace(/[^a-z0-9._-]/gi, '_') || 'origin-artifact';
  const fileName = safeTitle.toLowerCase().endsWith(`.${extension.toLowerCase()}`) ? safeTitle : `${safeTitle}.${extension}`;
  const downloadArtifact = async () => {
    const source = { ...artifact, content: workingContent };
    const content = artifact.language === 'html' ? (await createArtifactHtmlExportPayload(source)).content : workingContent;
    const url = URL.createObjectURL(new Blob([content], { type: fileType }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const downloadArtifactFormat = async (format: ArtifactExportFormat) => {
    if (!artifact) return;
    setExportError(false);
    try {
      const source = { ...artifact, content: workingContent };
      const payload = format === 'png' ? undefined : format === 'html' ? await createArtifactHtmlExportPayload(source) : createArtifactExportPayload(source, format);
      const blob = format === 'png' ? await createArtifactPngBlob(source) : new Blob([payload.content], { type: payload.type });
      const stem = safeArtifactFileStem(source.title, 'origin-artifact');
      const fileName = format === 'png' ? `${stem}.png` : payload.fileName;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = fileName; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setIsExportMenuOpen(false);
    } catch {
      setExportError(true);
    }
  };
  const downloadArtifactBundle = async () => {
    if (isBundling) return;
    setIsBundling(true); setBundleError(false);
    try {
      const blob = await createOfflineArtifactBundle(artifacts.length ? artifacts : [artifact]);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `origin-artifact-package-${new Date().toISOString().slice(0, 10)}.zip`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      setBundleError(true);
    } finally {
      setIsBundling(false);
    }
  };
  const shareArtifact = async () => {
    try {
      const file = new File([workingContent], fileName, { type: fileType });
      const shareData: ShareData = { title: artifact.title, text: `${artifact.title}\n\n${workingContent.slice(0, 6_000)}` };
      if (navigator.canShare?.({ files: [file] })) shareData.files = [file];
      if (navigator.share) await navigator.share(shareData);
      else await copyText(`data:${fileType},${encodeURIComponent(workingContent)}`);
      setShared(true); window.setTimeout(() => setShared(false), 2_000);
    } catch (error) {
      if ((error as DOMException).name === 'AbortError') return;
      try { await copyText(`data:${fileType},${encodeURIComponent(workingContent)}`); setShared(true); window.setTimeout(() => setShared(false), 2_000); }
      catch { setShared(false); }
    }
  };
  const restoreLastKnownGood = () => {
    if (!lastKnownGood) return;
    const safeSnapshot = lastKnownGood.content
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    setWorkingContent(safeSnapshot);
    setSandboxError(null);
    setIsDirectEditing(false);
    setActiveTab('preview');
  };
  const restorePreviousVersion = () => {
    if (!artifact || !priorRevision) return;
    const history = artifact.revisions ?? [{ id: `${artifact.id}:v1`, content: artifact.content, createdAt: 0, source: 'generated' as const }];
    const nextRevision = { id: `${artifact.id}:v${history.length + 1}`, content: priorRevision.content, createdAt: Date.now(), source: 'restore' as const };
    const nextArtifact: ArtifactBlock = { ...artifact, content: priorRevision.content, revision: history.length + 1, revisions: [...history, nextRevision] };
    cleanLoadConfirmed.current = false;
    setWorkingContent(priorRevision.content);
    setIsDiffInspectorOpen(false);
    setIsDetailsMenuOpen(false);
    onArtifactRevision?.(nextArtifact);
  };
  const toggleFullscreen = async () => { if (!workspaceRef.current) return; if (document.fullscreenElement) await document.exitFullscreen?.(); else await workspaceRef.current.requestFullscreen?.(); };
  const togglePresentation = async () => { if (isPresentation) { setIsPresentation(false); setPresentationSlideIndex(0); if (document.fullscreenElement) await document.exitFullscreen?.(); return; } setIsDirectEditing(false); setActiveTab('preview'); setPresentationSlideIndex(0); setIsPresentation(true); const request = workspaceRef.current && !document.fullscreenElement ? workspaceRef.current.requestFullscreen?.() : undefined; await request?.catch(() => undefined); };
  const commitCodeRevision = () => {
    if (!syntaxResult.valid) { setActiveTab('code'); codeEditorRef.current?.focus(); return false; }
    if (workingContent !== artifact.content) {
      const history = artifact.revisions ?? [{ id: `${artifact.id}:v1`, content: artifact.content, createdAt: 0, source: 'generated' as const }];
      const revision: ArtifactRevision = { id: `${artifact.id}:v${history.length + 1}`, content: workingContent, createdAt: Date.now(), source: 'direct-touch' };
      cleanLoadConfirmed.current = false;
      onArtifactRevision?.({ ...artifact, content: workingContent, revision: history.length + 1, revisions: [...history, revision] });
    }
    setIsDirectEditing(false);
    setActiveTab(isRenderable ? 'preview' : 'code');
    return true;
  };
  const updateCodeEditor = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = event.target.value;
    const cursor = event.target.selectionStart ?? value.length;
    const insertedSingleCharacter = value.length === workingContent.length + 1
      && value.slice(0, cursor - 1) === workingContent.slice(0, cursor - 1)
      && value.slice(cursor) === workingContent.slice(cursor - 1);
    const completion = insertedSingleCharacter && (artifact.language === 'html' || artifact.language === 'svg')
      ? completeArtifactClosingTag(value, cursor)
      : { content: value, cursor, completed: false };
    setWorkingContent(completion.content);
    if (completion.completed) window.requestAnimationFrame(() => codeEditorRef.current?.setSelectionRange(completion.cursor, completion.cursor));
  };
  const previewWidth = previewViewport === '375' ? '375px' : previewViewport === '768' ? '768px' : '100%';
  const codePanel = isDirectEditing
    ? <div className="flex h-full min-h-0 flex-col gap-3"><label htmlFor="artifact-code-editor" className="text-sm font-semibold">{language === 'ja' ? '成果物のコードを直接編集' : 'Edit artifact source'}</label><textarea ref={codeEditorRef} id="artifact-code-editor" data-testid="artifact-code-editor" aria-label={language === 'ja' ? '成果物のコードを直接編集' : 'Edit artifact source'} aria-invalid={!syntaxResult.valid} aria-describedby="artifact-code-syntax-status" value={workingContent} onChange={updateCodeEditor} onKeyDown={(event) => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); commitCodeRevision(); } }} spellCheck={false} className="origin-surface min-h-48 flex-1 resize-none rounded-2xl border border-[var(--border-default)] p-3 font-mono text-[13px] leading-6 focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]" /><div id="artifact-code-syntax-status" data-testid="artifact-code-syntax-status" role={syntaxResult.valid ? 'status' : 'alert'} className={`text-sm ${syntaxResult.valid ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{syntaxResult.valid ? language === 'ja' ? '✓ 構文は問題ありません。閉じタグは自動で補われます。' : '✓ Syntax looks fine. Closing tags are filled in automatically.' : language === 'ja' ? `${syntaxResult.issue.line}行 ${syntaxResult.issue.column}列: ${syntaxResult.issue.message}` : `Line ${syntaxResult.issue.line}, column ${syntaxResult.issue.column}: ${syntaxResult.issue.message}`}</div><button type="button" data-testid="artifact-code-apply" disabled={!syntaxResult.valid} onClick={commitCodeRevision} className="origin-primary-button min-h-11 min-w-11 px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">{language === 'ja' ? '確認して編集を完了' : 'Validate and finish editing'}</button></div>
    : <pre className="m-0 whitespace-pre-wrap break-all font-mono text-[13px] leading-6">{workingContent}</pre>;
  const previewFrame = activeTab === 'preview' && isSandboxRenderable
    ? <div data-testid="responsive-preview-stage" className="flex h-full min-w-full items-start justify-center overflow-auto"><iframe ref={previewRef} title={t.previewTitle} aria-label={t.previewTitle} key={sandboxMountKey} src="/origin-artifact-sandbox.html" data-origin-srcdoc={sandboxSrcDoc} sandbox={ORIGIN_ARTIFACT_SANDBOX_PERMISSIONS} referrerPolicy="no-referrer" onLoad={(event) => { if (sandboxInitializedFor.current === sandboxMountKey && sandboxRewriteLoadSeenFor.current !== sandboxMountKey) { sandboxRewriteLoadSeenFor.current = sandboxMountKey; postArtifactTheme(); if (isPresentation) postPresentationCommand('presentation-start'); return; } if (sandboxInitializedFor.current === sandboxMountKey) { sandboxNavigatedFor.current = sandboxMountKey; cleanLoadConfirmed.current = false; setSandboxError(language === 'ja' ? 'プレビューが安全な表示範囲の外へ移動したため、表示を止めました。' : 'The preview moved outside its safe display boundary, so it was stopped.'); if (sandboxRecoveredFor.current !== sandboxSrcDoc) { sandboxRecoveredFor.current = sandboxSrcDoc; setSandboxMountNonce((value) => value + 1); } return; } sandboxInitializedFor.current = sandboxMountKey; event.currentTarget.setAttribute('data-origin-loaded', 'true'); event.currentTarget.contentWindow?.postMessage({ source: 'ORIGIN_SANDBOX_INIT', html: sandboxSrcDoc }, '*'); postArtifactTheme(); if (isPresentation) postPresentationCommand('presentation-start'); }} style={{ width: previewWidth }} className="origin-surface h-full shrink-0 rounded-2xl transition-[width] duration-200 ease-out motion-reduce:transition-none" /></div>
    : activeTab === 'preview' && isMarkdownRenderable
      ? <div data-testid="artifact-markdown-preview" className="origin-surface h-full overflow-auto rounded-2xl p-4 sm:p-6"><OriginAnswerMarkdown content={workingContent} language={language} /></div>
      : codePanel;
  const priorRevision = artifact.revisions && artifact.revisions.length >= 2 ? artifact.revisions[artifact.revisions.length - 2] : null;
  const visualDiff = priorRevision ? createArtifactVisualDiff(priorRevision.content, workingContent) : null;
  // ワークスペースはアプリヘッダー（60px）の下から開く。全面オーバーレイに
  // すると、PR-β で右寄せになったヘッダーの設定ボタン等がパネルに覆われて
  // 押せなくなる（テーマ同期など設定経由の操作がワークスペース表示中に
  // 使えなくなる）。フルスクリーン時は index.css の :fullscreen 規則で
  // top: 0 に戻る。
  return <aside ref={workspaceRef} aria-label={t.workspaceLabel} data-testid="artifact-workspace" className="origin-workspace fixed bottom-0 right-0 top-15 z-50 flex w-full flex-col border-l shadow-2xl sm:w-[72vw] sm:max-w-[760px]">
    <div className="artifact-workspace__header min-h-16 border-b border-[var(--border-default)] px-3 py-2 sm:px-4">
      <div className="artifact-workspace__title min-w-0 flex items-center gap-2"><h2 className="truncate text-base font-semibold">{artifact.title}</h2>{priorRevision && <span className="origin-muted shrink-0 text-[13px]">更新あり</span>}</div>
      <div className="artifact-workspace__controls">
        <div className="artifact-workspace__view-controls">{isRenderable && isDirectEditing && <div role="group" aria-label={t.displayMode} className="flex items-center gap-1"><button type="button" aria-label={t.showPreview} aria-pressed={activeTab === 'preview'} onClick={() => { if (!isDirectEditing || syntaxResult.valid) setActiveTab('preview'); }} className={`min-h-11 rounded-lg px-3 text-sm font-semibold ${activeTab === 'preview' ? 'origin-primary-button' : 'origin-secondary-button'}`}>{language === 'ja' ? '表示' : 'Preview'}</button><button type="button" aria-label={t.showCode} aria-pressed={activeTab === 'code'} onClick={() => setActiveTab('code')} className={`min-h-11 rounded-lg px-3 text-sm font-medium ${activeTab === 'code' ? 'origin-primary-button' : 'origin-secondary-button'}`}>{language === 'ja' ? 'コード' : 'Code'}</button></div>}</div>
        <div className="artifact-workspace__actions"><div data-testid="artifact-action-bar" role="group" aria-label="成果物の主要操作" className="flex items-center gap-1"><button type="button" data-testid="artifact-action-edit" aria-label={t.editArtifact} aria-pressed={isDirectEditing} onClick={() => { if (isDirectEditing) { commitCodeRevision(); return; } setIsDirectEditing(true); setActiveTab(isSandboxRenderable ? 'preview' : 'code'); }} className={`min-h-11 min-w-11 rounded-[var(--radius-control)] px-3 text-sm font-semibold ${isDirectEditing ? 'origin-primary-button' : 'origin-secondary-button'}`}><Pencil aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> {isDirectEditing ? t.finishEditing : language === 'ja' ? '編集' : 'Edit'}</button><button type="button" data-testid="artifact-action-save" aria-label={t.downloadArtifact} onClick={downloadArtifact} className="origin-secondary-button min-h-11 min-w-11 px-3 text-sm font-semibold"><Download aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> {language === 'ja' ? '保存' : 'Save'}</button><div className="relative"><button type="button" data-testid="artifact-action-details" aria-label="成果物の詳細操作を開く" aria-expanded={isDetailsMenuOpen} onClick={() => { setIsDetailsMenuOpen((current) => !current); setIsExportMenuOpen(false); }} className="origin-secondary-button min-h-11 min-w-11 px-3 text-sm font-semibold"><MoreHorizontal aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /></button>{isDetailsMenuOpen && <div data-testid="artifact-details-menu" role="menu" aria-label="成果物の詳細操作" className="origin-surface absolute right-0 top-12 z-50 grid max-h-[70vh] min-w-44 gap-0.5 overflow-y-auto rounded-xl border border-[var(--border-default)] p-1.5 shadow-xl">{isRenderable && !isDirectEditing && <button type="button" data-testid={activeTab === 'code' ? 'artifact-show-preview' : 'artifact-show-code'} role="menuitem" aria-label={activeTab === 'code' ? t.showPreview : t.showCode} onClick={() => { setActiveTab(activeTab === 'code' ? 'preview' : 'code'); setIsDetailsMenuOpen(false); }} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10"><CodeXml aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> {activeTab === 'code' ? (language === 'ja' ? 'プレビューに戻る' : 'Back to preview') : (language === 'ja' ? 'コードを見る' : 'View code')}</button>}{isSandboxRenderable && <div className="grid gap-1 border-b border-[var(--border-default)] pb-1.5">
  <p className="origin-muted px-3 pt-1 text-[13px] font-semibold">{language === 'ja' ? '表示サイズ' : 'Preview size'}</p>
  <button type="button" data-testid="preview-viewport-375" role="menuitem" aria-label={t.phoneViewport} aria-pressed={previewViewport === '375'} onClick={() => { setIsPresentation(false); if (!isDirectEditing || syntaxResult.valid) setActiveTab('preview'); setPreviewViewport('375'); setIsDetailsMenuOpen(false); }} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10"><Smartphone aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> 375px</button>
  <button type="button" data-testid="preview-viewport-768" role="menuitem" aria-label={t.tabletViewport} aria-pressed={previewViewport === '768'} onClick={() => { setIsPresentation(false); if (!isDirectEditing || syntaxResult.valid) setActiveTab('preview'); setPreviewViewport('768'); setIsDetailsMenuOpen(false); }} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10"><Tablet aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> 768px</button>
  <button type="button" data-testid="preview-viewport-fluid" role="menuitem" aria-label={t.fluidViewport} aria-pressed={previewViewport === 'fluid'} onClick={() => { setIsPresentation(false); if (!isDirectEditing || syntaxResult.valid) setActiveTab('preview'); setPreviewViewport('fluid'); setIsDetailsMenuOpen(false); }} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10"><Monitor aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> 100%</button>
</div>}<button type="button" data-testid="artifact-action-copy" role="menuitem" aria-label={t.copyArtifact} onClick={() => void copyText(workingContent).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 2_000); })} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10"><Copy aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> {copied ? t.copied : t.copy}</button><button type="button" data-testid="artifact-action-share" role="menuitem" aria-label={t.shareArtifact} onClick={() => { setIsDetailsMenuOpen(false); void shareArtifact(); }} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10"><Share2 aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> {shared ? language === 'ja' ? '共有済み' : 'Shared' : language === 'ja' ? '共有' : 'Share'}</button>{priorRevision && <button type="button" data-testid="artifact-visual-diff-toggle" role="menuitem" aria-label="最新と1つ前の版の変更箇所を見る" aria-pressed={isDiffInspectorOpen} onClick={() => { setIsDirectEditing(false); setIsDiffInspectorOpen((current) => !current); setIsDetailsMenuOpen(false); }} className={`min-h-11 min-w-11 rounded-[var(--radius-control)] px-3 text-left text-sm font-semibold ${isDiffInspectorOpen ? 'origin-primary-button' : 'origin-secondary-button'}`}><Search aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> {isDiffInspectorOpen ? '変更箇所を閉じる' : '変更箇所を見る'}</button>}<div className="relative"><button type="button" data-testid="artifact-action-export-menu" role="menuitem" aria-label="別の形式で保存" aria-expanded={isExportMenuOpen} onClick={() => setIsExportMenuOpen((current) => !current)} className="min-h-11 min-w-11 w-full rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10">別の形式で保存</button>{isExportMenuOpen && <div data-testid="artifact-export-menu" role="menu" aria-label="成果物の保存形式" className="grid min-w-36 gap-1 rounded-xl border border-[var(--border-default)] p-1">{([{ key: 'html', label: 'HTML' }, { key: 'svg', label: 'SVG' }, { key: 'png', label: 'PNG' }, { key: 'markdown', label: 'Markdown' }, { key: 'json', label: 'JSON' }] as const).map((option) => <button key={option.key} type="button" data-testid={`artifact-export-${option.key}`} role="menuitem" onClick={() => void downloadArtifactFormat(option.key)} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10">{option.label}</button>)}</div>}</div><button type="button" data-testid="artifact-action-bundle" role="menuitem" aria-label={language === 'ja' ? 'すべてをZIPで保存' : 'Save all as ZIP'} aria-busy={isBundling} onClick={() => void downloadArtifactBundle()} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-wait disabled:opacity-60 dark:hover:bg-white/10" disabled={isBundling}><Archive aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> {isBundling ? (language === 'ja' ? '準備中' : 'Preparing') : (language === 'ja' ? 'すべてをZIPで保存' : 'Save all as ZIP')}</button>{isSandboxRenderable && <button type="button" data-testid="presentation-mode-toggle" role="menuitem" aria-label={isPresentation ? t.exitPresentation : t.presentation} aria-pressed={isPresentation} onClick={() => { setIsDetailsMenuOpen(false); void togglePresentation(); }} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10"><Presentation aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> {isPresentation ? t.exitPresentation : t.presentation}</button>}<button type="button" role="menuitem" aria-label={isFullscreen ? t.exitFullscreenLabel : t.openFullscreen} aria-pressed={isFullscreen} onClick={() => { setIsDetailsMenuOpen(false); void toggleFullscreen(); }} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10">{isFullscreen ? t.exitFullscreen : t.fullscreen}</button>{priorRevision && <button type="button" data-testid="artifact-restore-previous" role="menuitem" aria-label="1つ前の版をこの版に戻す" onClick={restorePreviousVersion} className="min-h-11 min-w-11 rounded-lg px-3 text-left text-sm font-medium transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10"><Undo2 aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /> この版に戻す</button>}</div>}</div></div><button type="button" data-testid="artifact-close-workspace" aria-label={t.closeWorkspace} onClick={onClose} className="origin-secondary-button origin-close-button"><X aria-hidden="true" size={18} /></button></div>
      </div>
      {isPresentation && <p className="sr-only" role="status">{t.presentationKeyboardHint}</p>}{isDirectEditing && isSandboxRenderable && activeTab === 'preview' && <p data-testid="artifact-direct-touch-status" role="status" className="origin-safe-note mt-2 rounded-[var(--radius-control)] px-3 py-2 text-sm font-semibold">{language === 'ja' ? '編集モード: プレビュー上の文字をそのまま書き換えられます。ソースを直すときは「コード」を開いてください。' : 'Edit mode: rewrite text right in the preview. Open Code to fix the source.'}</p>}{isOffline && <p data-testid="artifact-offline-status" role="status" className="text-sm text-amber-600 dark:text-amber-300">オフライン中: 端末内の成果物は閲覧・編集・保存できます。</p>}{bundleError && <p role="alert" className="text-sm text-[var(--danger)]">すべての成果物をZIPで保存できませんでした。</p>}{exportError && <p role="alert" className="text-sm text-[var(--danger)]">この形式では保存できませんでした。</p>}
    </div>
    <div className="origin-code-panel relative min-h-0 flex-1 overflow-auto p-4">{artifact.creative && onArtifactRevision && <CreativeArtifactEditorV15 artifact={artifact} onRegenerated={onArtifactRevision} />}{isDiffInspectorOpen && visualDiff && priorRevision ? <ArtifactVisualDiffInspector diff={visualDiff} /> : previewFrame}{sandboxError && <div data-testid="sandbox-runtime-boundary" role="alert" className="absolute inset-6 flex flex-col justify-center rounded-2xl border border-red-400/60 bg-[var(--bg-surface)]/95 p-5 shadow-2xl backdrop-blur"><p className="p-3 my-2 bg-red-950/80 border border-red-500/50 rounded-lg text-red-200 text-sm font-mono shadow-lg relative z-50 block w-full">{t.sandboxRuntimeError}</p><p className="mt-2 break-words font-mono text-[13px]">{sandboxError}</p><p className="origin-muted mt-3 text-[13px]">{t.sandboxRuntimeDetail}</p><div className="mt-4 flex flex-wrap gap-2"><button type="button" data-testid="restore-last-known-good" disabled={!lastKnownGood} title={!lastKnownGood ? t.noLastKnownGood : undefined} onClick={restoreLastKnownGood} className="origin-primary-button min-h-11 min-w-11 px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">{t.restoreLastKnownGood}</button><button type="button" onClick={() => setSandboxError(null)} className="origin-secondary-button min-h-11 min-w-11 px-4 text-sm font-semibold">{t.close}</button></div></div>}</div>
    {isStreaming && !artifact.isComplete && onSteer && <form data-testid="artifact-live-steering" aria-label="成果物の修正を指示" onSubmit={(event) => { event.preventDefault(); const direction = steeringPrompt.trim(); if (!direction) return; setSteeringPrompt(''); onSteer(direction); }} className="safe-area-bottom origin-surface-muted shrink-0 px-3 pt-3"><label htmlFor="artifact-live-steering-input" className="mb-2 block text-sm font-semibold text-[var(--accent-primary)]">⚡ {language === 'ja' ? '修正を指示' : 'Request a change'}</label><div className="flex items-center gap-2"><input id="artifact-live-steering-input" data-testid="artifact-live-steering-input" aria-label={language === 'ja' ? '成果物の修正を指示' : 'Request changes to the artifact'} value={steeringPrompt} onChange={(event) => setSteeringPrompt(event.target.value)} onKeyDown={(event) => { if ((event.nativeEvent.isComposing || event.keyCode === 229) && event.key === 'Enter') event.preventDefault(); }} placeholder={language === 'ja' ? '例：配色を落ち着いたネイビーに' : 'Example: use a calmer navy palette'} maxLength={1200} className="origin-input min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-[var(--border-default)] bg-transparent px-3 text-base" /><button type="submit" data-testid="artifact-live-steering-submit" disabled={!steeringPrompt.trim()} className="origin-primary-button min-h-11 min-w-11 px-3 text-sm font-semibold disabled:opacity-50">{language === 'ja' ? '反映' : 'Apply'}</button></div></form>}
  </aside>;
};

export type OriginImagePanelAvailability = { disabled: boolean; reason: 'generating' | 'editing' | 'offline' | null };
export type OriginPersonalAppProps = { onOpenSettings?: (section?: 'coding') => void; onOpenAgent?: (goal?: string) => void; onComposerDraftChange?: (draft: { text: string; attachmentNames: string[] }) => void; onOpenCoding?: (goal?: string) => void; onOpenCreative?: (request?: string) => void; messages?: ConversationMessage[]; sessions?: readonly ConversationSession[]; artifacts?: readonly ArtifactBlock[]; onArchiveSession?: (messages: readonly ConversationMessage[]) => void; onRestoreSession?: (session: ConversationSession) => void; onMessagesChange?: (messages: ConversationMessage[]) => void; onArtifactsChange?: (artifacts: ArtifactBlock[]) => void; onDeleteSession?: (session: ConversationSession) => void; onRenameSession?: (session: ConversationSession, title: string) => void; resetSignal?: number; language?: OriginLanguage; designTheme?: OriginDesignTheme; embedded?: boolean; onToggleSidebar?: () => void; sidebarOpen?: boolean; onOrinWorkStateChange?: (state: OrinPanelWorkState) => void; imagePanelSignal?: number; onImagePanelAvailabilityChange?: (state: OriginImagePanelAvailability) => void; documentsSignal?: number; featureCatalogSignal?: number; chatVisible?: boolean };
export const App: React.FC<OriginPersonalAppProps> = ({ onOpenSettings, onOpenAgent, onOpenCoding, onOpenCreative, onComposerDraftChange, messages: controlledMessages, sessions = [], artifacts: controlledArtifacts, onArchiveSession, onRestoreSession, onMessagesChange, onArtifactsChange, onDeleteSession, onRenameSession, resetSignal = 0, language = 'ja', designTheme = 'minimal', embedded = false, onToggleSidebar, sidebarOpen = false, onOrinWorkStateChange, imagePanelSignal, onImagePanelAvailabilityChange, documentsSignal, featureCatalogSignal, chatVisible = true }) => {
  const t = getTranslations(language);
  const [uncontrolledMessages, setUncontrolledMessages] = useState<ConversationMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const inputTextRef = useRef('');
  useEffect(() => { inputTextRef.current = inputText; }, [inputText]);
  // Failure notices tell the user their input is preserved; make that
  // literally true by putting the failed draft back into the composer
  // (only when the composer is empty, so newer typing is never
  // overwritten). 2026-11-29 repair: the notice previously claimed
  // preservation while the composer had already been cleared.
  const restoreComposerDraft = useCallback((draft: string) => {
    if (draft.trim() && !inputTextRef.current.trim()) setInputText(draft);
  }, []);
  // JARVIS会話接続: 確認カードで本人が画面ボタンを押した依頼文だけを
  // 下書きへ入れる。自動送信はしない。既存の下書きは消さず末尾へ足す。
  useEffect(() => {
    const onIntakeDraft = (event: Event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
      if (typeof text !== 'string' || !text.trim() || text.length > 500) return;
      setInputText((current) => (current.trim() ? `${current.trimEnd()}\n\n${text}` : text));
    };
    window.addEventListener(JARVIS_INTAKE_DRAFT_EVENT, onIntakeDraft);
    return () => window.removeEventListener(JARVIS_INTAKE_DRAFT_EVENT, onIntakeDraft);
  }, []);
  // IME composition state for the main composer. While a Japanese
  // conversion is in progress, the composer geometry is frozen (the
  // auto-resize effect below is deferred until compositionend) so the
  // field the IME candidate UI is anchored to does not jump on every
  // keystroke — on iPadOS/WKWebView that per-keystroke height mutation
  // makes the conversion candidate selection lose its visible state.
  // The flag also drives the visible "converting" affordance
  // (.origin-composer--composing) so the state is readable in the app.
  const [isComposing, setIsComposing] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // Progress phases for search-grounded requests (origin-phased-sse-v1):
  // which stage the server is in, plus the already-gathered source cards
  // shown ahead of the verified answer. Display-only; reset on every send.
  const [streamPhase, setStreamPhase] = useState<'searching' | 'checking' | 'composing' | 'sources-only' | null>(null);
  const [streamSources, setStreamSources] = useState<readonly { title: string; domain: string }[]>([]);
  // 1-B（回答表示の外部比較 2026-11-26 §1）：直接経路の長い待ちへの
  // 状態表示のための経過印。読み込みが始まってから一定時間（4秒）を
  // 超えたら立て、終われば下ろす。実際に出す条件（段階表示も出典
  // ボックスも無い直接経路で、まだ本文が始まっていない）は描画側の
  // showDirectWaitStatus で絞る。
  const [loadingWaitLong, setLoadingWaitLong] = useState(false);
  useEffect(() => {
    if (!isLoading) { setLoadingWaitLong(false); return; }
    const timer = window.setTimeout(() => setLoadingWaitLong(true), 4000);
    return () => window.clearTimeout(timer);
  }, [isLoading]);
  // P1-7第2段：単一入力欄のモードチップ。＋メニュー／候補チップで
  // 付与し、遷移・パネル即開きはせず、送信時の振り分け先だけが変わる。
  // 旧 researchMode（詳しく調べる）は composerMode==='research' に吸収。
  // research は解除するまで続く現行挙動を維持し、他モードは送信受理で外れる。
  const [composerMode, setComposerMode] = useState<ComposerModeState>(null);
  // 調査の進捗表示。調査 API は一括応答のため、段階はクライアント側の
  // 経過表示（探す→出典確認→まとめる）として、常駐オリンの吹き出しに示す。
  const [researchRun, setResearchRun] = useState<{ stage: 'searching' | 'checking' | 'writing'; startedAt: number } | null>(null);
  const [researchReader, setResearchReader] = useState<{ result: ResearchReportResult; title: string } | null>(null);
  // PR-β（チャット画面再設計・オリン常駐化、2026-11-13）:
  // 画像生成のクライアント側で観測できる段階。サーバー側の設計・
  // 生成は1回の要求に含まれるため、段階は実際のコード区間に
  // 対応させる（準備＝設計／要求の実行中＝描画／応答の検証・検査
  // ＝品質確認）。文言は buildImagePhaseText が組み立てる
  // （段階ごとの要約表現のみ。依頼文は埋め込まない）。
  const [imagePhase, setImagePhase] = useState<'designing' | 'drawing' | 'checking' | null>(null);
  // 画像待ちの経過秒と自動再試行中フラグ（無言の待ち対策。
  // 段階が変わっても経過は画像処理全体で数える）。
  const [imageWaitElapsedSec, setImageWaitElapsedSec] = useState(0);
  const [imageRetrying, setImageRetrying] = useState(false);
  // 簡略化して再生成中である事実の表示用（終了時に必ず戻す）。
  const [imageRetrySimplified, setImageRetrySimplified] = useState(false);
  const imageActive = imagePhase !== null;
  useEffect(() => {
    if (!imageActive) { setImageWaitElapsedSec(0); return; }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setImageWaitElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [imageActive]);
  // オリンのプロフィールカードの開閉と、タップ時の一回性の
  // 「喜ぶ」動きの合図。
  const [workSheetOpen, setWorkSheetOpen] = useState(false);
  // サイドバーの「できること」入口からのタブ指定（外部監査⑥、
  // 2026-12-07）。信号が増えるたびにパネルを「できること」タブ
  // で開く。タブの適用は OrinPanel 側が key で一度だけ行う。
  const [panelTabRequest, setPanelTabRequest] = useState<{ tab: 'work' | 'features'; key: number } | null>(null);
  const [orinJoySignal, setOrinJoySignal] = useState(0);
  // このセッションで直近に完了した作業（カードの「完了」表示用）。
  const [lastCompletedWork, setLastCompletedWork] = useState<{ label: string; at: number } | null>(null);
  // 完了直後だけヘッダーのオリンに出す一回性の「done」の合図。
  const [headerDoneCue, setHeaderDoneCue] = useState(false);
  // エージェント画面が共有ストアへ書く作業要約（実行中の表示用）。
  const agentActivity = useSyncExternalStore(subscribeAgentActivity, getAgentActivitySnapshot, getAgentActivitySnapshot);
  const wasLoadingRef = useRef(false);
  useEffect(() => {
    const wasLoading = wasLoadingRef.current;
    wasLoadingRef.current = isLoading;
    if (!wasLoading || isLoading) return;
    // 送信が終わった瞬間：最後のアシスタントメッセージが正常な
    // 成果なら「直近の完了作業」として記録し、ヘッダーのオリンに
    // 短い完了の合図を出す。確認質問（画像の要件確認）待ちの間は
    // 完了として記録しない。
    if (pendingImageRequestRef.current !== null) return;
    const lastAssistant = [...messagesRef.current].reverse().find((message) => message.role === 'assistant');
    if (!lastAssistant || lastAssistant.deliveryState === 'error') return;
    const label = lastAssistant.image
      ? (language === 'ja' ? '画像の生成' : 'Image creation')
      : lastAssistant.research
        ? (language === 'ja' ? '調べものの回答' : 'Research answer')
        : (language === 'ja' ? '質問への回答' : 'Answer to your question');
    setLastCompletedWork({ label, at: Date.now() });
    setHeaderDoneCue(true);
    const timer = window.setTimeout(() => setHeaderDoneCue(false), 2600);
    return () => window.clearTimeout(timer);
  }, [isLoading, language]);
  const isOffline = useIsOffline();
  // Ref twin of isOffline for the send pipeline: handleSend can be invoked
  // from the queue drain in the same tick as an online/offline transition,
  // before the render that carries the new state has committed, so the
  // gate that decides "start a send vs. hold it in the outbox" reads this
  // ref (kept in sync by the listener effect below) instead of the state.
  const isOfflineRef = useRef(typeof navigator !== 'undefined' && !navigator.onLine);
  const [activeArtifact, setActiveArtifact] = useState<ArtifactBlock | null>(null);
  const [uncontrolledArtifacts, setUncontrolledArtifacts] = useState<ArtifactBlock[]>([]);
  const [isWorkspaceOpen, setIsWorkspaceOpen] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachmentError, setAttachmentError] = useState('');
  const [isAttaching, setIsAttaching] = useState(false);
  const [isSafeWaiting, setIsSafeWaiting] = useState(false);
  // The most recent chat request that failed with a user-recoverable error
  // (rate limit, busy, transport, generic). Drives the inline retry button;
  // only set for sends without attachments, whose content is baked into the
  // history entry and could not be reconstructed faithfully on a retry.
  const [failedChatRequest, setFailedChatRequest] = useState<{ text: string; displayContent?: string; refinementOfPreviousAnswer?: boolean } | null>(null);
  const [queuedRequests, setQueuedRequests] = useState<QueuedChatRequest[]>([]);
  const [queueNotice, setQueueNotice] = useState('');
  // 資料テンプレートを入れられなかったとき（入力欄に下書きがある）の
  // 通知用。無言で何も起きないと「資料ボタンが無反応」に見えるため、
  // 下書きを残したことを表示し、後ろへ追加する選択肢を出す。
  const [documentsPendingDraft, setDocumentsPendingDraft] = useState<string | null>(null);
  // 書きかけがある状態で候補チップを押したとき、即送信・無警告上書きを
  // せず、置き換える／残す／追記するの確認を出す（UI/UX P0是正）。
  const [pendingStarterChip, setPendingStarterChip] = useState<{ prompt: string; mode: ComposerModeState } | null>(null);
  const queuedRequestsRef = useRef<QueuedChatRequest[]>([]);
  // Ids of queue entries that are also persisted in the durable outbox
  // (saved while offline, not yet handed to the send pipeline). Membership
  // is what makes every queue-removal path also remove the stored copy, so
  // an entry can never be sent twice or resurrect after deletion.
  const outboxEntryIdsRef = useRef<Set<string>>(new Set());
  const queueSequenceRef = useRef(0);
  const messageSequenceRef = useRef(0);
  const isLoadingRef = useRef(isLoading);
  const committedLoadingRef = useRef(isLoading);
  const idleWaitersRef = useRef<Array<() => void>>([]);
  const queueDrainPendingRef = useRef(false);
  const handleSendRef = useRef<((textToSend?: string, interruptCurrent?: boolean, attachmentSnapshot?: Attachment[], researchOverride?: boolean, displayContent?: string, refinementOfPreviousAnswer?: boolean, reuseExistingUserTurn?: boolean, voiceConversationTurn?: boolean) => Promise<void>) | null>(null);
  const [isImageGenerationPanelOpen, setIsImageGenerationPanelOpen] = useState(false);
  // 画像パネルの下書きはチャット側で保持する（UI/UX P0）：パネルを
  // 閉じて開き直しても消えず、ホーム文は無条件に引き継ぐ。両方に
  // 違う文があるときだけ、上書き確認をパネル内に出す。
  const [imagePanelPrompt, setImagePanelPrompt] = useState('');
  const [imagePanelPendingPrompt, setImagePanelPendingPrompt] = useState<string | null>(null);
  // 入力引き継ぎ無条件化（UI/UX P0）：どの入口からでも、現在の
  // 入力文と添付名をそのまま行き先へ運ぶ。判定（直接依頼かどうか）
  // には依存しない。行き先に別の下書きがある場合の上書き確認は
  // シェル側（resolveInputHandoff）で行う。
  const draftForHandoff = () => withAttachmentNames(inputText, attachments.map((attachment) => attachment.name), language === 'en' ? 'en' : 'ja');
  const openAgentWithDraft = onOpenAgent ? () => onOpenAgent(draftForHandoff()) : undefined;
  const openCodingWithDraft = onOpenCoding ? (goal?: string) => onOpenCoding(goal ?? draftForHandoff()) : undefined;
  const openCreativeWithDraft = onOpenCreative ? (request?: string) => onOpenCreative(request ?? draftForHandoff()) : undefined;
  const openImagePanelWithDraft = (incomingText: string = inputText) => {
    const decision = resolveInputHandoff(imagePanelPrompt, incomingText);
    if (decision.action === 'fill') { setImagePanelPrompt(decision.value); setImagePanelPendingPrompt(null); }
    else if (decision.action === 'confirm-overwrite') setImagePanelPendingPrompt(decision.incoming);
    else setImagePanelPendingPrompt(null);
    setIsImageGenerationPanelOpen(true);
  };
  // サイドバー（シェル側）からの遷移でも引き継げるよう、現在の
  // 下書きをシェルへ知らせる。保存はしない（メモリ上のみ）。
  useEffect(() => {
    onComposerDraftChange?.({ text: inputText, attachmentNames: attachments.map((attachment) => attachment.name) });
  }, [inputText, attachments, onComposerDraftChange]);
  const [motionImage, setMotionImage] = useState<{ url: string; downloadName: string } | null>(null);
  // 拡大表示中の生成画像（Q7-07）。URL だけを持ち、閉じたら捨てる。
  const [expandedImage, setExpandedImage] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [imageEditTarget, setImageEditTarget] = useState<{ assetId: string; shortSha: string } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  // 画像自動再試行ゲート（停止3経路から stop() で無効化する）。
  const imageRetryGateRef = useRef<OriginImageRetryGate | null>(null);
  const rasterObjectUrls = useRef(new Set<string>());
  const rasterHydratingIds = useRef(new Set<string>());
  const rasterSessionBlobs = useRef(new Map<string, Blob>());
  const pendingImageRequestRef = useRef<PendingImageRequest | null>(null);
  // DR-P12 (Q16-03): the draft the latest failure restored into the
  // composer, so an unchanged re-send can reuse the failed turn.
  const restoredFailureDraftRef = useRef<string | null>(null);
  const observedResetSignal = useRef(resetSignal);
  const observedImagePanelSignal = useRef(imagePanelSignal);
  const observedFeatureCatalogSignal = useRef(featureCatalogSignal);
  const messages = controlledMessages ?? uncontrolledMessages;
  const artifacts = controlledArtifacts ?? uncontrolledArtifacts;
  const messagesRef = useRef(messages);
  const committedMessagesRef = useRef(messages);
  const attachmentBytes = attachments.reduce((total, attachment) => total + attachment.bytes, 0);
  useEffect(() => {
    // updateMessages advances messagesRef synchronously, ahead of the render
    // that commits the same array. Copying this render's array into the ref
    // unconditionally would rewind the ref whenever a newer updateMessages
    // call landed between that render and this effect — silently discarding
    // the newer update (a drained chat response whose content never renders).
    // Sync from the render only when the ref still holds exactly the
    // previously committed array, i.e. nothing advanced it meanwhile; that
    // preserves the controlled-prop sync this effect exists for.
    if (messagesRef.current === committedMessagesRef.current) {
      messagesRef.current = messages;
    }
    committedMessagesRef.current = messages;
  }, [messages]);
  // 確定文の再生表示（段階2）：状態の content は全文のまま、描画だけを
  // 絞るための「いま何書記素まで見せているか」。再生が終われば null に
  // 戻り、全文がそのまま描かれる。対象メッセージが会話から消えたら
  // （履歴の切替・新規会話）再生は取り消す。
  const answerReplayRef = useRef<OriginAnswerReplay | null>(null);
  const answerReplayTargetRef = useRef<string | null>(null);
  const [answerReplayView, setAnswerReplayView] = useState<{ messageId: string; revealed: number } | null>(null);
  const getAnswerReplayPlayer = (): OriginAnswerReplay => {
    if (!answerReplayRef.current) {
      answerReplayRef.current = createOriginAnswerReplay(
        (count) => {
          const target = answerReplayTargetRef.current;
          if (target) setAnswerReplayView({ messageId: target, revealed: count });
        },
        () => setAnswerReplayView(null),
      );
    }
    return answerReplayRef.current;
  };
  const finishAnswerReplay = () => { answerReplayRef.current?.finish(); };
  const cancelAnswerReplay = () => {
    answerReplayRef.current?.cancel();
    answerReplayTargetRef.current = null;
    setAnswerReplayView(null);
  };
  useEffect(() => () => { answerReplayRef.current?.cancel(); }, []);
  useEffect(() => {
    if (answerReplayView && !messages.some((message) => message.id === answerReplayView.messageId)) {
      cancelAnswerReplay();
    }
    // cancelAnswerReplay は毎レンダー再生成される素の関数で、依存に
    // 入れるとループするため意図的に外す。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, answerReplayView]);
  // 会話の自動スクロール（デザイン評価 第1回・第3回、2026-11-17）：
  // 生成中から完了まで、読み手が最下部付近にいるときだけ末尾へ追随
  // する。完了時に「回答を調整」のピルなどが新たに描画されて本文が
  // 伸びても、入力欄の裏に隠れず最後まで見えるようにするためのもの。
  // 読み手が上へスクロールした場合は追随を止めて邪魔をしない。
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatLogRef = useRef<HTMLDivElement | null>(null);
  const followChatBottomRef = useRef(true);
  // オリンのドック状態（オーナー指示 2026-12-10「下にスクロール
  // したら一緒に動いてください」）：会話を下へ読み進めたあとも
  // オリンが小さくなって上部に付いてくる。状態の実体は ref に
  // 持ち、変わったときだけ state を更新して再描画を抑える。
  // 判定にはヒステリシスを持たせる（付け外しの境界で縮小・
  // 拡大が小刻みに切り替わらないように）。
  const orinDockedRef = useRef(false);
  const [orinDocked, setOrinDocked] = useState(false);
  // オリンのスクロール連動（自動縮小・スクロール中フェード）は
  // P4 改訂（2026-11-23）で廃止した：プレゼンスが通常フロー内の
  // 行になり、本文が円盤の下を通らなくなったため、スクロール
  // 状態をプレゼンスへ渡す必要が無くなった。ここに残るのは
  // 末尾追随の判定（followChatBottomRef）だけ。
  // 追随処理が自分で置いたスクロール位置（設定直後の読み戻し）。
  // スクロールイベントは非同期に届くため、短い内容の最下部に
  // いた時点で発生したイベントが、本文が伸びた後に配送される
  // ことがある。その場合、最下部からの見かけの距離は大きく
  // 開くが、読み手は動いていない。自分が置いた位置から動いて
  // いないイベントでは追随を落とさない（K-16 残件、2026-11-24：
  // 負荷の高い E2E 全体実行で、追随が先頭のまま止まり調整ピル
  // が文書末尾に残る事象の対策）。読み手が実際に上へスクロール
  // した場合は位置が変わるため、従来どおり追随は落ちる。
  const followScrollTopRef = useRef<number | null>(null);
  const scrollChatToBottom = useCallback(() => {
    const scroller = chatScrollRef.current;
    if (!scroller) return;
    // UI/UX re-inspection fix (2026-12-26, candidate 1): the home
    // screen (no messages) never auto-scrolls to the bottom. On
    // short viewports the home content now exceeds the scroller and
    // scrolls instead of compressing the heading away; the old
    // bottom-follow would immediately hide the heading above the
    // fold again (measured scrollTop 113 at 390x480 with a mode
    // attached). Conversation follow is unchanged: sending the
    // first message unmounts the home layout before this runs.
    if (scroller.querySelector('.origin-home-layout')) return;
    scroller.scrollTop = scroller.scrollHeight;
    followScrollTopRef.current = scroller.scrollTop;
  }, []);
  const handleChatScroll = useCallback(() => {
    const scroller = chatScrollRef.current;
    if (!scroller) return;
    // ドック判定：少しでも下へスクロールしたらドックし、最上部
    // （2px 未満）へ戻ったら解く。大きな行のまま留まると、
    // スクロールした本文が透明な行の下を通って文字が隠れる
    // ため、ドックは早めに切り替える（帯は不透明で、本文は
    // 帯の下を流れる）。
    const nextDocked = orinDockedRef.current ? scroller.scrollTop >= 2 : scroller.scrollTop > 4;
    if (nextDocked !== orinDockedRef.current) {
      orinDockedRef.current = nextDocked;
      setOrinDocked(nextDocked);
    }
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120) {
      followChatBottomRef.current = true;
      return;
    }
    if (followScrollTopRef.current !== null && scroller.scrollTop === followScrollTopRef.current) return;
    followChatBottomRef.current = false;
  }, []);
  useEffect(() => {
    // 自分が送った直後は常に末尾へ追随する。
    if (messages.at(-1)?.role === 'user') followChatBottomRef.current = true;
    if (followChatBottomRef.current) scrollChatToBottom();
  }, [messages, isLoading, scrollChatToBottom]);
  useEffect(() => {
    // 画像の読み込みなどで本文の高さが後から変わった場合も追随する。
    // あわせてスクローラ自体の高さも観測する：下の入力欄が伸縮すると
    // スクローラの表示領域が変わり、本文の高さが同じでも見える最下部
    // がずれるため（P5、2026-11-24）。
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { if (followChatBottomRef.current) scrollChatToBottom(); });
    const log = chatLogRef.current;
    if (log) observer.observe(log);
    const scroller = chatScrollRef.current;
    if (scroller) observer.observe(scroller);
    return () => observer.disconnect();
  }, [messages.length === 0, scrollChatToBottom]);
  // 完了時の寄せ直し（P5、2026-11-24、週次品質検査の欠陥#5）：
  // 生成の完了と逐次表示（リプレイ）の完了の直後は、操作行・
  // 読み上げボタンの出現や画像・フォントの遅延レイアウトで本文が
  // なお伸びる。既存の追随（メッセージ変化と ResizeObserver）は
  // 伸びのタイミングを取りこぼすと最下部まで届かず、操作行が
  // 入力欄の裏に半分隠れたままになることがあった。完了の瞬間に
  // 追随中なら、即時＋次フレーム＋少し後の3回、最下部へ寄せ直す。
  // 途中で読み手が上へスクロールすれば追随が落ち、以降の寄せは
  // 止まる（邪魔をしない従来の配慮は維持）。
  const scrollSettlePrevRef = useRef<{ loading: boolean; replaying: boolean }>({ loading: false, replaying: false });
  useEffect(() => {
    const prev = scrollSettlePrevRef.current;
    const replaying = answerReplayView !== null;
    scrollSettlePrevRef.current = { loading: isLoading, replaying };
    const completed = (prev.loading && !isLoading) || (prev.replaying && !replaying);
    if (!completed || !followChatBottomRef.current) return;
    scrollChatToBottom();
    const frame = window.requestAnimationFrame(() => { if (followChatBottomRef.current) scrollChatToBottom(); });
    const timer = window.setTimeout(() => { if (followChatBottomRef.current) scrollChatToBottom(); }, 300);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [isLoading, answerReplayView, scrollChatToBottom]);
  useEffect(() => {
    // Same guard as messagesRef: handleSend maintains isLoadingRef
    // synchronously at the exact start/settle points, so this effect must
    // not rewind it with a stale render value (e.g. flipping it back to
    // false while a drained request is already in flight).
    if (isLoadingRef.current === committedLoadingRef.current) {
      isLoadingRef.current = isLoading;
    }
    committedLoadingRef.current = isLoading;
    if (!isLoading && idleWaitersRef.current.length) {
      const waiters = idleWaitersRef.current.splice(0, idleWaitersRef.current.length);
      waiters.forEach((resolve) => resolve());
    }
  }, [isLoading]);
  useEffect(() => () => {
    for (const url of rasterObjectUrls.current) URL.revokeObjectURL(url);
    rasterObjectUrls.current.clear();
  }, []);
  useEffect(() => {
    const missing = messages
      .filter((message) => message.image?.assetId && !message.image.url)
      .map((message) => message.image!)
      .filter((image) => !rasterHydratingIds.current.has(image.assetId));
    if (!missing.length) return;
    let cancelled = false;
    for (const image of missing) {
      rasterHydratingIds.current.add(image.assetId);
      void loadRasterAssetV15(image.assetId).then((result) => {
        rasterHydratingIds.current.delete(image.assetId);
        if (cancelled || result.status !== 'ready' || !result.entry) return;
        const url = URL.createObjectURL(result.entry.blob);
        rasterObjectUrls.current.add(url);
        updateMessages((current) => current.map((message) =>
          message.image?.assetId === image.assetId && !message.image.url
            ? { ...message, image: { ...message.image, url } }
            : message));
      });
    }
    return () => { cancelled = true; };
  }, [messages]);
  useEffect(() => { isOfflineRef.current = isOffline; }, [isOffline]);
  const updateQueue = (updater: (current: QueuedChatRequest[]) => QueuedChatRequest[]) => { const next = updater(queuedRequestsRef.current); queuedRequestsRef.current = next; setQueuedRequests(next); return next; };
  // Removes the durable outbox copy of a queue entry, if it has one. Called
  // from every path that takes an entry out of the queue (drain, send-now,
  // chip removal) so the stored copy and the visible chip never diverge.
  const forgetOutboxEntry = (id: string) => { if (outboxEntryIdsRef.current.delete(id)) void removeOriginOutboxEntry(id); };
  const discardOutbox = () => { outboxEntryIdsRef.current.clear(); void clearOriginOutbox(); };
  // Message ids key the per-message updates (streamed content, verified
  // delivery state), so they must stay unique even when two sends land in
  // the same millisecond — e.g. queued requests drained back to back. A bare
  // `a-${Date.now()}` id collides in that case, and every id-targeted update
  // then writes the newest response into all messages sharing the id.
  const nextMessageId = (prefix: 'u' | 'a') => `${prefix}-${Date.now()}-${(messageSequenceRef.current += 1)}`;
  const waitUntilChatIdle = () => (isLoadingRef.current
    ? new Promise<void>((resolve) => { idleWaitersRef.current.push(resolve); })
    : Promise.resolve());
  // Sends the head of the send queue once the current response has fully
  // settled. handleSend's finally block schedules this again after each
  // drained request, so the queue empties strictly one request at a time in
  // FIFO order. The drain keys off isLoadingRef, which handleSend maintains
  // synchronously at the exact start/settle points, so draining proceeds as a
  // microtask chain from the state transition itself instead of waiting for a
  // React commit + effect round trip per queued request; waitUntilChatIdle
  // remains as the safety net for a drain scheduled while a request that
  // started outside the finally path is still in flight. A drained request
  // that never starts generating (offline, privacy rejection, workspace
  // handoff) stops the chain on purpose: the remaining chips stay visible for
  // manual send or removal.
  const scheduleQueueDrain = () => {
    if (queueDrainPendingRef.current) return;
    queueDrainPendingRef.current = true;
    void (async () => {
      await waitUntilChatIdle();
      queueDrainPendingRef.current = false;
      if (isLoadingRef.current) return;
      const head = queuedRequestsRef.current[0];
      if (!head) return;
      updateQueue((current) => current.filter((item) => item.id !== head.id));
      // The send pipeline owns the request from here: drop its outbox copy
      // before sending so a later restore can never send it a second time.
      forgetOutboxEntry(head.id);
      const send = handleSendRef.current;
      if (send) {
        // Restore the image intent this queued request carried (e.g. a
        // raster clarification answer) so handleSend re-enters the image
        // path with the original request instead of treating the answer as
        // plain chat. Only when no newer intent is armed: the newest user
        // action wins and the carried one is superseded.
        if (head.imageRequest && pendingImageRequestRef.current === null) {
          pendingImageRequestRef.current = head.imageRequest;
        }
        void send(head.text, false, head.attachments, head.research ?? false, head.displayContent, head.refinementOfPreviousAnswer);
      }
    })();
  };
  // A conversation reset also discards any queued sends and the loading
  // ref: a queued request belongs to the conversation it was queued in and
  // must never drain into the fresh one. resetConversation itself predates
  // the queue, so the queue side of a reset lives in this wrapper and in
  // the resetSignal effect below. (The header's new-conversation button
  // was removed in PR-D; new conversations start from the sidebar, which
  // drives the resetSignal path. The wrapper stays as the composed reset.)
  const resetConversationWithQueue = () => { resetConversation(); isLoadingRef.current = false; updateQueue(() => []); setQueueNotice(''); discardOutbox(); };
  const queueResetSignalRef = useRef(resetSignal);
  useEffect(() => {
    if (queueResetSignalRef.current === resetSignal) return;
    queueResetSignalRef.current = resetSignal;
    isLoadingRef.current = false;
    updateQueue(() => []);
    setQueueNotice('');
    discardOutbox();
  }, [resetSignal]);
  // Restore requests that were saved to the durable outbox while offline in
  // a previous session (or before an app restart). They rejoin the visible
  // send queue under their original ids, and the normal drain sends them
  // once the chat is idle and the connection is back. Restoration is
  // idempotent, so a remount never duplicates an entry.
  useEffect(() => {
    let active = true;
    void loadOriginOutbox().then((entries) => {
      if (!active || !entries.length) return;
      const known = new Set(queuedRequestsRef.current.map((item) => item.id));
      const fresh = entries.filter((entry) => !known.has(entry.id));
      if (!fresh.length) return;
      fresh.forEach((entry) => outboxEntryIdsRef.current.add(entry.id));
      updateQueue((current) => [...current, ...fresh.map((entry) => ({ id: entry.id, text: entry.text, attachments: [] as Attachment[] }))]);
      if (!isOfflineRef.current) scheduleQueueDrain();
    }).catch(() => { /* The outbox is a safety net; failing to read it must not block chat. */ });
    return () => { active = false; };
    // Mount-only restore; queue helpers are stable component-scope closures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Returning online (or bringing the tab back to the foreground) is the
  // outbox's flush trigger. The drain itself decides whether a send can
  // start right now and stops on its own when it cannot.
  useEffect(() => {
    const flush = () => { if (!isOfflineRef.current) scheduleQueueDrain(); };
    const onVisibility = () => { if (document.visibilityState === 'visible') flush(); };
    window.addEventListener('online', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => { window.removeEventListener('online', flush); document.removeEventListener('visibilitychange', onVisibility); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 疎通確認でオフラインが解除された場合（navigator が false のままの
  // 誤判定を含む）も送信待ちを流す。
  useEffect(() => {
    if (!isOffline) scheduleQueueDrain();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOffline]);
  const updateMessages = (updater: (current: ConversationMessage[]) => ConversationMessage[]) => { const next = updater(messagesRef.current); messagesRef.current = next; setUncontrolledMessages(next); onMessagesChange?.(next); return next; };
  const updateArtifacts = (updater: (current: ArtifactBlock[]) => ArtifactBlock[]) => { const next = updater([...artifacts]); setUncontrolledArtifacts(next); onArtifactsChange?.(next); return next; };
  const resetConversation = () => { onArchiveSession?.(messagesRef.current); voiceSpeech.stop(); cancelAnswerReplay(); imageRetryGateRef.current?.stop(); abortRef.current?.abort(); abortRef.current = null; pendingImageRequestRef.current = null; restoredFailureDraftRef.current = null; rasterSessionBlobs.current.clear(); setIsImageGenerationPanelOpen(false); setMotionImage(null); setExpandedImage(null); setImageEditTarget(null); setComposerMode(null); setResearchRun(null); setResearchReader(null); setIsLoading(false); setInputText(''); setAttachments([]); setAttachmentError(''); setIsSafeWaiting(false); setFailedChatRequest(null); setActiveArtifact(null); setIsWorkspaceOpen(false); setImagePhase(null); setImageRetrying(false); setImageRetrySimplified(false); setWorkSheetOpen(false); setLastCompletedWork(null); updateMessages(() => []); };
  useEffect(() => { if (observedResetSignal.current === resetSignal) return; observedResetSignal.current = resetSignal; resetConversation(); }, [resetSignal]);
  // サイドバーの画像項目（シェル側）からの「開く」要求は、resetSignal と
  // 同じ「信号を変えて反応させる」型で受ける（デザイン是正バッチ6、
  // 仕様B）。この画面は他画面でも hidden でマウントされ続けているため、
  // チャットへ遷移した直後の要求もそのまま処理できる。
  useEffect(() => { if (observedImagePanelSignal.current === imagePanelSignal) return; observedImagePanelSignal.current = imagePanelSignal; openImagePanelWithDraft(); }, [imagePanelSignal]);
  useEffect(() => { if (observedFeatureCatalogSignal.current === featureCatalogSignal) return; observedFeatureCatalogSignal.current = featureCatalogSignal; setWorkSheetOpen(true); setPanelTabRequest({ tab: 'features', key: featureCatalogSignal ?? 0 }); }, [featureCatalogSignal]);
  // Auto-resize the composer to fit its content. Deferred while an
  // IME composition is in progress: mutating the textarea height on
  // every composition keystroke disturbs the IME candidate UI that is
  // anchored to this field (iPadOS/WKWebView). The effect re-runs when
  // isComposing flips back to false at compositionend and applies the
  // final height then.
  // 自動リサイズ（44〜176px、IME変換中は固定）は OriginComposer が担う（P1-7第1段）。
  const attachFiles = async (fileList?: FileList | File[]) => {
    if (!fileList?.length) return;
    if (imageEditTarget) {
      setAttachmentError(language === 'en'
        ? 'Image edit mode uses only the original image you selected. Exit image edit mode before attaching another file.'
        : '画像編集モードでは、選んだ元の画像だけを使います。別のファイルを添付するときは、先に画像編集モードをやめてください。');
      setIsSafeWaiting(false);
      return;
    }
    setAttachmentError('');
    setIsSafeWaiting(false);
    // Attachment status (external audit, 2026-12-11): reading is
    // asynchronous but nothing showed it, and a failure did not
    // say which file failed (only the last reason survived).
    // Show a loading status while reading, and name every file
    // that could not be attached so a partial success is clear:
    // the chips show what attached, the alert names what did not.
    setIsAttaching(true);
    const loaded: Attachment[] = [];
    const failures: string[] = [];
    const nameSeparator = language === 'ja' ? '：' : ': ';
    let totalBytes = attachmentBytes;
    try {
      for (const file of Array.from(fileList)) {
        if (file.size > MAX_ATTACHMENT_BYTES) { failures.push(`${file.name}${nameSeparator}${t.attachmentTooLarge}`); continue; }
        if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) { failures.push(`${file.name}${nameSeparator}${t.attachmentTotalTooLarge}`); continue; }
        try { const attachment = await readAttachment(file); loaded.push(attachment); totalBytes += file.size; }
        catch (error) { const code = error instanceof Error ? error.message : ''; failures.push(`${file.name}${nameSeparator}${code === 'unsupported' ? t.unsupportedAttachment : t.attachmentReadError}`); }
      }
    } finally {
      setIsAttaching(false);
    }
    if (loaded.length) setAttachments((current) => [...current, ...loaded]);
    if (failures.length) setAttachmentError(failures.join(' '));
  };
  const handleDrop = (event: React.DragEvent<HTMLElement>) => { event.preventDefault(); setIsDragging(false); void attachFiles(event.dataTransfer.files); };
  const handleSend = async (textToSend?: string, interruptCurrent = false, attachmentSnapshot?: Attachment[], researchOverride?: boolean, displayContent?: string, refinementOfPreviousAnswer?: boolean, reuseExistingUserTurn = false, voiceConversationTurn = false) => {
    // 新しい送信が始まったら、再生中の前の回答は即時に全文表示へ倒す。
    finishAnswerReplay();
    const text = textToSend !== undefined ? textToSend : inputText;
    const sendAttachments = attachmentSnapshot ?? attachments;
    const preservesComposer = attachmentSnapshot !== undefined;
    if (!text.trim() && !sendAttachments.length) return;
    // JARVISガイド接続（限定フラグ内のみ）: 場所案内等はサーバーへ送らず
    // 同一画面のガイドへ渡す。従来はメイン入力からつながらず汎用エラーだった。
    if (jarvisUnifiedEnabled() && sendAttachments.length === 0 && !refinementOfPreviousAnswer && isJarvisGuideRequest(text)) {
      if (textToSend === undefined && attachmentSnapshot === undefined) { setInputText(''); setAttachments([]); }
      dispatchJarvisGuideRequest(text.trim());
      return;
    }
    // 通常質問では、開いたままのJARVISシートが回答を覆わないよう小さくする
    // （2026-12-23本番実測: 回答は出ていたがパネルの下で見えなかった）。
    if (jarvisUnifiedEnabled()) dispatchJarvisMinimize();
    // 資料テンプレートの空欄送信ガード（プレビュー残課題
    // 2026-12-16）：テーマが空のまま送ると、作る内容が無い依頼が
    // 生成経路へ入り、汎用エラーと再試行の繰り返しになっていた。
    // 会話にも履歴にも入れず、入力欄に残したまま記入を促す。
    const documentsTheme = text.match(/^(?:テーマ：|Theme: )(.*)$/m);
    if (documentsTheme && !documentsTheme[1].trim()
      && /企画資料を作成し、PPTXファイルで渡してください|Create a proposal document and hand it over as a PPTX file/.test(text)) {
      setAttachmentError(language === 'en'
        ? 'Please fill in the theme first — the document cannot be made without it. The other fields can stay blank.'
        : 'まず「テーマ：」の後に、作りたい資料のテーマを入れてください。ほかの項目は空欄でも大丈夫です。');
      setIsSafeWaiting(false);
      if (!inputTextRef.current.trim()) setInputText(text);
      window.requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.focus();
        const marker = text.includes('テーマ：') ? 'テーマ：' : 'Theme: ';
        const cursor = text.indexOf(marker) + marker.length;
        textarea.setSelectionRange(cursor, cursor);
      });
      return;
    }
    // この送信が「詳しく調べる」モードの調査かどうか。画面からの送信は
    // 現在のモードで決まり、キューから排出される送信は積まれた時点の
    // モードを researchOverride で再現する（排出側は必ず真偽を渡す）。
    // 方向修正（割り込み）と添付ファイル付きの送信は調査にしない。
    // 画像パネルや画像編集の明示的なインテントがある送信も調査にせず、
    // そちらを優先する（インテントはこの後の処理で一度だけ消費される）。
    // 調整ピル由来の送信（refinementOfPreviousAnswer）は、機械生成の
    // 指示文を本文に持つため、本文テキストによる経路分類（調査・
    // コード画面・作る画面・画像生成）には一切掛けない（K-04）。
    // サーバー側も同じ印でテキスト分類を除外する（P1 対策2）。
    const researchRequested = !interruptCurrent
      && sendAttachments.length === 0
      && !imageEditTarget
      && pendingImageRequestRef.current === null
      && !refinementOfPreviousAnswer
      && (researchOverride ?? composerMode === 'research');
    // The in-flight gate reads the ref, not the render-closure state: the ref
    // is updated synchronously where generation starts and settles, so a
    // queued request drained from the finally block is never mistaken for a
    // new interrupt (and never re-queued) just because React has not yet
    // committed the isLoading=false render.
    if (isLoadingRef.current && !interruptCurrent) {
      // Carry any pending image intent with the queued request instead of
      // dropping it: this send may be the answer to a raster clarification
      // question, and losing the intent here would silently turn that
      // answer into an ordinary chat message once the queue drains.
      const queuedImageRequest = pendingImageRequestRef.current;
      pendingImageRequestRef.current = null;
      // Do not stop or drop the in-flight response: hold this request in the
      // send queue with a snapshot of the current attachments. It is sent via
      // handleSend once the current response completes naturally.
      const nextQueue = updateQueue((current) => [...current, { id: `q-${Date.now()}-${(queueSequenceRef.current += 1)}`, text, attachments: [...sendAttachments], research: researchRequested, ...(queuedImageRequest ? { imageRequest: queuedImageRequest } : {}), ...(displayContent ? { displayContent } : {}), ...(refinementOfPreviousAnswer ? { refinementOfPreviousAnswer: true } : {}) }]);
      if (textToSend === undefined && attachmentSnapshot === undefined) { setInputText(''); setAttachments([]); }
      setQueueNotice(t.queueAcceptedNotice.replace('{count}', String(nextQueue.length)));
      return;
    }
    if (isOfflineRef.current) {
      // Same carry as the in-flight queue gate above: an offline
      // clarification answer joins the send queue (via the durable outbox)
      // and must keep its image intent for when the queue drains after
      // reconnecting. The durable outbox copy itself stays text-only, so
      // the intent survives on the in-session queue item only.
      const queuedImageRequest = pendingImageRequestRef.current;
      pendingImageRequestRef.current = null;
      if (researchRequested) {
        // 調査はオンライン専用。オフラインの送信を通常チャットとして
        // アウトボックスに保存し、後で別物として送ることはしない。
        setAttachmentError(language === 'en'
          ? 'Research needs a connection. Reconnect, then send again while Research mode is on.'
          : 'オフラインでは調査できません。接続が戻ってから、詳しく調べるモードのまま送り直してください。');
        return;
      }
      if (!interruptCurrent && sendAttachments.length === 0) {
        // An offline send never reaches the send pipeline, so without a
        // durable record the request would vanish with the composer on app
        // restart. Hold it in the persisted outbox instead: it joins the
        // visible send queue now (same chips as an in-session queue entry)
        // and the existing drain sends it once the connection is back and
        // the chat is idle. Sends with attachments keep the previous
        // behaviour — the same text-only boundary the manual chat retry
        // already uses, since attachments cannot be reconstructed
        // faithfully from a stored copy.
        const entry: OriginOutboxEntry = { id: `q-${Date.now()}-${(queueSequenceRef.current += 1)}`, text, createdAt: Date.now() };
        outboxEntryIdsRef.current.add(entry.id);
        void saveOriginOutboxEntry(entry);
        const nextQueue = updateQueue((current) => [...current, { id: entry.id, text, attachments: [], ...(queuedImageRequest ? { imageRequest: queuedImageRequest } : {}), ...(displayContent ? { displayContent } : {}), ...(refinementOfPreviousAnswer ? { refinementOfPreviousAnswer: true } : {}) }]);
        if (textToSend === undefined && attachmentSnapshot === undefined) { setInputText(''); setAttachments([]); }
        setQueueNotice(t.queueOfflineNotice.replace('{count}', String(nextQueue.length)));
        return;
      }
      setAttachmentError('オフライン中は新しい回答を作れません。端末内の履歴・成果物は、閲覧・編集・保存・ZIP保存を続けて使えます。');
      return;
    }
    if (imageEditTarget && sendAttachments.length > 0) {
      pendingImageRequestRef.current = null;
      setAttachmentError(language === 'en'
        ? 'Image edit mode uses only the original image you selected. Remove the additional files or exit image edit mode first.'
        : '画像編集モードでは、選んだ元の画像だけを使います。追加ファイルを外すか、画像編集モードをやめてください。');
      return;
    }
    const privacyInput = [
      text,
      ...sendAttachments.map((attachment) => attachment.name),
      ...sendAttachments.filter((attachment) => attachment.kind === 'text').map((attachment) => attachment.content),
    ].join('\n');
    const containsPrivateText = detectSensitiveInput(privacyInput).containsSensitiveInput;
    const containsUninspectableImage = sendAttachments.some((attachment) => attachment.kind === 'image');
    if (containsPrivateText || containsUninspectableImage) {
      pendingImageRequestRef.current = null;
      setAttachmentError(language === 'en'
        ? 'Nothing was transmitted or added to history. Remove personal, financial, medical, or credential values. Image attachments remain local because this version cannot verify that they contain no private information.'
        : '入力内容は送信せず、履歴にも追加していません。個人・金融・医療・認証情報を削除してください。画像は個人情報が含まれないことを検証できないため、この版では端末外へ送信しません。');
      setIsSafeWaiting(true);
      return;
    }

    // Consume the pending image intent exactly once. A rejected or redirected
    // send must never leave it attached to a later ordinary chat message.
    const pendingImageRequest = pendingImageRequestRef.current;
    pendingImageRequestRef.current = null;

    if (
      !interruptCurrent
      && sendAttachments.length === 0
      && !refinementOfPreviousAnswer
      && onOpenCoding
      && isDirectCodingWorkspaceRequest(text.trim())
    ) {
      const codingGoal = text.trim();
      const handoffMessage = language === 'en'
        ? 'I moved this request to the code screen. Check the content there before starting.'
        : 'コード画面に内容を引き継ぎました。画面で内容を確認してから始めます。';
      updateMessages((current) => [
        ...current,
        { id: nextMessageId('u'), role: 'user', content: codingGoal },
        { id: nextMessageId('a'), role: 'assistant', content: handoffMessage, deliveryState: 'verified' },
      ]);
      if (!preservesComposer) { setInputText(''); setAttachments([]); }
      setAttachmentError('');
      setIsSafeWaiting(false);
      onOpenCoding(codingGoal);
      return;
    }

    if (
      !interruptCurrent
      && sendAttachments.length === 0
      && !refinementOfPreviousAnswer
      && onOpenCreative
      && isDirectCreativeWorkspaceRequest(text.trim())
    ) {
      const creativeRequest = text.trim();
      // 画面構成の移行（第3段）で「作る」専用画面は廃止され、会話のそばの
      // パネルで開く形になった。画面遷移はせず、依頼はパネルの下書きに
      // 反映される。生成はパネルで利用者が開始するまで始まらない。
      const handoffMessage = language === 'en'
        ? 'I opened the Create panel beside this conversation with your brief in the draft. Nothing has been generated yet.'
        : '「作る」パネルを会話のそばに開きました。依頼内容はパネルの下書きに反映済みです。作成はまだ開始していません。';
      updateMessages((current) => [
        ...current,
        { id: nextMessageId('u'), role: 'user', content: creativeRequest },
        { id: nextMessageId('a'), role: 'assistant', content: handoffMessage, deliveryState: 'verified' },
      ]);
      if (!preservesComposer) { setInputText(''); setAttachments([]); }
      setAttachmentError('');
      setIsSafeWaiting(false);
      onOpenCreative(creativeRequest);
      return;
    }

    setAttachmentError('');
    setIsSafeWaiting(false);
    setFailedChatRequest(null);
    setStreamPhase(null);
    setStreamSources([]);
    setImagePhase(null);
    const interruptedArtifact = interruptCurrent ? activeArtifact : null;
    if (interruptCurrent) { imageRetryGateRef.current?.stop(); abortRef.current?.abort(); }
    const attachmentMessage = sendAttachments.map((attachment) => attachment.kind === 'image' ? `\n\n[${attachment.name}: ${attachment.content}]` : `\n\n[${attachment.name}]\n${attachment.content}`).join('');
    const displayText = interruptCurrent ? `⚡ ${language === 'ja' ? '修正を指示' : 'Change requested'}: ${text.trim()}` : text.trim();
    // 部分着地の再試行（統括裁定）：質問は会話に再追加せず、内部で
    // 同じ質問を送り直す。既存の user 発言をそのまま使い、会話には
    // 新しい回答だけが追加される。既存の発言が見つからなければ
    // 通常どおり追加する（fail-safe）。
    // DR-P12 (Q16-03): re-sending the draft a failure restored into
    // the composer is the same retry — when the text is unchanged and
    // the failed turn is still the tail of the history, reuse that
    // turn instead of adding a second copy. An edited draft (text
    // differs) is a new utterance and is added normally.
    const restoredDraft = restoredFailureDraftRef.current;
    const reuseFailedRestoredTurn = !reuseExistingUserTurn
      && restoredDraft !== null
      && restoredDraft === text
      && sendAttachments.length === 0
      && ((messagesRef.current.at(-1)?.role === 'user'
        && messagesRef.current.at(-1)?.content === text.trim())
        // Weekly quality 2026-12-28: the failure now leaves a
        // persistent error entry after the failed user turn; a
        // re-send of the restored draft still reuses that turn.
        || (messagesRef.current.at(-1)?.role === 'assistant'
          && messagesRef.current.at(-1)?.deliveryState === 'error'
          && messagesRef.current.at(-2)?.role === 'user'
          && messagesRef.current.at(-2)?.content === text.trim()));
    if (restoredDraft !== null && !reuseFailedRestoredTurn) restoredFailureDraftRef.current = null;
    const existingUserMessage = reuseExistingUserTurn
      ? [...messagesRef.current].reverse().find((message) => message.role === 'user')
      : reuseFailedRestoredTurn
        ? [...messagesRef.current].reverse().find((message) => message.role === 'user')
        : undefined;
    if (reuseFailedRestoredTurn) restoredFailureDraftRef.current = null;
    const userMessage: ConversationMessage = existingUserMessage ?? { id: nextMessageId('u'), role: 'user', content: `${displayText}${attachmentMessage}`.trim(), ...(displayContent ? { displayContent } : {}), ...(refinementOfPreviousAnswer ? { requestKind: 'refinement' as const } : {}) };
    const conversation = existingUserMessage
      ? messagesRef.current
      : updateMessages((current) => [...current, userMessage]);
    const requestMessages = conversation.filter((message) => message.deliveryState !== 'error').map((message) => ({ role: message.role, content: message.content }));
    if (interruptedArtifact?.content) {
      const latestMessage = requestMessages.at(-1);
      if (latestMessage) latestMessage.content += `\n\n[生成途中の作成物: ${interruptedArtifact.title}]\n` + '```' + `${interruptedArtifact.language}:${interruptedArtifact.title}\n${interruptedArtifact.content.slice(0, 24_000)}\n` + '```' + '\n\n上記の途中作成物を土台として、最新の方向修正を優先して作成物を完成してください。';
    }
    if (!preservesComposer) { setInputText(''); setAttachments([]); }
    setIsLoading(true);
    isLoadingRef.current = true;
    const controller = new AbortController(); abortRef.current = controller;
    // The draft a failure notice must preserve: the sent text, upgraded
    // to the full image request (original + clarification answers) once
    // the image path computes it.
    let failureRestoreDraft: string | null = text;
    // restoreDraft=false の失敗（再試行ボタンが出る通常チャット）は
    // 送信文を入力欄へ戻さない。会話に残る送信文と入力欄の同じ文が
    // 二重表示になっていたため（プレビュー残課題 2026-12-16）。
    // 編集したい場合は失敗表示の「内容を編集」で戻せる。
    const appendFailure = (content: string, restoreDraft = true) => {
      setAttachmentError(content);
      setIsSafeWaiting(true);
      if (restoreDraft && failureRestoreDraft) {
        restoreComposerDraft(failureRestoreDraft);
        // DR-P12 (Q16-03): remember the restored draft so a re-send of
        // the SAME text reuses the failed turn still sitting at the
        // tail of the history instead of posting the utterance twice
        // (production d43273a1: the failed image request stayed
        // doubled). The turn itself stays in the history — the
        // failure notice and the conversation layout are unchanged.
        restoredFailureDraftRef.current = failureRestoreDraft;
      }
      // A response that failed during streaming is never eligible for a
      // verification trace. Remove that incomplete frame fail-closed.
      // Weekly quality 2026-12-28 (major 1): the failure itself stays
      // in the conversation log as an error entry with the plain
      // reason, so it no longer vanishes on the next send; the
      // composer alert above keeps the retry/edit actions.
      const failureEntry = buildChatFailureLogEntry({ id: nextMessageId('a'), content });
      updateMessages((current) => appendFailureToLog(
        current.at(-1)?.role === 'assistant' && current.at(-1)?.deliveryState !== 'verified'
          ? current.slice(0, -1)
          : current,
        failureEntry,
      ) as ConversationMessage[]);
    };
    const enterSafeWaiting = () => {
      setAttachmentError(language === 'en'
        ? 'A free-only policy-compliant response could not be confirmed. The response was withheld; please try again later.'
        : SAFE_WAITING_MESSAGE);
      setIsSafeWaiting(true);
    };
    let streamRenderBatcher: OriginStreamRenderBatcher | null = null;
    // Set once the plain chat exchange (not the image path) has started, so
    // the shared catch block only offers chat retries for chat failures.
    let chatExchangeStarted = false;
    // 画像台帳（B案・分母つき記録）。サーバー生成経路に入ったときだけ
    // 開始し、結末は各return直前＋外側catchで1回だけ記録する。
    let imageLedgerStarted = false;
    let imageLedgerAttempts = 0;
    let imageOutcomeRecorded = false;
    let imageRetryGate: OriginImageRetryGate | null = null;
    const recordImageOutcomeOnce = (outcome: OriginImageOutcome) => {
      if (!imageLedgerStarted || imageOutcomeRecorded) return;
      imageOutcomeRecorded = true;
      const attemptCount = imageLedgerAttempts >= 2 ? 2 : 1;
      imageAttemptLedger.recordOutcome(outcome, attemptCount);
    };
    try {
      const shouldGenerateImage = !interruptCurrent
        && sendAttachments.length === 0
        && !researchRequested
        && !refinementOfPreviousAnswer
        && !isImageClarificationCancellation(text.trim())
        && (Boolean(pendingImageRequest) || isDirectImageGenerationRequest(text.trim()));
      if (shouldGenerateImage) {
        setImagePhase('designing');
        const imageRequestText = pendingImageRequest
          ? `${pendingImageRequest.prompt}${text.trim() && text.trim() !== pendingImageRequest.prompt ? `\n\n追加条件: ${text.trim()}` : ''}`
          : text.trim();
        failureRestoreDraft = imageRequestText;
        const requestedRelation = pendingImageRequest?.relation ?? 'generated';
        const requestedParentId = pendingImageRequest?.parentId;
        const referenceAssetId = pendingImageRequest?.referenceAssetId;
        let referenceImageDataUrl: string | undefined;
        if (referenceAssetId) {
          let referenceBlob = rasterSessionBlobs.current.get(referenceAssetId);
          if (!referenceBlob) {
            const storedReference = await loadRasterAssetV15(referenceAssetId);
            if (storedReference.status === 'ready'
              && storedReference.entry
              && storedReference.entry.providerId === 'cloudflare-workers-ai-free') {
              referenceBlob = storedReference.entry.blob;
              rasterSessionBlobs.current.set(referenceAssetId, referenceBlob);
            }
          }
          if (!referenceBlob) {
            pendingImageRequestRef.current = null;
            appendFailure(language === 'en'
              ? 'The original image could not be loaded from this device, so no substitute image was created.'
              : '元の画像を端末から読み込めなかったため、別の画像で代用はしませんでした。');
            return;
          }
          const preparedReference = await prepareRasterReferenceDataUrlV15(referenceBlob);
          referenceImageDataUrl = preparedReference.dataUrl;
        }
        // Local Canvas is a deterministic procedural raster fallback; it uses no network or paid model.
        if (!referenceAssetId && isExplicitLocalProceduralImageRequest(imageRequestText)) {
          try {
            const local = await generateLocalCanvasRasterV15(imageRequestText);
            setImagePhase('checking');
            const localQuality = await inspectRasterBlobV15(local.blob);
            if (!localQuality.passed) throw new Error('local-canvas-technical-quality-failed');
            const localHistory = await saveRasterAssetV15({
              sha256: local.sha256, createdAt: Date.now(), prompt: imageRequestText,
              mimeType: 'image/png', downloadName: `origin-local-${local.sha256.slice(0, 12)}.png`,
              providerId: 'origin-local-canvas', model: 'origin-canvas-procedural-v1',
              generationId: local.generationId, visualBrainVersion: 'visual-brain-v1',
              planVersion: 'raster-visual-plan-v1', planSha256: local.planSha256,
              purpose: local.purpose, typographyOverlay: false,
              sourceCriticVersion: 'raster-structural-critic-v1', sourceQualityScore: 100,
              technicalCriticVersion: 'raster-technical-critic-v1', technicalQualityScore: localQuality.score,
              relation: requestedRelation, parentId: requestedParentId,
              width: local.width, height: local.height, blob: local.blob,
            });
            if (localHistory !== 'saved') throw new Error('local-canvas-history-not-durable');
            rasterSessionBlobs.current.set(local.sha256, local.blob);
            const imageUrl = URL.createObjectURL(local.blob);
            rasterObjectUrls.current.add(imageUrl);
            const image: GeneratedImageMessage = {
              url: imageUrl, assetId: local.sha256, mimeType: 'image/png',
              downloadName: `origin-local-${local.sha256.slice(0, 12)}.png`, sha256: local.sha256,
              providerId: 'origin-local-canvas', model: 'origin-canvas-procedural-v1',
              generationId: local.generationId, visualBrainVersion: 'visual-brain-v1',
              planVersion: 'raster-visual-plan-v1', planSha256: local.planSha256,
              purpose: local.purpose, typographyOverlay: false,
              sourceCriticVersion: 'raster-structural-critic-v1', sourceQualityScore: 100,
              technicalCriticVersion: 'raster-technical-critic-v1', technicalQualityScore: localQuality.score,
              prompt: imageRequestText.slice(0, 2_000), width: local.width, height: local.height,
              relation: requestedRelation, parentId: requestedParentId,
            };
            pendingImageRequestRef.current = null;
            updateMessages((current) => [...current, {
              id: nextMessageId('a'), role: 'assistant',
              content: language === 'en'
                ? 'Created the image in your browser (this is not an AI-generated image).'
                : 'ブラウザーの中で画像を作りました（AIによる生成ではありません）。',
              deliveryState: 'verified', image,
            }]);
            return;
          } catch (localError) {
            if (!(localError instanceof Error && localError.message === 'LOCAL_CANVAS_PROMPT_NEEDS_CLARIFICATION')) {
              // Unexpected local renderer failures also use only the verified free-provider path.
            }
            // When the local planner needs clarification, preserve the existing server-side clarification
            // loop instead of terminating early. Concrete, ready prompts still render locally above.
            // Fall through to the verified free-provider path; no paid fallback is permitted.
          }
        }
        setImagePhase('drawing');
        // 自動再試行は最大1回（planImageRetry が正本・B案: 許可リスト
        // 方式で、汎用コードはサーバー証明が揃うまで再試行しない）。
        // 再試行中は2回目であること（簡略化時はその事実も）を表示し、
        // 無言で二重に待たせない。台帳はここから開始する（ローカル
        // Canvas等の非サーバー経路は分母に入れない）。
        const gate = createImageRetryGate();
        imageRetryGate = gate;
        imageRetryGateRef.current = gate;
        imageAttemptLedger.recordRequest();
        imageLedgerStarted = true;
        let response: Response;
        let imageAttempt = 0;
        const styledImageRequestText = applyOriginImageStyle(imageRequestText);
        let attemptPrompt = styledImageRequestText;
        for (;;) {
          const attemptStartedAt = Date.now();
          imageLedgerAttempts += 1;
          try {
            response = await fetchOriginRasterImage(attemptPrompt, controller.signal, {
              referenceImageDataUrl,
              width: pendingImageRequest?.width,
              height: pendingImageRequest?.height,
            });
          } catch (fetchError) {
            // 例外時も試行を記録して分母を崩さない（結末は外側catch）。
            imageAttemptLedger.recordAttempt({
              durationSec: (Date.now() - attemptStartedAt) / 1000,
            });
            throw fetchError;
          }
          if (response.ok) {
            imageAttemptLedger.recordAttempt({
              durationSec: (Date.now() - attemptStartedAt) / 1000,
            });
            break;
          }
          const failure = await response.json().catch(() => null) as {
            code?: unknown;
            message?: string;
            questions?: unknown;
            retryable?: unknown;
            genericCauseAttestedTransient?: unknown;
            freeProofVerified?: unknown;
            priceEvidenceFresh?: unknown;
          } | null;
          const failureCode = typeof failure?.code === 'string' ? failure.code : undefined;
          const retryPlan = planImageRetry(failureCode, failure?.retryable, imageAttempt, {
            prompt: imageRequestText,
            hasReferenceImage: Boolean(referenceImageDataUrl),
            context: {
              userStopped: gate.isStopped(),
              questionFlow: response.status === 409,
              httpStatus: response.status,
              // 証明欄はサーバーが明示trueで返したときだけ渡す
              // （クライアント側でtrueを固定書きしない）。
              genericCauseAttestedTransient: failure?.genericCauseAttestedTransient === true,
              freeProofVerified: failure?.freeProofVerified === true,
              priceEvidenceFresh: failure?.priceEvidenceFresh === true,
            },
          });
          imageAttemptLedger.recordAttempt({
            code: failureCode,
            durationSec: (Date.now() - attemptStartedAt) / 1000,
            // B案測定: 旧方式なら再試行していた分だけ印を付ける。
            genericUnattested: shouldMarkGenericUnattested(retryPlan, failure?.retryable),
          });
          if (controller.signal.aborted || gate.isStopped()) {
            const abortError = new Error('aborted');
            abortError.name = 'AbortError';
            throw abortError;
          }
          if (retryPlan.retry === true) {
            imageAttempt += 1;
            if (retryPlan.simplify) {
              attemptPrompt = simplifyImagePrompt(styledImageRequestText, language);
              setImageRetrySimplified(true);
            }
            setImageRetrying(true);
            await new Promise((resolve) => { window.setTimeout(resolve, retryPlan.delayMs); });
            // 遅延中の停止・二重実行でも2回目は実行されない。
            if (controller.signal.aborted || !gate.tryConsume()) {
              const abortError = new Error('aborted');
              abortError.name = 'AbortError';
              throw abortError;
            }
            continue;
          }
          if (response.status === 409 && failureCode === 'IMAGE_REQUIREMENTS_INCOMPLETE' && Array.isArray(failure.questions)) {
            const questions = failure.questions
              .filter((question): question is string => typeof question === 'string' && Boolean(question.trim()))
              .slice(0, 3);
            if (questions.length > 0) {
              pendingImageRequestRef.current = {
                prompt: imageRequestText,
                questions,
                relation: requestedRelation,
                parentId: requestedParentId,
                referenceAssetId: pendingImageRequest?.referenceAssetId,
                width: pendingImageRequest?.width,
                height: pendingImageRequest?.height,
              };
              updateMessages((current) => [...current, {
                id: nextMessageId('a'),
                role: 'assistant',
                content: language === 'en'
                  ? `Before I make the image, let me ask ${questions.length === 1 ? 'one question' : 'a few questions'} about the points that most affect the result:\n\n${questions.map((question, index) => `${index + 1}. ${question}`).join('\n')}`
                  : `画像を作る前に、仕上がりに大きく関わる点だけ聞きます。\n\n${questions.map((question, index) => `${index + 1}. ${question}`).join('\n')}`,
                deliveryState: 'verified',
              }]);
              recordImageOutcomeOnce('question_flow');
              return;
            }
          }
          pendingImageRequestRef.current = null;
          const unavailable = language === 'en'
            ? 'The image could not be generated. Please try again later.'
            : '画像を生成できませんでした。少し待ってから、もう一度お試しください。';
          // Known free-proof codes get a translated reason. Otherwise keep
          // the server's human message when it sent one (the error body
          // echoes the raw code as the message when it has none, and a raw
          // code is never shown to the user).
          const mappedFailure = rasterGenerationFailureMessage(failureCode, language);
          const serverMessage = failure?.message && failure.message !== failureCode ? failure.message : null;
          const failureText = mappedFailure ?? serverMessage ?? unavailable;
          appendFailure(imageAttempt > 0
            ? (language === 'en'
              ? `${failureText} (I already retried once automatically.)`
              : `${failureText}（自動でもう一度試しましたが、うまくいきませんでした）`)
            : failureText);
          recordImageOutcomeOnce('final_failure');
          return;
        }

        const mimeType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        const sha256 = response.headers.get('x-origin-visual-sha256') ?? '';
        const providerId = response.headers.get('x-origin-visual-provider') ?? '';
        const model = response.headers.get('x-origin-visual-model') ?? '';
        const generationId = response.headers.get('x-origin-visual-generation-id') ?? '';
        const visualBrainVersion = response.headers.get('x-origin-visual-brain') ?? '';
        const visualPlan = response.headers.get('x-origin-visual-plan') ?? '';
        const visualPlanSha256 = response.headers.get('x-origin-visual-plan-sha256') ?? '';
        const purpose = response.headers.get('x-origin-visual-purpose') ?? '';
        const typographyOverlay = response.headers.get('x-origin-visual-typography-overlay') ?? '';
        const sourceCriticVersion = response.headers.get('x-origin-visual-critic') ?? '';
        const sourceQualityScore = Number(response.headers.get('x-origin-visual-quality-score') ?? '0');
        const sourceActualWidth = Number(response.headers.get('x-origin-visual-actual-width') ?? '0');
        const sourceActualHeight = Number(response.headers.get('x-origin-visual-actual-height') ?? '0');
        const width = Number(response.headers.get('x-origin-visual-width') ?? '0');
        const height = Number(response.headers.get('x-origin-visual-height') ?? '0');
        const cost = response.headers.get('x-origin-cost-usd');
        const freeOnly = response.headers.get('x-origin-free-only');
        const paidFallback = response.headers.get('x-origin-paid-fallback');
        const secretDelivery = response.headers.get('x-origin-secret-delivery');
        const providerTask = response.headers.get('x-origin-visual-task');
        const referenceCount = response.headers.get('x-origin-visual-reference-count');
        const expectsReferenceEdit = Boolean(referenceAssetId);
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)
          || !/^[a-f0-9]{64}$/i.test(sha256)
          || !isVerifiedRasterProviderId(providerId)
          || !model
          || !/^raster-[a-f0-9]{24}$/i.test(generationId)
          || visualBrainVersion !== 'visual-brain-v1'
          || visualPlan !== 'raster-visual-plan-v1'
          || !/^[a-f0-9]{64}$/i.test(visualPlanSha256)
          || !/^[a-z-]{1,40}$/.test(purpose)
          || (typographyOverlay !== 'recommended' && typographyOverlay !== 'not-required')
          || sourceCriticVersion !== 'raster-structural-critic-v1'
          || sourceQualityScore !== 100
          || sourceActualWidth !== width
          || sourceActualHeight !== height
          || !Number.isInteger(width) || width < 256 || width > 1536
          || !Number.isInteger(height) || height < 256 || height > 1536
          || cost !== '0'
          || freeOnly !== 'true'
          || paidFallback !== 'false'
          || secretDelivery !== 'server-only'
          || (expectsReferenceEdit && (providerTask !== 'edit' || referenceCount !== '1'))
          || (!expectsReferenceEdit && providerTask !== null && providerTask !== 'generate')) {
          await response.body?.cancel();
          throw new Error('unverified-raster-response');
        }

        setImagePhase('checking');
        const blob = await response.blob();
        if (blob.size <= 0 || typeof crypto?.subtle?.digest !== 'function') throw new Error('invalid-raster-bytes');
        const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
        const actualSha = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
        if (actualSha !== sha256.toLowerCase()) throw new Error('raster-sha-mismatch');
        if (referenceAssetId && actualSha === referenceAssetId.toLowerCase()) {
          pendingImageRequestRef.current = null;
          appendFailure(language === 'en'
            ? 'The edited image was identical to the original, so it was not shown. Please try editing it again.'
            : '編集結果が元の画像と変わらなかったため、表示を止めました。もう一度編集してください。');
          recordImageOutcomeOnce('final_failure');
          return;
        }

        const baseTechnicalQuality = await inspectRasterBlobV15(blob);
        if (!baseTechnicalQuality.passed) {
          pendingImageRequestRef.current = null;
          appendFailure(language === 'en'
            ? 'The image did not pass the quality check, so it was neither shown nor saved. Please try again.'
            : 'できた画像が品質チェックを通らなかったため、表示も保存もせずに破棄しました。もう一度お試しください。');
          recordImageOutcomeOnce('final_failure');
          return;
        }

        const assistantId = nextMessageId('a');
        const baseAssetId = sha256.toLowerCase();
        const baseDownloadName = rasterFilenameFromDisposition(response.headers.get('content-disposition'), mimeType);

        let finalBlob = blob;
        let finalAssetId = baseAssetId;
        let finalMimeType = mimeType as GeneratedImageMessage['mimeType'];
        let finalDownloadName = baseDownloadName;
        let finalRelation: GeneratedImageMessage['relation'] = requestedRelation;
        let finalParentId: string | undefined = requestedParentId;
        let deterministicTypographyApplied = false;
        let finalTechnicalQuality = baseTechnicalQuality;

        if (typographyOverlay === 'recommended') {
          const localPlan = planRasterVisualRequestV15(imageRequestText);
          if (!localPlan.ready
            || localPlan.purpose !== purpose
            || localPlan.width !== width
            || localPlan.height !== height
            || !localPlan.requiresDeterministicTypography
            || localPlan.exactText.length === 0) {
            throw new Error('raster-typography-plan-mismatch');
          }
          const composed = await composeRasterTypographyOverlayV15(blob, localPlan.exactText, width, height);
          if (typeof crypto?.subtle?.digest !== 'function') throw new Error('raster-composite-sha-unavailable');
          const compositeDigest = await crypto.subtle.digest('SHA-256', await composed.blob.arrayBuffer());
          const compositeSha = Array.from(new Uint8Array(compositeDigest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');

          finalBlob = composed.blob;
          finalAssetId = compositeSha;
          finalMimeType = 'image/png';
          finalDownloadName = baseDownloadName.replace(/\.(?:png|jpe?g|webp)$/i, '-text.png');
          finalRelation = 'edited-from';
          finalParentId = baseAssetId;
          deterministicTypographyApplied = true;
          finalTechnicalQuality = await inspectRasterBlobV15(finalBlob);
          if (!finalTechnicalQuality.passed) {
            pendingImageRequestRef.current = null;
            appendFailure(language === 'en'
              ? 'The image with text added did not pass the quality check, so it was neither shown nor saved. Please try again.'
              : '文字を入れた後の画像が品質チェックを通らなかったため、表示も保存もせずに破棄しました。もう一度お試しください。');
            recordImageOutcomeOnce('final_failure');
            return;
          }
        }

        // Persist only after every local delivery gate has passed. This avoids
        // leaking rejected provider or typography outputs into Visual Memory.
        const baseHistoryStatus = await saveRasterAssetV15({
          sha256: baseAssetId,
          createdAt: Date.now(),
          prompt: imageRequestText,
          mimeType: mimeType as GeneratedImageMessage['mimeType'],
          downloadName: baseDownloadName,
          providerId: 'cloudflare-workers-ai-free',
          model,
          generationId,
          visualBrainVersion: 'visual-brain-v1',
          planVersion: 'raster-visual-plan-v1',
          planSha256: visualPlanSha256.toLowerCase(),
          purpose,
          typographyOverlay: false,
          sourceCriticVersion: 'raster-structural-critic-v1',
          sourceQualityScore,
          technicalCriticVersion: 'raster-technical-critic-v1',
          technicalQualityScore: baseTechnicalQuality.score,
          relation: requestedRelation,
          parentId: requestedParentId,
          width,
          height,
          blob,
        });
        if (baseHistoryStatus !== 'saved') throw new Error('raster-history-not-durable');

        if (deterministicTypographyApplied) {
          const composedHistoryStatus = await saveRasterAssetV15({
            sha256: finalAssetId,
            createdAt: Date.now() + 1,
            prompt: imageRequestText,
            mimeType: finalMimeType,
            downloadName: finalDownloadName,
            providerId: 'cloudflare-workers-ai-free',
            model,
            generationId,
            visualBrainVersion: 'visual-brain-v1',
            planVersion: 'raster-visual-plan-v1',
            planSha256: visualPlanSha256.toLowerCase(),
            purpose,
            typographyOverlay: true,
            sourceCriticVersion: 'raster-structural-critic-v1',
            sourceQualityScore,
            technicalCriticVersion: 'raster-technical-critic-v1',
            technicalQualityScore: finalTechnicalQuality.score,
            relation: finalRelation,
            parentId: finalParentId,
            width,
            height,
            blob: finalBlob,
          });
          if (composedHistoryStatus === 'failed') throw new Error('raster-composite-history-integrity-failed');
        }

        rasterSessionBlobs.current.set(baseAssetId, blob);
        rasterSessionBlobs.current.set(finalAssetId, finalBlob);
        while (rasterSessionBlobs.current.size > 12) {
          const oldest = rasterSessionBlobs.current.keys().next().value;
          if (typeof oldest !== 'string') break;
          rasterSessionBlobs.current.delete(oldest);
        }

        const imageUrl = URL.createObjectURL(finalBlob);
        rasterObjectUrls.current.add(imageUrl);
        const image: GeneratedImageMessage = {
          url: imageUrl,
          assetId: finalAssetId,
          mimeType: finalMimeType,
          downloadName: finalDownloadName,
          sha256: finalAssetId,
          providerId: 'cloudflare-workers-ai-free',
          model,
          generationId,
          visualBrainVersion: 'visual-brain-v1',
          planVersion: 'raster-visual-plan-v1',
          planSha256: visualPlanSha256.toLowerCase(),
          purpose,
          typographyOverlay: deterministicTypographyApplied,
          sourceCriticVersion: 'raster-structural-critic-v1',
          sourceQualityScore,
          technicalCriticVersion: 'raster-technical-critic-v1',
          technicalQualityScore: finalTechnicalQuality.score,
          prompt: imageRequestText.slice(0, 2_000),
          width,
          height,
          relation: finalRelation,
          parentId: finalParentId,
        };
        pendingImageRequestRef.current = null;
        updateMessages((current) => [...current, {
          id: assistantId,
          role: 'assistant',
          content: deterministicTypographyApplied
            ? (language === 'en' ? 'Your image is ready — the specified text is rendered exactly as given.' : '画像ができました。指定した文字もそのまま入れています。')
            : (language === 'en' ? 'Your image is ready.' : '画像ができました。'),
          deliveryState: 'verified',
          image,
        }]);
        recordImageOutcomeOnce(imageAttempt > 0 ? 'retry_success' : 'first_success');
        return;
      }

      if (researchRequested) {
        // チャット内リサーチ：進捗は会話の中で示し、結果は出典付き
        // レポートとして会話メッセージに残す（履歴・セッション保存の
        // 対象にもなる）。失敗した場合は理由を会話に残し、未確認の
        // 内容で補完しない。調査 API とその検証契約は従来どおり。
        const query = text.trim();
        const appendResearchError = (content: string) => {
          updateMessages((current) => [...current, { id: nextMessageId('a'), role: 'assistant', content, deliveryState: 'error', researchError: true }]);
        };
        if (query.length > 1200) {
          appendResearchError(researchFailureMessage('INVALID_RESEARCH_QUERY', undefined, language));
          return;
        }
        const stageTimers: number[] = [];
        setResearchRun({ stage: 'searching', startedAt: Date.now() });
        stageTimers.push(window.setTimeout(() => setResearchRun((current) => current ? { ...current, stage: 'checking' } : current), 6000));
        stageTimers.push(window.setTimeout(() => setResearchRun((current) => current ? { ...current, stage: 'writing' } : current), 20000));
        try {
          const outcome = await fetchGroundedResearch(query, language, controller.signal);
          if (outcome.ok === true) {
            updateMessages((current) => [...current, { id: nextMessageId('a'), role: 'assistant', content: outcome.result.report, deliveryState: 'verified', research: outcome.result }]);
          } else {
            appendResearchError(outcome.message);
          }
        } finally {
          stageTimers.forEach((timer) => window.clearTimeout(timer));
          setResearchRun(null);
        }
        return;
      }

      // P1 countermeasure 2: a refinement-pill send carries the explicit
      // refinementOfPreviousAnswer marker, so the server can tell this
      // machine-generated instruction apart from a user-authored request
      // by the field — never by scanning its text.
      const requestBody = JSON.stringify({ model: ORIGIN_FIXED_FREE_MODEL, systemPrompt: getOriginSystemPrompt(language), messages: requestMessages, ...(refinementOfPreviousAnswer ? { refinementOfPreviousAnswer: true } : {}), ...(voiceConversationTurn ? { voiceConversationTurn: true } : {}) });
      chatExchangeStarted = true;
      let response = await fetchOriginChat(requestBody, controller.signal);
      let failure: OriginChatFailurePayload | null = null;
      if (!response.ok) failure = await response.json().catch(() => null) as OriginChatFailurePayload | null;

      const shouldRetry = failure?.retryAttempted !== true
        && failure?.retryable === true
        && typeof failure?.code === 'string'
        && TRANSIENT_PROVIDER_CODES.has(failure.code);
      if (!response.ok && shouldRetry && !controller.signal.aborted) {
        // One bounded retry only for an explicitly retryable transient free-provider response.
        // Keep the same request body/model; never retry an API response that already retried.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 900));
        if (controller.signal.aborted) return;
        response = await fetchOriginChat(requestBody, controller.signal);
        failure = !response.ok
          ? await response.json().catch(() => null) as OriginChatFailurePayload | null
          : null;
      }

      if (!response.ok) {
        const isModelBusy = failure?.retryable === true && typeof failure?.code === 'string' && TRANSIENT_PROVIDER_CODES.has(failure.code);
        if (isModelBusy) {
          // Report the concrete busy state and keep the $0.00/no-unverified-
          // answer boundary intact. There is deliberately no client-side
          // fallback here: the user's own words must never be sent from the
          // browser to an unreviewed third party, so a temporary server-side
          // failure is surfaced honestly with the existing retry affordance
          // instead of being papered over by an outside answer.
          appendFailure(language === 'en' ? MODEL_BUSY_MESSAGE_EN : MODEL_BUSY_MESSAGE, sendAttachments.length > 0);
          if (sendAttachments.length === 0) setFailedChatRequest({ text, ...(displayContent ? { displayContent } : {}), ...(refinementOfPreviousAnswer ? { refinementOfPreviousAnswer: true } : {}) });
          return;
        }
        if (failure?.code === 'PROVIDER_RATE_LIMITED') {
          // A non-retryable rate limit (e.g. the free daily cap) is not
          // "busy" and must not collapse into the generic error: name the
          // cause and offer a manual retry instead. When the API reported
          // how long the provider asked us to wait, append the recovery
          // estimate so the user knows when it is worth trying again; with
          // no reported wait the wording stays exactly as before.
          const rateLimitBase = language === 'en' ? RATE_LIMIT_MESSAGE_EN : RATE_LIMIT_MESSAGE;
          const recoveryEstimate = recoveryEstimateSentence(failure?.retryAfterSeconds, Date.now(), language === 'en' ? 'en' : 'ja');
          appendFailure(recoveryEstimate ? `${rateLimitBase}${language === 'en' ? ' ' : ''}${recoveryEstimate}` : rateLimitBase, sendAttachments.length > 0);
          if (sendAttachments.length === 0) setFailedChatRequest({ text, ...(displayContent ? { displayContent } : {}), ...(refinementOfPreviousAnswer ? { refinementOfPreviousAnswer: true } : {}) });
          return;
        }
        if (typeof failure?.code === 'string' && SAFE_WAITING_PROVIDER_CODES.has(failure.code)) {
          enterSafeWaiting();
          return;
        }
        appendFailure(t.error, sendAttachments.length > 0);
        if (sendAttachments.length === 0) setFailedChatRequest({ text, ...(displayContent ? { displayContent } : {}), ...(refinementOfPreviousAnswer ? { refinementOfPreviousAnswer: true } : {}) });
        return;
      }
      const reportedCost = response.headers.get('x-origin-cost-usd') ?? response.headers.get('x-openrouter-cost');
      const reportedModel = response.headers.get('x-origin-model-id');
      const reportedTier = response.headers.get('x-origin-billing-tier');
      if ((reportedCost !== null && (!reportedCost.trim() || !Number.isFinite(Number(reportedCost)) || Number(reportedCost) !== 0))
        || (reportedModel !== null && reportedModel !== ORIGIN_FIXED_FREE_MODEL)
        || (reportedTier !== null && reportedTier.toLowerCase() !== 'free')
        || response.headers.get('x-origin-free-only') === 'false') {
        enterSafeWaiting();
        await response.body?.cancel();
        return;
      }
      let verifiedResponseText: string | undefined;
      // Set when the stream's verified completion event reports a truncated
      // (length-limited) answer, or when the JSON payload's routing record
      // does (PKG-2): the partial answer is kept and marked, never discarded.
      let answerTruncated = false;
      // Research landing tier reported by the server ("T3" = the
      // deterministic partial answer with the confirmed range + sources).
      // Read from the JSON routing record or the phased stream's outcome
      // event; never inferred from the answer text.
      let researchLandingTier: string | undefined;
      // PR-3a: the verified SSE completion event may carry file artifacts
      // (e.g. a proposal deck). The raw value is held here and admitted
      // only after the stream has completed and every artifact has passed
      // local format + digest verification; anything else is dropped
      // silently and the answer is displayed exactly as before.
      let completedStreamArtifacts: unknown;
      if ((response.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) {
        const payload = await response.json() as OriginVerifiedChatPayload;
        if (!isFreeOnlyPolicyCompliantChatPayload(payload)) {
          enterSafeWaiting();
          return;
        }
        if (typeof payload.content !== 'string') throw new Error('invalid-response');
        verifiedResponseText = payload.content;
        // The JSON router marks a length-limited partial answer in its
        // routing record (PKG-2); remember it so the completed message can
        // carry the incomplete marker below.
        if (payload.routing?.answerTruncated === true) answerTruncated = true;
        if (typeof payload.routing?.researchTier === 'string') researchLandingTier = payload.routing.researchTier;
      }
      const reader = verifiedResponseText === undefined ? response.body?.getReader() : undefined; const decoder = new TextDecoder(); let fullText = ''; const assistantId = nextMessageId('a');
      updateMessages((current) => [...current, { id: assistantId, role: 'assistant', content: '' }]);
      // 再生表示の追跡（段階2）：この関門を通る本文は全経路とも確定文
      // （JSON 一括応答、検証済みSSE、調査経路の phased、素のテキスト
      // 経路）であり、経路を問わず描画の広げ方をここで一元的に決める。
      // 状態の content は従来どおり全文が入り、ここでは描画だけを絞る。
      let replayPrevGraphemes = 0;
      let replayEngaged = false;
      const trackAnswerReplay = (conversationalText: string) => {
        const nextGraphemes = countOriginGraphemes(conversationalText);
        const previousGraphemes = replayPrevGraphemes;
        replayPrevGraphemes = nextGraphemes;
        if (replayEngaged) {
          if (nextGraphemes < previousGraphemes) {
            // 成果物の切り出し等で本文が書き換わったら絞るのをやめる。
            replayEngaged = false;
            cancelAnswerReplay();
          } else {
            getAnswerReplayPlayer().extend(nextGraphemes);
          }
          return;
        }
        if (!shouldStartOriginAnswerReplay({
          totalGraphemes: nextGraphemes,
          addedGraphemes: nextGraphemes - previousGraphemes,
          reducedMotion: originPrefersReducedMotion(),
        })) return;
        replayEngaged = true;
        answerReplayTargetRef.current = assistantId;
        setAnswerReplayView({ messageId: assistantId, revealed: previousGraphemes });
        getAnswerReplayPlayer().start(nextGraphemes, previousGraphemes);
      };
      const displayVerifiedText = (next: string) => { fullText += next; const parsed = StreamArtifactParser.parse(fullText); updateMessages((current) => current.map((message) => message.id === assistantId ? { ...message, content: parsed.conversationalText } : message)); if (parsed.activeArtifact) { const streamedArtifacts = parsed.artifacts.map((block) => ({ ...block, id: `${assistantId}-${block.id}` })); updateArtifacts((current) => [...current.filter((block) => !block.id.startsWith(`${assistantId}-`)), ...streamedArtifacts]); setActiveArtifact(streamedArtifacts.at(-1) ?? null); setIsWorkspaceOpen(true); } trackAnswerReplay(parsed.conversationalText); };
      if (verifiedResponseText !== undefined) displayVerifiedText(verifiedResponseText);
      if (reader) {
        streamRenderBatcher = createOriginStreamRenderBatcher(displayVerifiedText);
        const protocol = response.headers.get('x-origin-stream-protocol');
        const source = response.headers.get('x-origin-stream-source');
        if (source === 'upstream' && protocol !== 'origin-verified-sse-v1') throw new Error('unverified-upstream-stream');
        if (protocol === 'origin-phased-sse-v1') {
          // Search-grounded progress stream: phase/sources events are
          // metadata for the waiting display; answer text still arrives
          // only as deltas from the finished, verified server payload and
          // is admitted solely on a complete + [DONE] ending, exactly like
          // the verified upstream protocol.
          let buffer = ''; let complete = false; let doneSeen = false; let streamFailed = false;
          const consumeLine = (line: string) => {
            if (!line.startsWith('data:')) return;
            const raw = line.slice(5).trim();
            if (doneSeen) throw new Error('event-after-done');
            if (raw === '[DONE]') { doneSeen = true; return; }
            const event = JSON.parse(raw) as { type?: unknown; phase?: unknown; sources?: unknown; text?: unknown; researchTier?: unknown };
            if (event.type === 'phase' && (event.phase === 'searching' || event.phase === 'checking' || event.phase === 'composing' || event.phase === 'sources-only')) { setStreamPhase(event.phase); return; }
            if (event.type === 'outcome') { if (typeof event.researchTier === 'string') researchLandingTier = event.researchTier; return; }
            if (event.type === 'sources' && Array.isArray(event.sources)) {
              const safeSources: { title: string; domain: string }[] = [];
              for (const item of event.sources) {
                if (!item || typeof item !== 'object') continue;
                const candidate = item as { title?: unknown; domain?: unknown };
                if (typeof candidate.title === 'string' && candidate.title.trim() && typeof candidate.domain === 'string' && candidate.domain.trim()) {
                  safeSources.push({ title: candidate.title, domain: candidate.domain });
                }
              }
              if (safeSources.length > 0) setStreamSources(safeSources.slice(0, 8));
              return;
            }
            if (event.type === 'delta' && typeof event.text === 'string' && !complete) { streamRenderBatcher?.enqueue(event.text); return; }
            if (event.type === 'complete' && !complete) { complete = true; return; }
            if (event.type === 'error') { streamFailed = true; return; }
            throw new Error('invalid-stream-event');
          };
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            let newline: number;
            while ((newline = buffer.indexOf('\n')) >= 0) { consumeLine(buffer.slice(0, newline).replace(/\r$/, '')); buffer = buffer.slice(newline + 1); }
          }
          buffer += decoder.decode();
          if (buffer.trim()) consumeLine(buffer.trim());
          streamRenderBatcher.flush();
          if (streamFailed || !complete || !doneSeen || !fullText.trim()) throw new Error('incomplete-stream');
        } else if (protocol === 'origin-verified-sse-v1') {
          let buffer = ''; let complete = false; let doneSeen = false;
          const consumeLine = (line: string) => {
            if (!line.startsWith('data:')) return;
            const raw = line.slice(5).trim();
            if (doneSeen) throw new Error('event-after-done');
            if (raw === '[DONE]') { doneSeen = true; return; }
            const event = JSON.parse(raw) as { type?: unknown; text?: unknown; modelId?: unknown; servedModel?: unknown; costEvidenceStatus?: unknown; fallbackUsed?: unknown; truncated?: unknown; artifacts?: unknown };
            if (event.type === 'delta' && typeof event.text === 'string' && !complete) { streamRenderBatcher?.enqueue(event.text); return; }
            if (event.type === 'complete' && !complete && event.modelId === ORIGIN_FIXED_FREE_MODEL
              && event.costEvidenceStatus === 'NOT_MEASURED'
              && (isVerifiedPrimaryServing(event.servedModel, event.fallbackUsed, true)
                || isVerifiedFallbackServing(event.servedModel, event.fallbackUsed))) { complete = true; if (event.truncated === true) answerTruncated = true; if (event.artifacts !== undefined) completedStreamArtifacts = event.artifacts; return; }
            throw new Error('invalid-stream-event');
          };
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            let newline: number;
            while ((newline = buffer.indexOf('\n')) >= 0) { consumeLine(buffer.slice(0, newline).replace(/\r$/, '')); buffer = buffer.slice(newline + 1); }
          }
          buffer += decoder.decode();
          if (buffer.trim()) consumeLine(buffer.trim());
          streamRenderBatcher.flush();
          if (!complete || !doneSeen || !fullText.trim()) throw new Error('incomplete-stream');
        } else {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            streamRenderBatcher.enqueue(decoder.decode(chunk.value, { stream: true }));
          }
          streamRenderBatcher.enqueue(decoder.decode());
          streamRenderBatcher.flush();
        }
      }
      // PR-3a: verify any file artifacts the completed stream carried
      // (format, package contents, and SHA-256 digest) before attaching
      // them to the message; unverifiable ones are silently dropped.
      const verifiedFileArtifacts = completedStreamArtifacts !== undefined
        ? await filterVerifiedChatFileArtifacts(completedStreamArtifacts)
        : [];
      // A truncated answer (PKG-2) keeps its partial text and gains the
      // explicit incomplete notice; it is still a verified delivery (the
      // text passed every check), so it is marked verified + truncated
      // rather than error.
      updateMessages((current) => current.map((message) => message.id === assistantId ? {
        ...message,
        deliveryState: 'verified',
        ...(researchLandingTier === 'T3' ? { researchFallback: true } : {}),
        ...(researchLandingTier === 'T4' ? { researchHeld: true } : {}),
        ...(verifiedFileArtifacts.length > 0 ? { files: verifiedFileArtifacts } : {}),
        ...(answerTruncated ? {
          truncated: true,
          content: `${message.content}\n\n${language === 'en' ? TRUNCATED_ANSWER_NOTICE_EN : TRUNCATED_ANSWER_NOTICE}`,
        } : {}),
      } : message));
      // Personalization Stage 1 (P1-2): hand the completed turn to the
      // on-device memory ingestion. This point is reached only after the
      // answer passed every verification gate and was delivered, and it is
      // shared by the streaming and JSON response paths, so both feed the
      // same ingestion entry. Ingestion is fire-and-forget, performs no
      // network requests, and is fail-safe by design, so it can never
      // affect the chat exchange.
      // Code sanity gate shadow (default OFF, ?codeGate=preview only):
      // counts only, on-device, never alters the delivered answer.
      try { recordCodeGateShadow(fullText, window.location.search, window.localStorage); } catch { /* observation only */ }
      void ingestCompletedChatTurn({
        userText: text,
        answerText: StreamArtifactParser.parse(fullText).conversationalText,
        userMessageId: userMessage.id,
      });
    } catch (error) {
      // 画像経路の例外（停止・検証失敗・通信断）の結末を1回だけ記録。
      recordImageOutcomeOnce(
        (error as DOMException).name === 'AbortError' || controller.signal.aborted
          ? 'aborted'
          : 'final_failure',
      );
      if ((error as DOMException).name !== 'AbortError') {
        // Cause-split failure display (PKG-2): the busy notice is only for
        // server-reported transient provider states (handled above); an
        // exception here means the exchange itself broke — a dropped
        // connection, an incomplete stream, or an unverifiable response —
        // and each is named accurately instead of "busy".
        appendFailure(chatSendFailureMessage(chatSendFailureKind(error), language), !(chatExchangeStarted && sendAttachments.length === 0));
        if (chatExchangeStarted && sendAttachments.length === 0) setFailedChatRequest({ text, ...(displayContent ? { displayContent } : {}), ...(refinementOfPreviousAnswer ? { refinementOfPreviousAnswer: true } : {}) });
      }
    }
    finally {
      streamRenderBatcher?.cancel();
      setStreamPhase(null);
      setStreamSources([]);
      setImagePhase(null);
      setImageRetrying(false);
      setImageRetrySimplified(false);
      if (imageRetryGateRef.current === imageRetryGate) imageRetryGateRef.current = null;
      if (pendingImageRequestRef.current === null) setImageEditTarget(null);
      if (abortRef.current === controller) { abortRef.current = null; setIsLoading(false); isLoadingRef.current = false; if (!controller.signal.aborted) scheduleQueueDrain(); }
    }
  };
  handleSendRef.current = handleSend;
  const waitingText = streamPhase === 'searching' ? t.searchingLatest : streamPhase === 'checking' ? (language === 'ja' ? '出典を確認しています' : 'Checking the sources') : streamPhase === 'composing' ? t.composingAnswer : streamPhase === 'sources-only' ? (language === 'ja' ? '集まった出典をお渡しします' : 'Showing the sources gathered') : t.thinking;
  const researchStageText = researchRun?.stage === 'checking'
    ? (language === 'ja' ? '出典を確認しています' : 'Checking the sources')
    : researchRun?.stage === 'writing'
      ? (language === 'ja' ? 'レポートをまとめています' : 'Writing the report')
      : (language === 'ja' ? '公開情報を探しています' : 'Searching public sources');
  // 浮遊プレゼンスのオリンの状態集約。いま進んでいる作業を優先し、
  // 裏で続くエージェント作業、最後に待機へ落とす（PR-β の設計 §8 の
  // 集約を、2026-11-14 08:59 の浮遊化でもそのまま流用する）。
  // 前景チャットの送信中は、2026-11-20 18:17 の実機判定（テキスト
  // だけでは稼働中か分からない）を受けて 'thinking' の静止画では
  // なく 'working' にし、タイピング動画で姿が実際に動くように
  // する。調査中は見回し動画（'searching'）、背景のエージェント
  // 作業も 'working'。画像生成中は 'making'（描く姿。専用の動画
  // 素材が無い間は作業中動画を流用して姿を動かす。2026-11-29
  // 是正。静止画へのフォールバックは OriginCatState 側の表が担う）。
  const agentActivityFresh = isAgentActivityFresh(agentActivity, Date.now());
  // Orin is speaking while any voice playback is live (conversation
  // or read-aloud): the floating presence shows the speaking motion
  // (VC-3 stage 1). Playback state comes from the speech controller.
  const speechActiveId = useSyncExternalStore(
    (listener) => voiceSpeech.subscribe(listener),
    () => voiceSpeech.getActiveId(),
    () => voiceSpeech.getActiveId(),
  );
  const orinSpeaking = speechActiveId !== null;
  // 聞き取り中はヘッドセット姿にする（見た目パターン Phase 1、
  // 2026-11-26 組み込み）。フェーズの正本は音声会話コントローラで、
  // 会話モードが有効な間だけ 'listening' になる。音声のスイッチが
  // OFF の間はコントローラがそのフェーズにならないため、この分岐
  // はスイッチに触れずに不発のままになる。
  const voiceConversationState = useSyncExternalStore(
    (listener) => voiceConversation.subscribe(listener),
    () => voiceConversation.getState(),
    () => voiceConversation.getState(),
  );
  const orinListening = voiceConversationState.mode === 'on' && voiceConversationState.phase === 'listening';
  // 完了キュー（headerDoneCue）の間は 'done' ではなくお祝い姿
  // （金の蝶ネクタイ＋紙吹雪）を出す（同じく Phase 1）。ピル文は
  // 従来どおり完了文（doneText）が担い、姿だけを差し替える。
  // エージェント側の状態チップ等の 'done' は従来のまま。
  // 失敗キュー（宣言は下の失敗検出effectと共有）。外部検査P0
  // 「状態連動差分」（2026-12-16）：失敗文が出る間は姿も
  // 'sorry' にし、文と姿を一致させる。
  const [bubbleFailureCue, setBubbleFailureCue] = useState(false);
  const orinPresenceState: OriginCatStateKind = bubbleFailureCue
    ? 'sorry'
    : headerDoneCue
    ? 'celebration'
    : orinListening
      ? 'listening'
      : imagePhase
        ? 'making'
        : researchRun || streamPhase === 'searching' || streamPhase === 'checking'
          ? 'searching'
          : isLoading
            ? 'working'
            : agentActivityFresh && agentActivity?.active
              ? 'working'
              : 'idle';
  const sheetStageTitle = (text: string) => text.replace(/[…。.]+$/u, '');
  // 画像フェーズ文：段階ごとの要約表現だけにし、依頼文は埋め
  // 込まない（2026-11-20 18:17 の実機判定）。文の組み立ては
  // buildImagePhaseText が正本。
  const imagePhaseText = buildImageWaitText(imagePhase ?? 'drawing', language, imageWaitElapsedSec, {
    retrying: imageRetrying,
    simplified: imageRetrySimplified,
  });
  // 待ち表示の仕様（2026-11-13 22:03 ノリ指示で吹き出し化し、
  // 2026-11-14 の指示で作業中プレゼンスに置き換え、同日 08:59 の
  // 指示で浮遊プレゼンスに一本化）：全体画面ステージ（PR-δ1）は
  // 使わず、段階の表示は上部中央に浮く大きなオリン＋状態ピルに
  // 一本化する。回答エリア側に同じ汎用フェーズ文言は出さない
  // （2026-11-20 外部デザイン評価で二重表示を指摘。回答エリアの
  // 進捗は出典リスト等の詳細表示が担い、生成中の回答にはコピー
  // 等の操作も出さない）。送信の終了分類は従来と同じ
  // 条件で判定する：完了は既存の headerDoneCue（2,600ms）に
  // 任せ、失敗（再試行可能なチャット失敗・エラーの掲示・
  // deliveryState が error の最終メッセージのいずれか）は同じ
  // 長さの失敗キューでピルに出す。要件確認待ち（409）と手動
  // 停止はどちらでもないため合図なし。
  const bubbleFailureTimerRef = useRef<number | null>(null);
  const bubbleWasLoadingRef = useRef(false);
  const bubbleArtifactBaselineRef = useRef<string | null>(null);
  const clearBubbleFailureTimer = useCallback(() => {
    if (bubbleFailureTimerRef.current !== null) {
      window.clearTimeout(bubbleFailureTimerRef.current);
      bubbleFailureTimerRef.current = null;
    }
  }, []);
  useEffect(() => {
    const wasLoading = bubbleWasLoadingRef.current;
    bubbleWasLoadingRef.current = isLoading;
    if (isLoading && !wasLoading) {
      // 送信開始時点の成果物を基準にし、この送信で新しく着地した
      // 成果物だけを「着地」とみなす（前から開いているワーク
      // スペースでプレゼンスが常時抑制されないように）。
      bubbleArtifactBaselineRef.current = activeArtifact?.id ?? null;
      clearBubbleFailureTimer();
      setBubbleFailureCue(false);
      return;
    }
    if (!isLoading && wasLoading) {
      if (pendingImageRequestRef.current !== null) return;
      const lastAssistant = [...messagesRef.current].reverse().find((message) => message.role === 'assistant');
      if (failedChatRequest || attachmentError || lastAssistant?.deliveryState === 'error') {
        setBubbleFailureCue(true);
        clearBubbleFailureTimer();
        bubbleFailureTimerRef.current = window.setTimeout(() => {
          bubbleFailureTimerRef.current = null;
          setBubbleFailureCue(false);
        }, 2600);
      }
    }
  }, [isLoading, activeArtifact, attachmentError, failedChatRequest, clearBubbleFailureTimer]);
  useEffect(() => clearBubbleFailureTimer, [clearBubbleFailureTimer]);
  // 「回答が流れ始めた」の判定は既存シグナルだけから：最後の
  // メッセージがアシスタントで本文が入った時点。
  const lastConversationMessage = messages[messages.length - 1];
  const bubbleStreamingStarted = isLoading
    && lastConversationMessage?.role === 'assistant'
    && lastConversationMessage.content.trim() !== '';
  // 成果物・ファイル・画像が着地したらプレゼンスは引っ込む。
  const bubbleArtifactLanded = Boolean(
    lastConversationMessage?.role === 'assistant'
    && ((lastConversationMessage.files?.length ?? 0) > 0 || lastConversationMessage.image),
  ) || (isLoading && isWorkspaceOpen && activeArtifact !== null && activeArtifact.id !== bubbleArtifactBaselineRef.current);
  const bubbleWaiting = !bubbleArtifactLanded
    && (imagePhase !== null || researchRun !== null || (isLoading && !bubbleStreamingStarted));
  // 1-B の表示条件：直接経路（段階表示も出典ボックスも無い）で待ちが
  // 長引き、まだ回答本文が始まっていないときだけ、回答エリアに
  // 平易な状態表示を出す。調査・画像の待ちは各経路の表示が担う。
  const showDirectWaitStatus = loadingWaitLong
    && isLoading
    && streamPhase === null
    && streamSources.length === 0
    && researchRun === null
    && imagePhase === null
    && !bubbleStreamingStarted;
  const bubbleWorkingText = resolveOrinBubbleText(
    { imagePhase, researchStage: researchRun?.stage ?? null, streamPhase, isLoading },
    { waitingText, researchStageText, imagePhaseText },
  );
  // 背景のエージェント作業文（2026-11-20 詳細化）：チャットが
  // 待機中のときだけ、現在のステップの平易なタイトルを出す。
  // 鮮度判定は姿の集約（orinPresenceState）と同じ条件にそろえる。
  const agentBubbleText = resolveOrinAgentBubbleText(
    {
      agentActive: agentActivityFresh && Boolean(agentActivity?.active),
      chatLoading: isLoading,
      stepTitle: agentActivity?.stepTitle ?? null,
    },
    language === 'ja' ? 'エージェントが作業しています' : 'The agent is working',
  );
  // プレゼンスのピルに出す一文：優先順位は resolveOrinPillState
  // が正本（前景のチャット作業 → 失敗 → 完了 → 背景のエージェ
  // ント作業）。プロフィールカードが開いている間は隠す（カード
  // 側が同じ内容を持つため）。active は「いま作業中の文か」で、
  // プレゼンスが文末の点滅ドットを付けるかどうかを決める
  // （2026-11-20 18:17）。
  const bubblePill = resolveOrinPillState({
    sheetOpen: workSheetOpen,
    workingText: bubbleWaiting ? bubbleWorkingText : null,
    failureText: bubbleFailureCue ? t.error : null,
    doneText: headerDoneCue ? t.workDone : null,
    agentText: agentBubbleText,
  });
  const bubbleText = bubblePill.text;
  const sourcesMeta = streamSources.length > 0
    ? { meta: language === 'ja' ? `出典${streamSources.length}件` : `${streamSources.length} sources` }
    : {};
  const panelForegroundItems: { id: string; title: string; meta?: string }[] = [];
  if (imagePhase) {
    panelForegroundItems.push({ id: 'image', title: imagePhaseText });
  } else if (isLoading && researchRun) {
    panelForegroundItems.push({ id: 'chat', title: sheetStageTitle(researchStageText), ...sourcesMeta });
  } else if (isLoading) {
    panelForegroundItems.push({ id: 'chat', title: sheetStageTitle(waitingText), ...sourcesMeta });
  }
  const panelAgentFallback = agentActivity && agentActivityFresh && agentActivity.active
    ? {
      title: agentActivity.stepTitle ?? (language === 'ja' ? 'エージェントの作業' : 'Agent work'),
      currentStep: agentActivity.currentStep,
      totalSteps: agentActivity.totalSteps,
      ...(agentActivity.steps && agentActivity.steps.length > 0 ? { steps: agentActivity.steps as readonly OrinPanelLocalStep[] } : {}),
    }
    : null;
  const panelLastCompletedChat = lastCompletedWork
    ? { label: lastCompletedWork.label, at: lastCompletedWork.at }
    : null;
  const panelLastCompletedAgent = agentActivity && agentActivity.outcome === 'completed'
    ? {
      label: language === 'ja' ? 'エージェントの作業' : 'Agent work',
      at: agentActivity.updatedAt,
      ...(agentActivity.steps && agentActivity.steps.length > 0 ? { steps: agentActivity.steps as readonly OrinPanelLocalStep[] } : {}),
    }
    : null;
  const toggleWorkSheet = () => {
    if (!workSheetOpen) setOrinJoySignal((current) => current + 1);
    setWorkSheetOpen((current) => !current);
  };
  // Q7-02: the panel's 「資料を作る」 entrance, reused by the
  // sidebar's documents row (weekly #7, 2026-12-07). Document
  // generation is a current feature; the entrance lands the
  // consultation draft in the composer and focuses it, instead of
  // only closing the panel. An existing draft the user typed is
  // never overwritten.
  const focusDocumentsTheme = (draft: string) => {
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      // 下書きの最初の空欄（テーマ：）へカーソルを置き、そのまま
      // 打ち始められるようにする（外部検査P0、2026-12-16）。
      // 既存の下書きの後ろへ追加した場合も、追加した側の空欄へ置く。
      const marker = draft.includes('テーマ：') ? 'テーマ：' : draft.includes('Theme: ') ? 'Theme: ' : null;
      if (marker && textarea.value.includes(draft)) {
        const cursor = textarea.value.lastIndexOf(marker) + marker.length;
        textarea.setSelectionRange(cursor, cursor);
      }
    });
  };
  const handleOpenDocuments = (draft: string) => {
    if (!inputText.trim()) {
      setDocumentsPendingDraft(null);
      setComposerMode('documents');
      setInputText(draft);
      focusDocumentsTheme(draft);
      return;
    }
    if (inputText.includes(draft)) {
      // 既にテンプレートが入っている場合は空欄へ移動するだけ。
      setDocumentsPendingDraft(null);
      setComposerMode('documents');
      focusDocumentsTheme(draft);
      return;
    }
    // 下書きがあるときは上書きしない。ただし無言だと資料ボタンが
    // 無反応に見えるため、残したことを通知し、後ろへ追加できる
    // 選択肢を入力欄の上に表示する（2026-12-23 巡回欠陥）。
    setDocumentsPendingDraft(draft);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };
  const appendDocumentsDraft = () => {
    if (!documentsPendingDraft) return;
    const draft = documentsPendingDraft;
    setDocumentsPendingDraft(null);
    setComposerMode('documents');
    setInputText((current) => (current.trim() ? `${current.trimEnd()}\n\n${draft}` : draft));
    focusDocumentsTheme(draft);
  };
  const resolvePendingStarterChip = (choice: 'replace' | 'keep' | 'append') => {
    if (!pendingStarterChip) return;
    const { prompt, mode } = pendingStarterChip;
    setPendingStarterChip(null);
    // どの選択でも、解決時に候補チップのモードを付与する（メールはなし）。
    setComposerMode(mode);
    if (choice === 'replace') setInputText(prompt);
    if (choice === 'append') {
      setInputText((current) => (current.trim() ? `${current.trimEnd()}\n\n${prompt}` : prompt));
    }
    // どの選択でも即送信しない。入力欄で確認してから送る形に統一する。
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };
  // P1-7第2段：＋メニューでのモード付与／解除（トグル・排他）。
  // 下書き・添付には一切触れない。
  const toggleModeFromMenu = (mode: ComposerMode) => {
    setComposerMode((current) => toggleComposerMode(current, mode));
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };
  // 候補チップ（中核フロー1タップ化）：完成文のニュースは1タップで
  // 調査送信、画像は1タップでプロンプト入りパネルを開く（生成自体は
  // パネル確認のまま）。記入雛形・添付あり・生成中・オフライン・
  // 画像編集中は従来どおり入力欄へ入れるだけに倒し、書きかけと
  // 競合する場合は現行の3択確認を維持する（無警告上書き・無言の
  // 添付落とし・キューへの機械文積みをしない）。
  const handleStarterChip = (chip: { prompt: string; icon: 'news' | 'proposal' | 'image' | 'mail'; editBeforeSend?: boolean }) => {
    const mode = starterChipMode(chip.icon);
    const draftConflicts = inputText.trim()
      ? (chip.editBeforeSend ? !inputText.includes(chip.prompt) : inputText.trim() !== chip.prompt)
      : false;
    const action = resolveStarterChipAction({
      icon: chip.icon,
      editBeforeSend: chip.editBeforeSend,
      draftConflicts,
      attachmentCount: attachments.length,
      isLoading,
      isOffline,
      imageEditActive: Boolean(imageEditTarget),
    });
    if (action === 'confirm-draft') {
      setPendingStarterChip({ prompt: chip.prompt, mode });
      window.requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }
    if (action === 'send-research') {
      // 調査送信は researchOverride で明示し、モードチップは残さない。
      // 入力欄は handleSend 側の通常送信と同じく空になる。
      setComposerMode(null);
      void handleSend(chip.prompt, false, undefined, true);
      return;
    }
    if (action === 'open-image-panel') {
      // パネル側の下書き・上書き確認は現行経路のまま。入力欄にも
      // プロンプトを残し、パネルを閉じても下書きが消えないようにする。
      setComposerMode(null);
      setInputText(chip.prompt);
      openImagePanelWithDraft(chip.prompt);
      return;
    }
    setComposerMode(mode);
    if (!inputText.includes(chip.prompt)) setInputText(chip.prompt);
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      if (chip.editBeforeSend) {
        const marker = ['テーマ：', '相手：', 'Theme: ', 'Recipient: '].find((candidate) => chip.prompt.includes(candidate)) ?? '';
        const cursor = textarea.value.indexOf(marker) + marker.length;
        if (cursor >= marker.length) textarea.setSelectionRange(cursor, cursor);
      }
    });
  };
  // コンポーザー送信（送信ボタン／Enter共通）の振り分け入口。
  // 他経路（キュー排出・音声会話・再試行・調整・成果物等）の
  // handleSend 呼び出しは不変で、ここを通らない。
  const handleComposerSend = () => {
    const decision = resolveComposerSend({
      mode: composerMode,
      text: inputText,
      attachmentCount: attachments.length,
      isLoading,
      isOffline,
    });
    if (decision.action === 'blocked') return;
    if (decision.action === 'agent') {
      if (!onOpenAgent) return;
      // 自動実行は開始しない。依頼文を持って遷移し、計画確認から始める。
      // 下書きは保持し、モードだけ外す。
      setComposerMode(null);
      onOpenAgent(draftForHandoff());
      return;
    }
    if (decision.action === 'coding') {
      if (!onOpenCoding) return;
      setComposerMode(null);
      onOpenCoding(draftForHandoff());
      return;
    }
    if (decision.action === 'image') {
      // 画像パネルを開き、入力文をプロンプトとして渡す（下書き引き継ぎ
      // 確認は openImagePanelWithDraft の現行経路のまま）。
      setComposerMode(null);
      openImagePanelWithDraft();
      return;
    }
    if (decision.action === 'documents') {
      setComposerMode(null);
      void handleSend(undefined, false, undefined, false);
      return;
    }
    if (decision.action === 'research') {
      void handleSend(undefined, false, undefined, true);
      return;
    }
    void handleSend();
  };
  // サイドバーの資料項目（週次第3回 欠陥#7）からの「開く」要求は、
  // 画像項目と同じ信号型で受ける。PersonalEditionApp がチャットへ
  // 遷移してから信号を上げるため、この画面が hidden の間も要求は
  // 届く。
  // 日次巡回 2026-12-21：資料テンプレートは未編集のまま別画面へ
  // 移ったら入力欄から外す。チャットは hidden でマウントされた
  // ままのため、放置すると戻った時に未編集テンプレートが残り、
  // 誤送信や下書きと見間違える。利用者が書き足した下書き
  // （テンプレートと完全一致しないもの）は消さない。
  useEffect(() => {
    if (chatVisible) return;
    if (inputTextRef.current === DOCUMENTS_DRAFT_JA || inputTextRef.current === DOCUMENTS_DRAFT_EN) {
      setInputText('');
      setComposerMode((current) => (current === 'documents' ? null : current));
    }
  }, [chatVisible]);
  const observedDocumentsSignal = useRef(documentsSignal);
  useEffect(() => {
    if (observedDocumentsSignal.current === documentsSignal) return;
    observedDocumentsSignal.current = documentsSignal;
    handleOpenDocuments(language === 'en' ? DOCUMENTS_DRAFT_EN : DOCUMENTS_DRAFT_JA);
  }, [documentsSignal]);
  const removeQueuedRequest = (id: string) => { forgetOutboxEntry(id); updateQueue((current) => current.filter((item) => item.id !== id)); };
  const sendQueuedRequestNow = (item: QueuedChatRequest) => {
    if (isLoading || isOffline) return;
    removeQueuedRequest(item.id);
    // Same image-intent restore as the automatic drain (see
    // scheduleQueueDrain): a manually sent clarification answer must also
    // re-enter the raster path instead of becoming plain chat.
    if (item.imageRequest && pendingImageRequestRef.current === null) {
      pendingImageRequestRef.current = item.imageRequest;
    }
    void handleSend(item.text, false, item.attachments, item.research ?? false, item.displayContent, item.refinementOfPreviousAnswer);
  };
  const queuedRequestSummary = (item: QueuedChatRequest) => {
    const firstLine = (item.displayContent ?? item.text).trim().split('\n').find((line) => line.trim()) ?? '';
    if (firstLine) return firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine;
    return item.attachments.map((attachment) => attachment.name).join(', ');
  };
  const orinPanelQueued = queuedRequests.map((item) => ({ id: item.id, summary: queuedRequestSummary(item) }));
  // サイドバーの画像項目（シェル側）の可否は、＋メニューの「画像生成」
  // と同一条件（画像編集中／応答生成中／オフライン）で決まる。その材料
  // はこの画面の中にあるため、変化した時だけシェルへ知らせる（作業
  // 状態の通知と同じ型。デザイン是正バッチ6、仕様B §3.4）。
  const imagePanelAvailabilityKeyRef = useRef('');
  useEffect(() => {
    if (!onImagePanelAvailabilityChange) return;
    const reason = imageEditTarget ? 'editing' as const : isLoading ? 'generating' as const : isOffline ? 'offline' as const : null;
    const key = reason ?? 'available';
    if (imagePanelAvailabilityKeyRef.current === key) return;
    imagePanelAvailabilityKeyRef.current = key;
    onImagePanelAvailabilityChange({ disabled: reason !== null, reason });
  });
  // 「残っている依頼」ページ（シェル側）へ材料を知らせる。内容が
  // 変わった時だけ知らせる（毎描画の新しい配列で親を再描画しない）。
  const orinWorkStateKeyRef = useRef('');
  useEffect(() => {
    if (!onOrinWorkStateChange) return;
    const state: OrinPanelWorkState = {
      foregroundItems: panelForegroundItems,
      agentFallbackItem: panelAgentFallback,
      queuedRequests: orinPanelQueued,
    };
    const key = JSON.stringify(state);
    if (orinWorkStateKeyRef.current === key) return;
    orinWorkStateKeyRef.current = key;
    onOrinWorkStateChange(state);
  });
  // 失敗した交換の assistant 返答かどうか。調査の拒否・確認できずの
  // 表示と、未検証のまま残った部分回答が対象。検証済みの回答
  // （調査の部分着地 researchFallback を含む）は実質を含むため残す。
  const isFailedExchangeAssistant = (message: ConversationMessage): boolean => {
    if (message.role !== 'assistant') return false;
    if (message.researchError || message.researchHeld) return true;
    return message.deliveryState !== 'verified';
  };

  // 再試行は失敗した交換の置き換え。末尾の失敗した返答と、それに
  // 先立つ再試行対象の user 発言を落としてから送り直す（Q6-03）。
  // 同じ質問の失敗が重なっている場合（修正前の重複状態）は、
  // その質問の失敗した交換をすべて落とす。
  const dropFailedChatExchange = (retryText: string, retryDisplayContent?: string) => {
    updateMessages((current) => {
      const next = [...current];
      for (;;) {
        while (next.length > 0 && isFailedExchangeAssistant(next[next.length - 1]!)) next.pop();
        const last = next[next.length - 1];
        if (last?.role === 'user' && (last.content.trim() === retryText.trim()
          || (retryDisplayContent !== undefined && last.displayContent === retryDisplayContent))) {
          next.pop();
          continue;
        }
        break;
      }
      return next;
    });
  };

  const handleRetryFailedChat = () => {
    if (!failedChatRequest || isLoading || isOffline) return;
    const retryText = failedChatRequest.text;
    const retryDisplayContent = failedChatRequest.displayContent;
    const retryRefinementOfPreviousAnswer = failedChatRequest.refinementOfPreviousAnswer;
    setFailedChatRequest(null);
    setAttachmentError('');
    setIsSafeWaiting(false);
    // 再試行は失敗した交換の置き換え。末尾の失敗した返答と再試行
    // 対象の user 発言を落としてから送り直す（Q6-03）。
    dropFailedChatExchange(retryText, retryDisplayContent);
    void handleSend(retryText, false, undefined, false, retryDisplayContent, retryRefinementOfPreviousAnswer);
  };
  // 失敗した送信文を編集し直す入口。入力欄へ戻し、再送時は失敗した
  // 発言を再利用する印（restoredFailureDraftRef）を付けるので、
  // 同じ文のまま送っても会話に二重に積まれない。
  const handleEditFailedChat = () => {
    if (!failedChatRequest || isLoading) return;
    restoredFailureDraftRef.current = failedChatRequest.text;
    setInputText(failedChatRequest.text);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };
  const requestImageEdit = async (image: GeneratedImageMessage) => {
    if (isLoading || isOffline) return;
    let sourcePrompt = image.prompt?.trim() ?? '';
    if (!sourcePrompt) {
      const stored = await loadRasterAssetV15(image.assetId);
      if (stored.status === 'ready' && stored.entry) sourcePrompt = stored.entry.prompt.trim();
    }
    const editPrompt = buildRasterGuidedEditPrompt(sourcePrompt);
    if (!editPrompt) {
      setAttachmentError(language === 'en'
        ? 'The content of the original image could not be read back from this device.'
        : '元の画像の内容をこの端末から読み戻せませんでした。');
      setIsSafeWaiting(true);
      return;
    }
    pendingImageRequestRef.current = {
      prompt: editPrompt,
      questions: [],
      relation: 'edited-from',
      parentId: image.assetId,
      referenceAssetId: image.typographyOverlay && image.parentId ? image.parentId : image.assetId,
      width: image.width,
      height: image.height,
    };
    setAttachments([]);
    setAttachmentError('');
    setIsSafeWaiting(false);
    setComposerMode(null);
    setImageEditTarget({ assetId: image.assetId, shortSha: image.sha256.slice(0, 12) });
    setInputText('');
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };
  const cancelImageEdit = () => {
    pendingImageRequestRef.current = null;
    setImageEditTarget(null);
    setInputText('');
    setAttachmentError('');
    setIsSafeWaiting(false);
  };
  const requestImageVariation = async (image: GeneratedImageMessage) => {
    if (isLoading || isOffline) return;
    setImageEditTarget(null);
    let sourcePrompt = image.prompt?.trim() ?? '';
    if (!sourcePrompt) {
      const stored = await loadRasterAssetV15(image.assetId);
      if (stored.status === 'ready' && stored.entry) sourcePrompt = stored.entry.prompt.trim();
    }
    if (!sourcePrompt) {
      setAttachmentError(language === 'en'
        ? 'The content of the original image could not be read back from this device.'
        : '元の画像の内容をこの端末から読み戻せませんでした。');
      setIsSafeWaiting(true);
      return;
    }
    const variationPrompt = buildRasterVariationPrompt(sourcePrompt);
    if (!variationPrompt) return;
    pendingImageRequestRef.current = {
      prompt: variationPrompt,
      questions: [],
      relation: 'variation',
      parentId: image.assetId,
      referenceAssetId: image.typographyOverlay && image.parentId ? image.parentId : image.assetId,
      width: image.width,
      height: image.height,
    };
    await handleSend(language === 'en' ? 'Create another variation of this image.' : 'この画像の別案を作ってください。');
  };

  const composerMenuRef = useRef<HTMLDetailsElement>(null);
  const closeComposerMenu = (target: HTMLElement) => target.closest('details')?.removeAttribute('open');
  useEffect(() => {
    const dismissOnOutsidePointer = (event: PointerEvent) => {
      const menu = composerMenuRef.current;
      const target = event.target;
      if (!menu?.open || !(target instanceof Node) || menu.contains(target)) return;
      menu.removeAttribute('open');
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      const menu = composerMenuRef.current;
      if (event.key !== 'Escape' || !menu?.open) return;
      menu.removeAttribute('open');
      menu.querySelector<HTMLElement>('summary')?.focus();
    };
    document.addEventListener('pointerdown', dismissOnOutsidePointer);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOnOutsidePointer);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, []);
  // Voice input (PR-V3, dictation): the transcription is only ever
  // placed in the composer for the user to review and send
  // themselves — this wiring has no path that sends a message.
  // That stays: the mic button is a text-entry aid, not the
  // conversation door (see the conversation wiring below).
  const voiceInput = useVoiceInput({
    onTranscript: (text) => {
      setInputText((current) => appendVoiceTranscript(current, text));
      textareaRef.current?.focus();
    },
  });
  // Voice conversation (VC-2, direct send — owner 2026-11-27): a
  // finalized utterance is sent at once through the exact same
  // send pipeline as the owner's own send action; it never lands
  // in the composer and no tap stands in the loop. Offline the
  // utterance is refused (dropped with a notice by the controller)
  // rather than parked in the outbox to be sent later, silently —
  // a spoken turn belongs to the moment it was spoken.
  useEffect(() => {
    setVoiceConversationUtteranceHandler((text) => {
      if (isOfflineRef.current) return false;
      const send = handleSendRef.current;
      if (!send) return false;
      // The explicit voiceConversationTurn field marks this send as
      // a spoken conversation turn, so the server appends the
      // conversation brevity instruction (voiceConversationTurn.ts)
      // — identified by the field, never by scanning the text.
      void send(text, false, undefined, undefined, undefined, false, false, true);
      return true;
    });
    return () => {
      setVoiceConversationUtteranceHandler(null);
      voiceConversation.stopConversation();
    };
  }, []);
  // Turn-taking glue: a new owner message hands the floor to the
  // answer, and a newly completed final answer (not an error, not
  // a held "could not confirm" landing, not mid-stream) is offered
  // to the conversation controller, which speaks its summary only
  // while conversation mode is on. Research answers are spoken
  // too (owner's real-device finding, 2026-11-28): for a research
  // message the content IS the report body, while the sources
  // live in the structured research field — so the spoken summary
  // is built from the answer text exactly like a normal answer
  // and the source list is never read aloud. Failures and held
  // landings settle the floor unspoken. History present at mount
  // is recorded silently, never spoken.
  const voiceTurnWatchRef = useRef<{ initialized: boolean; lastUserId: string | null; lastAssistantId: string | null }>({
    initialized: false,
    lastUserId: null,
    lastAssistantId: null,
  });
  useEffect(() => {
    const watch = voiceTurnWatchRef.current;
    let lastUser: ConversationMessage | undefined;
    let lastAssistant: ConversationMessage | undefined;
    for (let index = messages.length - 1; index >= 0 && (!lastUser || !lastAssistant); index -= 1) {
      const message = messages[index]!;
      if (!lastUser && message.role === 'user') lastUser = message;
      if (!lastAssistant && message.role === 'assistant') lastAssistant = message;
    }
    if (!watch.initialized) {
      watch.initialized = true;
      watch.lastUserId = lastUser?.id ?? null;
      watch.lastAssistantId = lastAssistant?.id ?? null;
      return;
    }
    if (lastUser && lastUser.id !== watch.lastUserId) {
      watch.lastUserId = lastUser.id;
      voiceConversation.notifyUserSent();
    }
    if (!isLoading && lastAssistant && lastAssistant.id !== watch.lastAssistantId) {
      watch.lastAssistantId = lastAssistant.id;
      if (!lastAssistant.researchError && !lastAssistant.researchHeld && lastAssistant.deliveryState !== 'error' && lastAssistant.content.trim()) {
        voiceConversation.notifyAnswerReady(lastAssistant.id, lastAssistant.content);
      } else {
        // An answer that will not be spoken still has to settle
        // the conversation's floor: without this, an error or
        // held answer leaves the controller waiting in
        // 'thinking' and the voice loop silently stops.
        voiceConversation.notifyAnswerSettled();
      }
    }
  }, [messages, isLoading]);
  const voiceNoticeText = voiceInput.notice === 'permission-denied' ? t.voicePermissionDenied
    : voiceInput.notice === 'unsupported' ? t.voiceUnsupported
    : voiceInput.notice === 'daily-limit' ? t.voiceDailyLimit
    : voiceInput.notice === 'unavailable' ? t.voiceUnavailable
    : t.voiceFailed;
  const composerSendDecision = resolveComposerSend({ mode: composerMode, text: inputText, attachmentCount: attachments.length, isLoading, isOffline });
  const composerModeHintText = composerModeHint(composerMode, composerSendDecision.reason, language === 'en' ? 'en' : 'ja');
  const composerModeMetaValue = composerMode ? composerModeMeta(composerMode, language === 'en' ? 'en' : 'ja') : null;
  // 添付境界の送信前明示（ガード境界自体は不変）：画像は送信されず、
  // 引き継ぎモードへはファイル名だけ、テキスト本文は個人情報
  // チェックを通った場合だけ使われることを、添付した時点で示す。
  const attachmentBoundaryNoteText = attachmentBoundaryNote({
    kinds: attachments.map((attachment) => attachment.kind),
    mode: composerMode,
    language: language === 'en' ? 'en' : 'ja',
  });
  // モードプリセット行：＋メニュー（2タップ）を経ず1タップで付け外し。
  // 入力カード内の1段（横スクロール）に置き、候補チップと入力欄の
  // 間隔・会話画面の高さ契約を崩さない。
  // 遷移先が無いモード（agent/coding の受け口なし）は＋メニューと
  // 同じく出さない。
  const composerPresetModes = COMPOSER_PRESET_MODES.filter((mode) => (
    (mode !== 'agent' || onOpenAgent) && (mode !== 'coding' || onOpenCoding)
  ));
  // 配置：ホームでは入力欄の上の1段行（全モードが見える）、会話中は
  // 入力カードの操作レール内ストリップ（高さを増やさず、プレゼンス
  // のドック契約を崩さない）。どちらも1タップで付け外しできる。
  // 表示は短い名前、読み上げ・title は正式名＋送信先説明。
  const composerPresetShortLabel = (mode: ComposerMode): string => {
    const ja = language === 'ja';
    switch (mode) {
      case 'research': return ja ? '調べる' : 'Research';
      case 'agent': return ja ? 'おまかせ' : 'Agent';
      case 'coding': return ja ? 'コード' : 'Code';
      case 'image': return ja ? '画像' : 'Image';
      case 'documents': return ja ? '資料' : 'Docs';
    }
  };
  const renderComposerPresetRow = (className: string) => (
    <div data-testid="composer-preset-row" role="group" aria-label={language === 'ja' ? 'モードを選ぶ' : 'Choose a mode'} className={className}>
      {composerPresetModes.map((mode) => {
        const meta = composerModeMeta(mode, language === 'en' ? 'en' : 'ja');
        const active = composerMode === mode;
        return (
          <button
            key={mode}
            type="button"
            data-testid={`composer-preset-${mode}`}
            aria-pressed={active}
            aria-label={`${language === 'ja' ? 'モード' : 'Mode'}: ${meta.label}`}
            title={`${meta.label} · ${meta.description}`}
            disabled={Boolean(imageEditTarget)}
            onClick={() => toggleModeFromMenu(mode)}
            className={`${active ? 'origin-primary-button' : 'origin-secondary-button'} inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50`}
          >
            {composerPresetShortLabel(mode)}
          </button>
        );
      })}
    </div>
  );
  const composer = <><input ref={fileInputRef} type="file" multiple aria-label={t.attachFile} className="sr-only" accept="image/*,text/*,.md,.json,.csv,.ts,.tsx,.js,.jsx,.css,.html,.svg,.xml,.yml,.yaml" onChange={(event) => { void attachFiles(event.target.files); event.target.value = ''; }} />{pendingStarterChip && <div data-testid="starter-chip-draft-notice" role="status" className="origin-surface-muted mb-2 flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm"><span className="min-w-0 font-semibold">{language === 'ja' ? '入力中の文章があります。どうしますか？' : 'You have text in progress. What would you like to do?'}</span><span className="flex shrink-0 flex-wrap gap-2"><button type="button" data-testid="starter-chip-replace" onClick={() => resolvePendingStarterChip('replace')} className="origin-secondary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{language === 'ja' ? '置き換える' : 'Replace'}</button><button type="button" data-testid="starter-chip-keep" onClick={() => resolvePendingStarterChip('keep')} className="origin-secondary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{language === 'ja' ? '今の下書きを残す' : 'Keep my draft'}</button><button type="button" data-testid="starter-chip-append" onClick={() => resolvePendingStarterChip('append')} className="origin-primary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{language === 'ja' ? '追記する' : 'Append'}</button></span></div>}{documentsPendingDraft && <div data-testid="documents-draft-notice" role="status" className="origin-surface-muted mb-2 flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm"><span className="min-w-0 font-semibold">{language === 'ja' ? '入力中の文章を残しました。テンプレートは上書きしていません。' : 'Your current text was kept. The template was not inserted over it.'}</span><span className="flex shrink-0 gap-2"><button type="button" data-testid="documents-draft-append" onClick={appendDocumentsDraft} className="origin-primary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{language === 'ja' ? '後ろに追加' : 'Append'}</button><button type="button" data-testid="documents-draft-dismiss" onClick={() => setDocumentsPendingDraft(null)} className="origin-secondary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{t.close}</button></span></div>}{composerMode && composerModeMetaValue && <div className="mb-2 flex flex-wrap items-center gap-2"><span data-testid="composer-mode-chip" {...(composerMode === 'research' ? { 'data-research-mode': 'true' } : {})} role="status" className="origin-surface-muted inline-flex min-h-11 max-w-full items-center gap-1 rounded-full py-1 pl-3 pr-1 text-sm"><span className="min-w-0 truncate font-semibold">{composerModeMetaValue.label} · {composerModeMetaValue.description}</span><button type="button" aria-label={language === 'ja' ? 'モードを外す' : 'Remove mode'} title={language === 'ja' ? 'モードを外す' : 'Remove mode'} onClick={() => setComposerMode(null)} className="origin-secondary-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full px-2 text-sm font-semibold"><X aria-hidden="true" size={18} /></button></span>{composerModeHintText && <span data-testid="composer-mode-hint" role="status" className="origin-muted min-w-0 text-[13px] leading-5">{composerModeHintText}</span>}</div>}{imageEditTarget && <div data-testid="image-edit-mode" role="status" className="origin-surface-muted mb-2 flex min-h-11 items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm"><span className="min-w-0 truncate font-semibold">{language === 'ja' ? '画像編集モード · 変えたいところを書いてください' : 'Image edit mode · describe what to change'}</span><button type="button" onClick={cancelImageEdit} className="origin-secondary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{language === 'ja' ? 'モードをやめる' : 'Exit mode'}</button></div>}{voiceInput.privacyPromptVisible && <div data-testid="voice-privacy-notice" role="status" className="origin-surface-muted mb-2 flex min-h-11 items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm"><span className="min-w-0 font-semibold">{t.voicePrivacyNotice}</span><span className="flex shrink-0 gap-2"><button type="button" onClick={voiceInput.dismissPrivacyNotice} className="origin-secondary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{t.voiceCancel}</button><button type="button" onClick={voiceInput.confirmPrivacyNotice} className="origin-primary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{t.voicePrivacyStart}</button></span></div>}{voiceInput.phase === 'recording' && <div data-testid="voice-recording" role="status" className="origin-surface-muted mb-2 flex min-h-11 items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm"><span className="flex min-w-0 items-center gap-2 font-semibold"><span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-[var(--danger)]" />{t.voiceRecording} {formatVoiceElapsed(voiceInput.elapsedSeconds)}</span><span className="flex shrink-0 gap-2"><button type="button" onClick={voiceInput.cancelRecording} className="origin-secondary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{t.voiceCancel}</button><button type="button" onClick={voiceInput.finishRecording} className="origin-primary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{t.voiceFinish}</button></span></div>}{voiceInput.phase === 'transcribing' && <div data-testid="voice-transcribing" role="status" className="origin-surface-muted mb-2 flex min-h-11 items-center px-3 py-2 text-sm"><span className="font-semibold">{t.voiceTranscribing}</span></div>}{voiceInput.notice && <div data-testid="voice-notice" role="alert" className="origin-surface-muted mb-2 flex min-h-11 items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm"><span className="min-w-0 font-semibold">{voiceNoticeText}</span><button type="button" onClick={voiceInput.clearNotice} className="origin-secondary-button min-h-11 shrink-0 px-3 text-sm font-semibold">{t.close}</button></div>}<VoiceConversationBar language={language} guideVisible={messages.length === 0} /><GestureControl />{isOffline && <p data-testid="origin-offline-status" role="status" className="origin-muted mb-1.5 text-center text-[13px] leading-4">{t.offlineNotice}</p>}<p role="status" aria-live="polite" className="sr-only">{queueNotice}</p>{queuedRequests.length > 0 && <div data-testid="origin-send-queue" aria-label={t.queueLabel} className="mb-2 flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold text-[var(--accent-primary)]">{t.queueLabel}</span>{queuedRequests.map((item) => { const summary = queuedRequestSummary(item); return <span key={item.id} data-testid="origin-send-queue-chip" className="origin-surface-muted flex max-w-full items-center gap-1.5 rounded-[var(--radius-control)] py-1 pl-2.5 pr-1"><span className="min-w-0 truncate">{summary}</span>{item.attachments.length > 0 && <span aria-label={t.attachedFiles} className="inline-flex shrink-0 items-center gap-0.5"><Paperclip aria-hidden="true" size={14} strokeWidth={2} />{item.attachments.length}</span>}<button type="button" data-testid="origin-send-queue-send-now" aria-label={`${t.queueSendNow}: ${summary}`} title={t.queueSendNow} disabled={isLoading || isOffline} onClick={() => sendQueuedRequestNow(item)} className="origin-secondary-button inline-flex min-h-11 min-w-11 items-center justify-center px-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"><Play aria-hidden="true" size={16} strokeWidth={2} /></button><button type="button" data-testid="origin-send-queue-remove" aria-label={`${t.queueRemove}: ${summary}`} title={t.queueRemove} onClick={() => removeQueuedRequest(item.id)} className="origin-secondary-button inline-flex min-h-11 min-w-11 items-center justify-center px-2 text-sm font-semibold"><X aria-hidden="true" size={18} /></button></span>; })}</div>}{messages.length === 0 && inputText.trim().length > 0 && renderComposerPresetRow('mb-2 flex flex-nowrap items-center gap-1.5 overflow-x-auto')}<div onDragOver={(event) => { event.preventDefault(); setIsDragging(true); }} onDragLeave={() => setIsDragging(false)} onDrop={handleDrop} className={`origin-composer origin-surface flex flex-col gap-1 rounded-[var(--radius-composer)] border p-1.5 transition sm:p-2 focus-within:border-[var(--accent-primary)] ${messages.length ? 'origin-composer--compact' : ''} ${isDragging ? 'ring-2 ring-[var(--accent-primary)]' : ''} ${isComposing ? 'origin-composer--composing' : ''}`}><OriginComposer mobileEnterNewline autoResize={{ min: 44, max: 176 }} ref={textareaRef} aria-label={messages.length ? t.sendRequest : t.startRequest} aria-describedby="origin-chat-guidance" data-testid={messages.length ? 'origin-chat-request' : 'origin-home-request'} value={inputText} onChange={(event) => setInputText(event.target.value)} onCompositionStart={() => setIsComposing(true)} onCompositionEnd={() => setIsComposing(false)} onKeyDown={(event) => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; if (event.key === 'Escape' && composerMode) { event.preventDefault(); setComposerMode(null); return; } if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); handleComposerSend(); } }} placeholder={imageEditTarget ? (language === 'ja' ? '例：背景だけを深いネイビーに変更して' : 'Example: change only the background to deep navy') : composerModeMetaValue ? composerModeMetaValue.placeholder : messages.length ? t.chatPlaceholder : t.homePlaceholder} rows={1} className="origin-input max-h-[176px] min-h-[44px] min-w-0 w-full resize-none bg-transparent px-2 py-3 text-base leading-7 focus:outline-none sm:px-3" /><div className="flex items-center gap-1"><VoiceConversationEntry language={language} /><details ref={composerMenuRef} data-testid="origin-add-menu" className="origin-add-menu relative shrink-0">
  <summary data-testid="origin-add-menu-toggle" onClick={(event) => { event.preventDefault(); const details = event.currentTarget.parentElement; if (details instanceof HTMLDetailsElement) details.open = !details.open; }} aria-label={language === 'ja' ? '追加メニュー' : 'Add menu'} className="inline-flex h-11 min-h-11 w-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-full text-2xl leading-none transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] dark:hover:bg-white/10">＋</summary>
  <div role="menu" aria-label={language === 'ja' ? '追加機能' : 'Additional tools'} className="origin-add-menu__panel absolute bottom-14 left-0 z-50 grid min-w-64 gap-1 p-2">
    <button type="button" role="menuitem" aria-label={language === 'ja' ? '画像を生成' : 'Generate an image'} aria-describedby="origin-add-menu-image-description" aria-pressed={composerMode === 'image'} disabled={Boolean(imageEditTarget)} onClick={(event) => { closeComposerMenu(event.currentTarget); toggleModeFromMenu('image'); }} className="origin-add-menu__item flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"><ImagePlus aria-hidden="true" size={20} strokeWidth={2} className="origin-add-menu__icon" /><span className="origin-add-menu__text"><span className="origin-add-menu__label">{language === 'ja' ? '画像を生成' : 'Generate an image'}</span><span id="origin-add-menu-image-description" className="origin-add-menu__description">{t.addMenuImageDescription}</span></span></button>
    <button type="button" role="menuitem" aria-label={language === 'ja' ? 'ファイルを添付' : 'Attach file'} aria-describedby="origin-add-menu-attach-description" disabled={Boolean(imageEditTarget)} onClick={(event) => { closeComposerMenu(event.currentTarget); fileInputRef.current?.click(); }} className="origin-add-menu__item flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"><Paperclip aria-hidden="true" size={20} strokeWidth={2} className="origin-add-menu__icon" /><span className="origin-add-menu__text"><span className="origin-add-menu__label">{language === 'ja' ? 'ファイルを添付' : 'Attach file'}</span><span id="origin-add-menu-attach-description" className="origin-add-menu__description">{t.addMenuAttachDescription}</span></span></button>
    <button type="button" role="menuitem" aria-label={language === 'ja' ? '詳しく調べる' : 'Research deeply'} aria-describedby="origin-add-menu-research-description" aria-pressed={composerMode === 'research'} disabled={Boolean(imageEditTarget)} onClick={(event) => { closeComposerMenu(event.currentTarget); toggleModeFromMenu('research'); }} className="origin-add-menu__item flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"><Search aria-hidden="true" size={20} strokeWidth={2} className="origin-add-menu__icon" /><span className="origin-add-menu__text"><span className="origin-add-menu__label">{language === 'ja' ? '詳しく調べる' : 'Research deeply'}</span><span id="origin-add-menu-research-description" className="origin-add-menu__description">{t.addMenuResearchDescription}</span></span></button>
    {onOpenAgent && <button type="button" role="menuitem" aria-label={language === 'ja' ? 'ピクセルにおまかせ' : 'Delegate to agent'} aria-describedby="origin-add-menu-agent-description" aria-pressed={composerMode === 'agent'} disabled={Boolean(imageEditTarget)} onClick={(event) => { closeComposerMenu(event.currentTarget); toggleModeFromMenu('agent'); }} className="origin-add-menu__item flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"><Bot aria-hidden="true" size={20} strokeWidth={2} className="origin-add-menu__icon" /><span className="origin-add-menu__text"><span className="origin-add-menu__label">{language === 'ja' ? 'ピクセルにおまかせ' : 'Delegate to agent'}</span><span id="origin-add-menu-agent-description" className="origin-add-menu__description">{t.addMenuAgentDescription}</span></span></button>}
    {onOpenCoding && <button type="button" role="menuitem" aria-label={language === 'ja' ? 'コード' : 'Code'} aria-describedby="origin-add-menu-code-description" aria-pressed={composerMode === 'coding'} disabled={Boolean(imageEditTarget)} onClick={(event) => { closeComposerMenu(event.currentTarget); toggleModeFromMenu('coding'); }} className="origin-add-menu__item flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10"><CodeXml aria-hidden="true" size={20} strokeWidth={2} className="origin-add-menu__icon" /><span className="origin-add-menu__text"><span className="origin-add-menu__label">{language === 'ja' ? 'コード' : 'Code'}</span><span id="origin-add-menu-code-description" className="origin-add-menu__description">{t.addMenuCodeDescription}</span></span></button>}
    {/* 「作る」はオーナー決定（2026-11-12）で「+」メニューから隠した（機能は残す・可逆）。
        パネル本体と、会話で明示した依頼から開く経路（isDirectCreativeWorkspaceRequest）は残っている。 */}
  </div>
</details>{messages.length > 0 ? renderComposerPresetRow('flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto') : <span aria-hidden="true" className="flex-1" />}{voiceInput.availability === 'available' && <button type="button" data-testid="voice-input-button" aria-label={t.voiceInput} title={t.voiceInput} onClick={voiceInput.pressMic} disabled={isOffline || voiceInput.phase === 'transcribing'} className={`inline-flex h-11 min-h-11 w-11 min-w-11 shrink-0 items-center justify-center rounded-full transition hover:bg-[var(--bg-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-50 ${voiceInput.phase === 'recording' ? 'text-[var(--danger)]' : ''}`}><Mic aria-hidden="true" size={20} strokeWidth={2} /></button>}{isLoading ? <>{composerMode === 'agent' || composerMode === 'coding' || composerMode === 'image' || composerMode === 'documents' ? <button type="button" data-testid={messages.length ? 'send-request-button' : 'start-request-button'} aria-label={messages.length ? t.sendRequest : t.startRequest} title={composerModeHintText ?? (messages.length ? t.sendRequest : t.startRequest)} disabled className="origin-primary-button origin-brand-button inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-0 disabled:cursor-not-allowed disabled:opacity-50" aria-describedby="origin-chat-guidance"><ArrowUp aria-hidden="true" size={20} strokeWidth={2} /></button> : <button type="button" data-testid="queue-send-button" aria-label={t.queueSend} title={t.queueSend} onClick={handleComposerSend} disabled={composerSendDecision.action === 'blocked'} className="origin-secondary-button inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-0 disabled:cursor-not-allowed" aria-describedby="origin-chat-guidance"><ArrowUp aria-hidden="true" size={20} strokeWidth={2} /></button>}<button type="button" data-testid="stop-generation-button" aria-label={t.stopGeneration} title={t.stopGeneration} onClick={() => { imageRetryGateRef.current?.stop(); abortRef.current?.abort(); }} className="origin-primary-button origin-brand-button inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-0" aria-describedby="origin-chat-guidance"><Square aria-hidden="true" fill="currentColor" size={18} /></button></> : <button type="button" data-testid={messages.length ? 'send-request-button' : 'start-request-button'} aria-label={messages.length ? t.sendRequest : t.startRequest} title={messages.length ? t.sendRequest : t.startRequest} onClick={handleComposerSend} disabled={composerSendDecision.action === 'blocked'} className="origin-primary-button origin-brand-button inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full p-0 disabled:cursor-not-allowed" aria-describedby="origin-chat-guidance"><ArrowUp aria-hidden="true" size={20} strokeWidth={2} /></button>}</div></div>{isAttaching && <p data-testid="origin-attachment-loading" role="status" className="origin-muted mt-2 text-[13px]">{t.attachmentLoading}</p>}{attachments.length > 0 && <div className="origin-muted mt-2 flex flex-wrap gap-2 text-[13px]"><span className="sr-only">{t.attachedFiles}</span>{attachments.map((attachment, index) => <span key={`${attachment.name}-${index}`} data-testid="origin-attachment-chip" className="origin-surface-muted flex h-11 max-w-full items-center gap-2 rounded-[var(--radius-control)] pl-2.5 pr-1"><span className="min-w-0 truncate">{t.attach}: {attachment.name}</span><span className="shrink-0">{attachment.kind === 'image' ? t.attachmentKindImage : t.attachmentKindText} · {formatAttachmentBytes(attachment.bytes)}</span><button type="button" onClick={() => setAttachments((current) => current.filter((_, currentIndex) => currentIndex !== index))} aria-label={`${t.removeAttachment}: ${attachment.name}`} className="origin-secondary-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-3 text-sm"><X aria-hidden="true" size={18} /></button></span>)}</div>}{attachmentBoundaryNoteText && <p data-testid="attachment-boundary-note" role="status" className="origin-muted mt-2 text-[13px] leading-5">{attachmentBoundaryNoteText}</p>}{attachmentError && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">{!(messages.at(-1)?.deliveryState === 'error' && messages.at(-1)?.content === attachmentError) && <p data-testid={isSafeWaiting ? "origin-safe-waiting-state" : undefined} role="alert" aria-live={isSafeWaiting ? "assertive" : undefined} className="text-sm text-[var(--danger)]">{attachmentError}</p>}{failedChatRequest && !isLoading && !isOffline && <button type="button" data-testid="chat-retry-button" onClick={handleRetryFailedChat} className="origin-secondary-button inline-flex min-h-11 items-center px-3 text-sm font-semibold">{language === 'ja' ? 'もう一度試す' : 'Try again'}</button>}{failedChatRequest && !isLoading && <button type="button" data-testid="chat-edit-failed-button" onClick={handleEditFailedChat} className="origin-secondary-button inline-flex min-h-11 items-center px-3 text-sm font-semibold">{language === 'ja' ? '内容を編集' : 'Edit request'}</button>}</div>}<p id="origin-chat-guidance" className={`origin-muted mt-1.5 text-center text-[13px] leading-5 ${messages.length === 0 ? 'sr-only sm:not-sr-only' : 'sr-only'}`}>{t.keyboardGuidance}{t.dropFiles}</p></>;
  return <div className={`origin-app flex ${embedded ? "h-full w-full" : "h-[100dvh] w-screen"} overflow-hidden font-sans`}><main id="origin-main" tabIndex={-1} className={`relative flex h-full min-w-0 flex-1 flex-col overflow-hidden${workSheetOpen ? ' origin-main--orin-panel-open' : ''}`}>{/* 埋め込み形（本番の表示経路）ではヘッダーはシェル（PersonalEditionApp）が全画面で描画する（デザイン是正バッチ6、仕様A）。この画面自身のヘッダーは単独表示のときだけ出す。 */}{!embedded && <HeaderV12 className="origin-header flex min-h-14 items-center justify-between px-3 backdrop-blur-md sm:px-4">
  <div className="flex w-full items-center gap-2">
    {onToggleSidebar && <button type="button" data-testid="sidebar-toggle" aria-label={sidebarOpen ? (language === 'ja' ? 'サイドバーを閉じる' : 'Close sidebar') : (language === 'ja' ? 'サイドバーを開く' : 'Open sidebar')} aria-expanded={sidebarOpen} onClick={onToggleSidebar} className="origin-secondary-button inline-flex h-11 min-h-11 w-11 min-w-11 shrink-0 items-center justify-center whitespace-nowrap px-0 text-sm font-semibold"><PanelLeft aria-hidden="true" size={18} strokeWidth={1.9} /></button>}
    {/* サイドバーが PC 幅で開いている間は、ブランドはサイドバー最上部が
        担うためヘッダー側は隠す（設計メモ §5 判断点5）。ドロワー幅では
        ヘッダーのロックアップを現行どおり残す。 */}
    <div className="flex min-w-0 flex-1 items-center justify-start"><button type="button" data-testid="origin-app-logo-home" data-gesture-allow="logo-home" data-gesture-action="navigate" aria-label={language === 'ja' ? 'ORIGIN トップ画面へ戻る' : 'ORIGIN back to top'} title={language === 'ja' ? 'トップ画面へ戻る' : 'Back to top'} onClick={resetConversationWithQueue} className={`${sidebarOpen && onToggleSidebar ? 'lg:hidden ' : ''}inline-flex min-h-11 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-xl px-1 transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]`}><OriginBrandLockup decorative /></button></div>
    {/* ヘッダー中央にオリンは置かない（2026-11-14 08:59 ノリ指示）：
        オリンはヘッダーの下に浮く浮遊プレゼンスに一本化し、
        「いまの作業を表示」の操作もプレゼンス側だけに残す。 */}
    <div className="flex min-w-0 flex-1 items-center justify-end gap-1 whitespace-nowrap sm:gap-2"><KnowledgeMap sessions={sessions} currentMessages={messages} artifacts={artifacts} onRestoreSession={onRestoreSession} onOpenArtifact={(artifact) => { setActiveArtifact(artifact); setIsWorkspaceOpen(true); }} onDeleteSession={onDeleteSession} onRenameSession={onRenameSession} language={language} /></div>
  </div>
</HeaderV12>}<OrinPanel open={workSheetOpen} language={language} foregroundItems={panelForegroundItems} agentFallbackItem={panelAgentFallback} lastCompletedChat={panelLastCompletedChat} lastCompletedAgent={panelLastCompletedAgent} queuedRequests={orinPanelQueued} tabRequest={panelTabRequest} onClose={() => setWorkSheetOpen(false)} onOpenAgent={openAgentWithDraft} onOpenCoding={openCodingWithDraft} onOpenCreative={openCreativeWithDraft} onOpenDocuments={handleOpenDocuments} /><div ref={chatScrollRef} onScroll={handleChatScroll} className="origin-chat-scroll min-h-0 flex-1 overflow-y-auto p-2 sm:p-4"><OrinFloatingPresence text={bubbleText} active={bubblePill.active} state={orinPresenceState} language={language} onOpenWorkSheet={toggleWorkSheet} joySignal={orinJoySignal} speaking={orinSpeaking} docked={orinDocked} />{messages.length === 0 ? <div className="origin-home-layout mx-auto flex min-h-[calc(100%-108px)] w-full max-w-[var(--content-reading)] flex-col items-center justify-start pt-8 pb-0 sm:pt-4"><section className="origin-home-intro flex w-full flex-1 flex-col items-center justify-center"><h1 className="origin-home-heading font-brand text-center text-[32px] font-bold leading-[1.3] tracking-[-0.01em]">{t.homeHeading}</h1><p className="origin-home-description mt-3 max-w-lg text-center text-[16px] font-medium leading-[1.6]">{t.homeDescription}</p><p data-testid="origin-role-line" className="mt-2 text-center text-[14px] font-semibold leading-[1.6] text-[var(--accent-primary)]">{language === 'ja' ? 'ORIGIN：実行・作成・自動化' : 'ORIGIN: execution, creation, automation'}</p></section><div data-testid="origin-starter-chips" aria-label={language === 'ja' ? '候補' : 'Suggestions'} className="flex w-full flex-nowrap items-center gap-2 overflow-x-auto">{t.starterChips.map((chip) => { const ChipIcon = STARTER_CHIP_ICONS[chip.icon]; return <button key={chip.label} type="button" data-gesture-target={chip.editBeforeSend ? `starter:${chip.label}` : undefined} data-gesture-action={chip.editBeforeSend ? 'focus' : undefined} onClick={() => handleStarterChip(chip)} className="origin-starter-chip inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap"><span className="origin-starter-chip__pill inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full px-[14px] text-sm font-medium"><ChipIcon aria-hidden="true" size={15} strokeWidth={1.9} className="origin-starter-chip__icon" />{chip.label}</span></button>; })}</div><div className="origin-home-composer w-full">{composer}</div></div> : <>{/* One h1 per screen (external audit, 2026-12-11): the home
      heading is the h1 before the first message; during the
      conversation the screen title is visually the header, so
      the h1 is screen-reader-only here. */}<h1 className="sr-only">{language === 'ja' ? 'チャット' : 'Chat'}</h1><div ref={chatLogRef} role="log" aria-label={t.conversationLog} aria-live="off" aria-busy={isLoading} className="origin-conversation-log mx-auto flex w-full max-w-[var(--content-answer)] flex-1 flex-col gap-6 pb-16">{messages.map((message, messageIndex) => { const isStreamingAssistant = isLoading && message.role === 'assistant' && message.id === messages.at(-1)?.id; const replayView = answerReplayView && message.role === 'assistant' && answerReplayView.messageId === message.id ? answerReplayView : null; const isReplayingAssistant = replayView !== null; const shownAnswerContent = replayView ? originGraphemePrefix(message.content, replayView.revealed) : message.content; return <article key={message.id} data-testid={message.deliveryState === 'error' && messageIndex === messages.length - 1 ? 'origin-safe-waiting-state' : undefined} role={message.deliveryState === 'error' && messageIndex === messages.length - 1 ? 'alert' : undefined} aria-live={message.deliveryState === 'error' && messageIndex === messages.length - 1 ? 'assertive' : undefined} aria-label={message.role === 'user' ? t.userRequest : t.assistantResponse} className={`flex flex-col ${message.role === 'user' ? 'items-end' : 'items-start'}`}><div onClick={isReplayingAssistant ? () => finishAnswerReplay() : undefined} data-answer-replaying={isReplayingAssistant ? 'true' : undefined} className={`${message.role === 'user' ? 'origin-chat-user max-w-[88%] rounded-2xl px-4 py-3 sm:max-w-[76%]' : 'origin-chat-assistant w-full px-1 py-2 sm:px-2'} text-base leading-7`}>{message.role === 'user' ? <p className="m-0 whitespace-pre-wrap break-words">{conversationMessageDisplayText(message)}</p> : message.research ? <ResearchMessageView result={message.research} language={language} onOpenReader={() => setResearchReader({ result: message.research!, title: messageIndex > 0 && messages[messageIndex - 1]?.role === 'user' ? conversationMessageDisplayText(messages[messageIndex - 1]) : '' })} /> : <>{message.researchError ? <h3 className="m-0 mb-1 text-base font-bold">{language === 'ja' ? '調査を完了できませんでした' : 'The research could not be completed'}</h3> : null}{message.researchHeld ? <h3 className="m-0 mb-1 text-base font-bold">{language === 'ja' ? (readAlterEgoEnabled() ? '確認できなかった' : '確認できませんでした') : 'Could not be confirmed'}</h3> : null}<OriginAnswerMarkdown content={shownAnswerContent} language={language} messageId={message.deliveryState !== 'error' ? message.id : undefined} resultKind={message.image ? 'image' : message.researchError || message.researchHeld || message.deliveryState === 'error' ? 'failure' : 'answer'} actionsSuspended={isStreamingAssistant || isReplayingAssistant} questionText={messageIndex > 0 && messages[messageIndex - 1]?.role === 'user' ? conversationMessageDisplayText(messages[messageIndex - 1]) : undefined} onRefine={!isLoading && !isOffline && !inputText.trim() && attachments.length === 0 && message.deliveryState !== 'error' && message.id === messages.at(-1)?.id ? (prompt, displayLabel) => { void handleSend(prompt, false, undefined, undefined, displayLabel, true); } : undefined} />{message.files?.length ? <div className="mt-3 flex flex-wrap gap-2">{message.files.map((file) => <button key={file.id} type="button" data-testid={`chat-file-artifact-${file.id}`} aria-label={language === 'ja' ? `${file.filename}をダウンロード` : `Download ${file.filename}`} onClick={() => { void downloadChatFileArtifact(file); }} className="origin-secondary-button inline-flex min-h-11 max-w-full items-center gap-2 px-3 text-sm font-semibold"><Download aria-hidden="true" size={16} strokeWidth={1.9} className="shrink-0" /><span className="truncate">{file.filename}</span></button>)}</div> : null}{message.image && <GeneratedImageFigure image={message.image} language={language} actionsDisabled={isLoading || isOffline} onExpand={(url) => setExpandedImage(url)} onEdit={() => void requestImageEdit(message.image!)} onVariation={() => void requestImageVariation(message.image!)} onAnimate={() => { if (message.image?.url) setMotionImage({ url: message.image.url, downloadName: message.image.downloadName }); }} />}{!isStreamingAssistant && (message.researchFallback || message.researchError || message.researchHeld) && !isLoading && !isOffline && messageIndex === messages.length - 1 && messageIndex > 0 && messages[messageIndex - 1]?.role === 'user' ? <div className="mt-3"><button type="button" data-testid="chat-research-retry-button" onClick={() => { const previous = messages[messageIndex - 1]; if (previous?.role === 'user') { const isFallbackRetry = message.researchFallback === true && !message.researchError && !message.researchHeld; if (!isFallbackRetry) dropFailedChatExchange(previous.content, previous.displayContent); void handleSend(previous.content, false, undefined, message.researchError ? true : undefined, previous.displayContent, undefined, isFallbackRetry); } }} className="origin-secondary-button inline-flex min-h-11 items-center px-3 text-sm font-semibold">{language === 'ja' ? 'もう一度試す' : 'Try again'}</button></div> : null}</>}</div></article>; })}{isLoading && streamSources.length > 0 && <div data-testid="origin-stream-sources" role="status" aria-live="polite" className="origin-surface-muted w-full max-w-2xl rounded-2xl px-4 py-3 shadow-sm"><p className="m-0 text-sm font-semibold text-[var(--accent-primary)]">{t.streamSourcesHeading}</p><ul className="m-0 mt-2 grid list-none gap-1.5 p-0">{streamSources.map((source, index) => <li key={`${source.domain}-${index}`} className="flex min-w-0 items-baseline justify-between gap-3 text-sm"><span className="min-w-0 truncate">{source.title}</span><span className="origin-muted shrink-0">{source.domain}</span></li>)}</ul></div>}{showDirectWaitStatus && <div data-testid="origin-direct-wait-status" role="status" aria-live="polite" className="origin-surface-muted w-full max-w-2xl rounded-2xl px-4 py-3 shadow-sm"><p className="m-0 text-sm font-semibold">{language === 'ja' ? '回答を準備しています' : 'Preparing your answer'}</p><p className="origin-muted m-0 mt-1 text-sm">{language === 'ja' ? '少し時間がかかっています。そのままお待ちください。' : 'This is taking a little longer than usual. Please keep waiting.'}</p></div>}{messages.some((message) => message.role === 'assistant' && !isLoading) && <p data-testid="response-announcement" role="status" className="sr-only">{t.responseReady}</p>}</div></>}</div>{messages.length > 0 && <div className="safe-area-bottom mx-auto w-full max-w-[var(--content-answer)] px-2 sm:px-4">{composer}</div>}</main>{isImageGenerationPanelOpen && <ImageGenerationPanel

  language={language}
  initialPrompt={imagePanelPrompt}
  pendingPrompt={imagePanelPendingPrompt}
  onPromptChange={setImagePanelPrompt}
  onResolvePendingPrompt={(replace) => { if (replace && imagePanelPendingPrompt) setImagePanelPrompt(imagePanelPendingPrompt); setImagePanelPendingPrompt(null); }}
  onClose={() => setIsImageGenerationPanelOpen(false)}
  onGenerate={(prompt, width, height) => {
    pendingImageRequestRef.current = { prompt, questions: [], width, height };
    setIsImageGenerationPanelOpen(false);
    void handleSend(prompt);
  }}
  />}{researchReader && <ResearchReaderOverlay result={researchReader.result} title={researchReader.title} language={language} onClose={() => setResearchReader(null)} />}{motionImage && <KenBurnsVideoDialog imageUrl={motionImage.url} downloadName={motionImage.downloadName} language={language} onClose={() => setMotionImage(null)} />}{expandedImage && <ImageLightbox imageUrl={expandedImage} language={language} onClose={() => setExpandedImage(null)} />}<ArtifactWorkspace artifact={activeArtifact} artifacts={artifacts} isOpen={isWorkspaceOpen} language={language} designTheme={designTheme} isStreaming={isLoading} onSteer={(direction) => { void handleSend(direction, true); }} onClose={() => setIsWorkspaceOpen(false)} onArtifactRevision={(next) => { setActiveArtifact(next); updateArtifacts((current) => current.map((block) => block.id === next.id ? next : block)); }} /></div>;
};
export default App;
