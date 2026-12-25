/**
 * オリンパネル「できること」タブの機能カタログ（第1段、設計
 * ORIN_PANEL_DESIGN_2026-11-24 §6）。
 *
 * 一覧の正本はこの1ファイル。画面側に状態を直書きしない。
 * 状態の決め方は項目ごとに3種（§6.3）：
 * 1. 固定：本番で常時使えるものは 'ready'、有効化待ちは
 *    'preparing'、条件つきで動くものは 'partial' をカタログに持つ。
 * 2. 実状態連動：読み上げ（voiceOutputEnabled）、声の会話
 *    （入口がこの端末で実際に出るか）と添付（attachmentsEnabled）
 *    は、開いた時点の確認結果で決める。取れない時は「準備中」側
 *    に倒す（fail closed：確認できないものを「使える」とは
 *    言わない）。声の会話の判定は会話バー（VoiceConversationBar）
 *    の表示条件と同一：サーバー側の音声スイッチが確認でき、かつ
 *    端末が聞き取りと読み上げの両方に対応していること
 *    （品質検査 Q8-01 の是正、2026-11-28：実稼働中なのに
 *    「準備中」と表示され続けていた）。
 * 3. 準備中の項目には移動操作を付けない（押して「使えません」
 *    となる体験を作らない）。
 */

export type OrinFeatureStatus = 'ready' | 'partial' | 'preparing';
export type OrinFeatureAction = 'chat' | 'agent' | 'coding' | 'creative' | 'documents';

/**
 * 行のアイコン（拡張設計 §6.2：Lucide の単一体系、項目ごとに1つ）。
 * 描画側（OrinPanel）がこのキーから Lucide コンポーネントへ引く。
 */
export type OrinFeatureIcon =
  | 'message-circle' | 'search' | 'newspaper' | 'bot' | 'code'
  | 'image' | 'file-text' | 'volume' | 'mic' | 'blocks';

export interface OrinFeatureHealth {
  /** 音声読み上げが使えるか（ヘルス表示の voiceOutputEnabled）。 */
  voiceOutput: boolean;
  /**
   * 声の会話の入口がこの端末で実際に出るか（会話バーの表示条件と
   * 同一：音声スイッチ確認済み かつ 端末が聞き取り・読み上げ対応）。
   */
  voiceConversation: boolean;
  /** エージェントへのファイル添付が使えるか（状態表示の attachmentsEnabled）。 */
  attachments: boolean;
}

export interface OrinFeatureItem {
  id: string;
  icon: OrinFeatureIcon;
  name: { ja: string; en: string };
  description: { ja: string; en: string };
  status: OrinFeatureStatus;
  action?: OrinFeatureAction;
}

export interface OrinFeatureGroup {
  id: string;
  title: { ja: string; en: string };
  items: OrinFeatureItem[];
}

/** 状態ラベルの表示文。 */
export function orinFeatureStatusText(status: OrinFeatureStatus, ja: boolean): string {
  if (status === 'ready') return ja ? '使えます' : 'Available';
  if (status === 'partial') return ja ? '一部使えます' : 'Partly available';
  return ja ? '準備中' : 'In preparation';
}

/**
 * エージェント画面の「何を頼めるか」（週次品質検査 2026-11-30
 * 欠陥#3）。能力一覧の正本はこのファイルに置く規律のまま、
 * エージェントに任せられる作業と、そのまま依頼文に使える
 * 例文の組をここで定義する。例文はボタンを押すと依頼文へ
 * 入る。添付が要る作業は requiresAttachments で区別し、
 * 画面側は添付が使えない間その旨を添える。
 */
export interface OrinAgentCapabilityItem {
  id: string;
  name: { ja: string; en: string };
  description: { ja: string; en: string };
  example: { ja: string; en: string };
  requiresAttachments?: boolean;
}

export function buildAgentCapabilityGuide(): OrinAgentCapabilityItem[] {
  return [
    {
      id: 'agent-research',
      name: { ja: '出典つきで調べる', en: 'Research with sources' },
      description: {
        ja: '最新の情報や事実を、複数の出典を確かめて調べます。',
        en: 'Checks multiple sources for the latest facts.',
      },
      example: {
        ja: '年金の支給開始年齢の最新の制度を調べて、出典つきでまとめてください',
        en: 'Research the latest pension eligibility rules and summarise them with sources',
      },
    },
    {
      id: 'agent-audit',
      name: { ja: '資料の食い違いを見つける', en: 'Find inconsistencies across documents' },
      description: {
        ja: '添付した複数の資料の、金額・割合・日付などの食い違いを全て見つけます。',
        en: 'Finds every mismatch of amounts, ratios and dates across attached documents.',
      },
      example: {
        ja: '添付した資料の金額や割合の食い違いを全て見つけてください',
        en: 'Find every mismatch of amounts and ratios in the attached documents',
      },
      requiresAttachments: true,
    },
    {
      id: 'agent-table',
      name: { ja: '表を集計・分類する', en: 'Total and classify a table' },
      description: {
        ja: '添付した表データを集計し、分類した一覧表を作ります。',
        en: 'Totals an attached table and builds a classified listing.',
      },
      example: {
        ja: '添付した表を分類して、合計と一覧表を作ってください',
        en: 'Classify the attached table and produce totals and a listing',
      },
      requiresAttachments: true,
    },
    {
      id: 'agent-document',
      name: { ja: '調べて文書にまとめる', en: 'Research and write a document' },
      description: {
        ja: '調べた内容を、報告書などの文書の形にまとめます。',
        en: 'Turns research into a report-shaped document.',
      },
      example: {
        ja: '再生可能エネルギーの現状を調べて、報告書にまとめてください',
        en: 'Research the current state of renewable energy and write it up as a report',
      },
    },
    {
      id: 'agent-code',
      name: { ja: 'プログラムを書く・直す', en: 'Write or fix a program' },
      description: {
        ja: 'プログラムの作成や修正を、手順を示して行います。',
        en: 'Writes or fixes programs, showing the steps it takes.',
      },
      example: {
        ja: 'CSVの合計を計算するプログラムを書いてください',
        en: 'Write a program that totals a CSV file',
      },
    },
  ];
}

/**
 * カタログ本体。並びは「日常で使う順」（設計 §6.2）。
 * health は開いた時点の確認結果（取れなかった項目は false）。
 */
export function buildOrinFeatureCatalog(health: OrinFeatureHealth): OrinFeatureGroup[] {
  return [
    {
      id: 'ask',
      title: { ja: '調べる・聞く', en: 'Look up & ask' },
      items: [
        {
          id: 'chat',
          icon: 'message-circle',
          name: { ja: 'チャットで質問する', en: 'Ask in chat' },
          description: {
            ja: '日常の質問・相談に、その場で答えます。',
            en: 'Everyday questions and advice, answered on the spot.',
          },
          status: 'ready',
          action: 'chat',
        },
        {
          id: 'research',
          icon: 'search',
          name: { ja: '詳しく調べる', en: 'Research in depth' },
          description: {
            ja: '出典つきで、複数の情報源を確かめて調べます。',
            en: 'Checks multiple sources and answers with citations.',
          },
          status: 'ready',
          action: 'chat',
        },
        {
          id: 'fresh',
          icon: 'newspaper',
          name: { ja: '最新情報を確認する', en: 'Check the latest' },
          description: {
            ja: 'ニュース・天気・相場など、新しい情報を確認します。',
            en: 'News, weather, markets and other fresh information.',
          },
          status: 'ready',
          action: 'chat',
        },
      ],
    },
    {
      id: 'delegate',
      title: { ja: '作業を任せる', en: 'Delegate work' },
      items: [
        {
          id: 'agent',
          icon: 'bot',
          name: { ja: 'まろすけにおまかせ', en: 'Delegate to the agent' },
          description: health.attachments
            ? {
              ja: '調べる・まとめる・文書にする作業を任せられます。ファイルの添付もできます。',
              en: 'Research, summarising and document work. You can attach files, too.',
            }
            : {
              ja: '調べる・まとめる・文書にする作業を任せられます。ファイルの添付は準備中です。',
              en: 'Research, summarising and document work. File attachments are in preparation.',
            },
          status: 'ready',
          action: 'agent',
        },
      ],
    },
    {
      id: 'create',
      title: { ja: '作る', en: 'Create' },
      items: [
        {
          id: 'coding',
          icon: 'code',
          name: { ja: 'コードを書く・直す', en: 'Write or fix code' },
          description: {
            ja: 'プログラムの作成と説明ができます。',
            en: 'Creates programs and explains them.',
          },
          status: 'ready',
          action: 'coding',
        },
        {
          id: 'image',
          icon: 'image',
          name: { ja: 'カード・ポスターを作る', en: 'Create cards and posters' },
          description: {
            ja: 'カードやポスターのデザインを作成できます。イラスト・写真の画像生成は「画像を生成」からどうぞ。',
            en: 'Creates card and poster designs. For illustrations and photos, use Generate an image.',
          },
          status: 'ready',
          action: 'creative',
        },
        {
          id: 'documents',
          icon: 'file-text',
          name: { ja: '資料を作る', en: 'Make documents' },
          // 外部監査⑥（2026-12-07）：チャットの能力ガイド
          // （OriginCapabilityGuide）は実ファイル生成を現行機能と
          // して案内しており、「有効化待ち」は実態と矛盾していた。
          // 製品仕様（ガイド）側に合わせて ready に統一する。
          description: {
            ja: '企画書などの資料を作成し、ファイルでお渡しできます。',
            en: 'Creates documents such as proposals and hands them over as files.',
          },
          // 週次品質検査 第3回 欠陥#7：チャット側のガイドが「実ファイル
          // 生成：MD/CSV/PDF/DOCX/XLSX/PPTX を生成し、検証済みダウン
          // ロードとして返す」と現行機能として案内しているのに、カタ
          // ログだけが partial（有効化待ち）のまま古かった。現行機能に
          // 合わせて ready に統一する。
          status: 'ready',
          action: 'documents',
        },
      ],
    },
    {
      id: 'voice',
      title: { ja: '声', en: 'Voice' },
      items: [
        {
          id: 'read-aloud',
          icon: 'volume',
          name: { ja: '回答を読み上げる', en: 'Read answers aloud' },
          description: health.voiceOutput
            ? {
              ja: '回答を声で読み上げます。',
              en: 'Reads answers aloud.',
            }
            : {
              ja: '本番ではまだ有効になっていません。',
              en: 'Not yet enabled in production.',
            },
          status: health.voiceOutput ? 'ready' : 'preparing',
        },
        {
          id: 'voice-talk',
          icon: 'mic',
          name: { ja: '声で話しかける・会話する', en: 'Talk by voice' },
          description: health.voiceConversation
            ? {
              ja: '声で話しかけると、その場で会話できます。',
              en: 'Start a voice conversation right away.',
            }
            : {
              ja: '今の端末・ブラウザでは、まだ会話を使えません。',
              en: 'Voice conversation is not available on this device or browser yet.',
            },
          status: health.voiceConversation ? 'ready' : 'preparing',
        },
      ],
    },
    {
      id: 'connect',
      title: { ja: 'つなぐ', en: 'Connect' },
      items: [
        {
          id: 'external',
          icon: 'blocks',
          name: { ja: '外部のサービスとつなぐ', en: 'Connect outside services' },
          description: {
            ja: 'メール・予定表などとの連携は、土台の準備までで本番ではまだ動いていません。',
            en: 'Mail and calendar links are prepared but not live yet.',
          },
          status: 'preparing',
        },
      ],
    },
  ];
}
