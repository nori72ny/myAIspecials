/**
 * UI/UX P1-7 第2段：単一入力欄のモードチップ（純粋ロジック）。
 *
 * モードは同時に1つだけ（排他）。＋メニュー／候補チップで付与し、
 * 送信時の振り分け先だけが変わる。状態そのものは App.tsx が持ち、
 * ここは定義・トグル・振り分け判定・文言だけを担う（React不要）。
 */

export type ComposerMode = 'research' | 'agent' | 'coding' | 'image' | 'documents';
export type ComposerModeState = ComposerMode | null;

export type ComposerSendAction =
  | 'chat'
  | 'research'
  | 'agent'
  | 'coding'
  | 'image'
  | 'documents'
  | 'blocked';

export type ComposerSendBlockReason = 'empty' | 'offline' | 'loading';

export type ComposerSendDecision = {
  action: ComposerSendAction;
  reason: ComposerSendBlockReason | null;
};

export type ComposerModeMeta = {
  label: string;
  /** チップに添える送信先の説明。 */
  description: string;
  placeholder: string;
};

const META_JA: Record<ComposerMode, ComposerModeMeta> = {
  research: {
    label: '詳しく調べる',
    description: '送ると、出典つきで調べます',
    placeholder: '調べたいことを書いてください',
  },
  agent: {
    label: 'ピクセルにおまかせ',
    description: '送ると、おまかせ画面で計画を確認します',
    placeholder: 'おまかせしたいことを書いてください',
  },
  coding: {
    label: 'コード',
    description: '送ると、コード画面で内容を確認します',
    placeholder: '作りたい・直したいプログラムを書いてください',
  },
  image: {
    label: '画像を生成',
    description: '送ると、画像パネルで画風などを選べます',
    placeholder: '描いてほしい画像を書いてください',
  },
  documents: {
    label: '資料を作る',
    description: '送ると、資料として作成します',
    placeholder: '作りたい資料のテーマを書いてください',
  },
};

const META_EN: Record<ComposerMode, ComposerModeMeta> = {
  research: {
    label: 'Research deeply',
    description: 'sending researches it with sources',
    placeholder: 'What should ORIGIN look into?',
  },
  agent: {
    label: 'Delegate to agent',
    description: 'sending opens the agent screen to review the plan',
    placeholder: 'What would you like to delegate?',
  },
  coding: {
    label: 'Code',
    description: 'sending opens the code screen to review the request',
    placeholder: 'Describe the program to create or fix',
  },
  image: {
    label: 'Generate an image',
    description: 'sending opens the image panel for style options',
    placeholder: 'Describe the image you want',
  },
  documents: {
    label: 'Make documents',
    description: 'sending creates it as a document',
    placeholder: 'Describe the document theme',
  },
};

export const composerModeMeta = (mode: ComposerMode, language: 'ja' | 'en'): ComposerModeMeta =>
  (language === 'en' ? META_EN : META_JA)[mode];

/** 同じモードを再選択したら解除、別モードなら置き換え（排他）。 */
export const toggleComposerMode = (
  current: ComposerModeState,
  next: ComposerMode,
): ComposerModeState => (current === next ? null : next);

/**
 * ホーム候補チップ（i18n starterChips の icon が正本）からモードを決める。
 * ニュース→research、資料→documents、画像→image、メール→モードなし。
 */
export const starterChipMode = (icon: 'news' | 'proposal' | 'image' | 'mail'): ComposerModeState => {
  switch (icon) {
    case 'news':
      return 'research';
    case 'proposal':
      return 'documents';
    case 'image':
      return 'image';
    case 'mail':
      return null;
  }
};

/** 送信先が画面遷移・パネルになるモード（空欄・添付のみ・オフラインでは送れない）。 */
export const isHandoffComposerMode = (mode: ComposerModeState): mode is 'agent' | 'coding' | 'image' =>
  mode === 'agent' || mode === 'coding' || mode === 'image';

/**
 * コンポーザー送信の振り分け判定。
 *
 * - なし／research：現行チャット送信（生成中はキュー、オフラインは
 *   アウトボックス／調査エラーという既存処理に委ねる）。
 * - agent／coding／image：依頼文を持って遷移・パネルを開く。空欄・
 *   添付のみ（依頼文が無い）、オフライン、生成中は送れない。
 * - documents：通常送信。ただし生成中はキューに入れず送れない
 *   （資料テンプレートを後で無言実行しないため）。
 */
export const resolveComposerSend = (input: {
  mode: ComposerModeState;
  text: string;
  attachmentCount: number;
  isLoading: boolean;
  isOffline: boolean;
}): ComposerSendDecision => {
  const { mode, text, attachmentCount, isLoading, isOffline } = input;
  const hasText = text.trim().length > 0;

  if (isHandoffComposerMode(mode)) {
    if (isLoading) return { action: 'blocked', reason: 'loading' };
    if (isOffline) return { action: 'blocked', reason: 'offline' };
    if (!hasText) return { action: 'blocked', reason: 'empty' };
    return { action: mode, reason: null };
  }

  if (mode === 'documents') {
    if (isLoading) return { action: 'blocked', reason: 'loading' };
    if (!hasText && attachmentCount === 0) return { action: 'blocked', reason: 'empty' };
    return { action: 'documents', reason: null };
  }

  if (!hasText && attachmentCount === 0) return { action: 'blocked', reason: 'empty' };
  return { action: mode === 'research' ? 'research' : 'chat', reason: null };
};

/** 送信できない理由の表示文。表示すべきでない組み合わせでは null。 */
export const composerModeHint = (
  mode: ComposerModeState,
  reason: ComposerSendBlockReason | null,
  language: 'ja' | 'en',
): string | null => {
  if (!mode || !reason) return null;
  // documents の空欄は通常の無効化で足りる（雛形が入っている前提）。
  if (mode === 'documents' && reason !== 'loading') return null;
  if (mode === 'research') return null;

  const ja = language !== 'en';
  if (reason === 'loading') {
    return ja
      ? 'いまの回答が終わってから送れます。モードと下書きはそのまま残ります。'
      : 'You can send this once the current answer finishes. The mode and draft stay as they are.';
  }
  if (reason === 'offline') {
    return ja
      ? 'オフライン中はこのモードでは送れません。接続が戻ってから送ってください。'
      : 'This mode cannot send while offline. Reconnect, then send again.';
  }
  // empty（agent / coding / image）
  return ja
    ? '依頼文を書いてから送ってください。添付だけでは送れません。'
    : 'Write the request first — attachments alone cannot be sent in this mode.';
};

/**
 * 中核フロー次スライス：単一入力＋プリセット。
 * ＋メニュー（2タップ）を経ず、入力欄の上のプリセット行で
 * モードを1タップで付け外しできる。並びは利用頻度順で固定。
 */
export const COMPOSER_PRESET_MODES: readonly ComposerMode[] = [
  'research',
  'agent',
  'coding',
  'image',
  'documents',
];

export type StarterChipAction =
  | 'send-research'
  | 'open-image-panel'
  | 'fill'
  | 'confirm-draft';

/**
 * 候補チップの1タップ化判定（現行2タップ＝チップ→送信の短縮）。
 *
 * - 完成文のニュースは1タップで調査送信、画像は1タップで
 *   プロンプト入りパネルを開く（生成自体はパネル確認のまま。
 *   費用・画風の確認を飛ばさない）。
 * - 記入が必要な雛形（editBeforeSend）は従来どおり入力欄へ。
 * - 下書きと競合する場合は従来の3択確認（無警告上書きなし）。
 * - 添付・生成中・オフライン・画像編集中は即送信せず入力欄へ
 *   入れるだけに倒す（添付を無言で落とさない・キューへ
 *   機械文を積まない）。
 */
export const resolveStarterChipAction = (input: {
  icon: 'news' | 'proposal' | 'image' | 'mail';
  editBeforeSend?: boolean;
  draftConflicts: boolean;
  attachmentCount: number;
  isLoading: boolean;
  isOffline: boolean;
  imageEditActive: boolean;
}): StarterChipAction => {
  if (input.draftConflicts) return 'confirm-draft';
  if (input.editBeforeSend) return 'fill';
  if (input.attachmentCount > 0 || input.isLoading || input.isOffline || input.imageEditActive) {
    return 'fill';
  }
  if (input.icon === 'news') return 'send-research';
  if (input.icon === 'image') return 'open-image-panel';
  return 'fill';
};

/**
 * 添付の境界明示（送信前に、本文がどこまで運ばれるかを示す）。
 * 個人情報ガードの境界自体は変えない：テキスト本文は送信時に
 * 個人情報チェックを通った場合だけモデルへ渡り、画像は検証
 * できないため端末外へ出さない。引き継ぎモード（agent/coding/
 * image）へはファイル名だけが運ばれ、本文は運ばれない。
 */
export const attachmentBoundaryNote = (input: {
  kinds: readonly ('image' | 'text')[];
  mode: ComposerModeState;
  language: 'ja' | 'en';
}): string | null => {
  if (input.kinds.length === 0) return null;
  const ja = input.language !== 'en';
  if (input.kinds.includes('image')) {
    return ja
      ? '画像の添付は端末内だけに残り、送信されません。送る前に画像の添付を外してください。'
      : 'Image attachments stay on this device and are not sent. Remove them before sending.';
  }
  if (isHandoffComposerMode(input.mode)) {
    return ja
      ? 'このモードへはファイル名だけが引き継がれ、添付の本文は運ばれません。本文も使いたいときはモードを外して送ってください。'
      : 'Only file names carry over in this mode — attachment contents do not. Remove the mode to send the contents too.';
  }
  return ja
    ? '添付の本文は、個人情報チェックを通った場合だけ回答に使われます。'
    : 'Attachment contents are used only after passing the privacy check.';
};
