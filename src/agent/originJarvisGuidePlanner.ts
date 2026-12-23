// JARVIS ガイド計画（2026-12-22 配線スライス）。
// 依頼文（文字入力。将来は音声の文字起こしも同じ入口）から、ORIGIN画面内の
// 実在要素を指し示す「ガイド」計画だけを決定的に作る。押す・送る・消す等の
// 実行はしない（Skydiveのガイド／実行2モードのうちガイド側）。
// - 対象は許可リストの実在 data-testid のみ。知らない対象は捏造せず、
//   例を添えて見える形で断る（無言失敗なし）。
// - 不可逆操作（送信・削除・購入・実行）は計画にせず断る。
// - 複数対象に当たる依頼は勝手に選ばず、聞き返す。
// - iPadは annotate のみ（scroll は統一コアの端末能力で不可のため断る）。
// 費用$0・外部送信なし・学習なし・保存なし。既定OFFの統一コア配下でのみ使う。
// 通常質問のうち決定的に解ける計算は、場所案内と誤認せずその場で答える
// （2026-12-23本番実測: ガイド入力欄で「23×17はいくつですか」が場所案内の
// 断り文になった）。日付・曜日・時刻・挨拶・使い方・自己紹介も端末内で
// 決定的に答える（外部送信なし）。それ以外の通常質問はメイン入力欄へ
// 案内し、無言にしない。推測が要る質問はここでは答えない。
import {
  buildOriginDeterministicCalculationAnswer,
  parseOriginDeterministicCalculationQuestion,
} from '../search/originDeterministicCalculationAnswer.js';

export type JarvisGuideDevice = 'pc' | 'android' | 'ipad';

export type JarvisGuideStep = {
  feature: 'jarvis';
  op: 'annotate' | 'scroll';
  targetId: string;
  label: string;
  params: Record<string, unknown>;
  annotation: { targetId: string; label: string };
};

export type JarvisGuideChoice = { label: string; request: string };

export type JarvisGuidePlan =
  | { ok: true; kind: 'guide' | 'scroll'; step: JarvisGuideStep; spoken: string }
  | { ok: true; kind: 'answer'; spoken: string; message: string }
  | {
      ok: false;
      kind: 'empty' | 'unknown' | 'ambiguous' | 'refused' | 'device' | 'chat' | 'too_long';
      message: string;
      // 迷ったときの2択確認・曖昧依頼の例提示。パネルがチップ表示し、
      // タップで request をそのまま実行する。
      choices?: JarvisGuideChoice[];
      // 拒否対象の場所案内への言い換え（「もう一度枠表示」の再発火先）。
      guideRequest?: string;
    };

type GuideTarget = {
  targetId: string;
  name: string;
  keywords: string[];
  // 同じ行き先が画面構成で別 testid になる場合の代替（表示中の方を示す）。
  fallbackTargetIds?: string[];
};

// 実在確認済み（PersonalEditionApp / App の data-testid、2026-12-22 実読）。
const TARGETS: GuideTarget[] = [
  { targetId: 'sidebar-toggle', name: 'サイドバー', keywords: ['サイドバー', 'メニュー'] },
  { targetId: 'origin-logo-home', name: 'トップ画面へ戻るロゴ', keywords: ['トップ', 'ホーム', 'ロゴ'] },
  { targetId: 'history-drawer-toggle', name: '履歴', keywords: ['履歴'] },
  { targetId: 'voice-input-button', name: '音声入力のマイク', keywords: ['マイク', '音声入力', '声で入力'] },
  { targetId: 'origin-jarvis-stop', name: '緊急停止ボタン', keywords: ['緊急停止'] },
  // 設定は既定画面ではサイドバー下部、新規画面（shell v66）では下部ナビ。
  {
    targetId: 'sidebar-settings', name: '設定', keywords: ['設定'],
    fallbackTargetIds: ['origin-shell-v66-settings'],
  },
];

const IRREVERSIBLE = ['送信して', '送って', '削除', '消して', '購入', '買って', '注文', '実行して', '押して'];
// 「開いて」等の操作代行も拒否する（場所案内へ落とさない）。
const OPERATION_DELEGATION = ['開いて', '開け', '起動して', '立ち上げて', 'タップして', 'クリックして'];
const EXAMPLES = '例：「履歴はどこ？」「設定はどこ？」「下にスクロールして」';
export const JARVIS_GUIDE_MAX_LENGTH = 200;
// 複合語は対象キーワードの一部として拾わない（一般質問として扱う）。
const COMPOUND_WORDS = ['設定ファイル', '履歴書'];
// 意図が特定できない曖昧依頼。推測で実行せず、例つきで聞き返す。
const VAGUE_REQUEST = /^(あれ|それ|これ)(を)?(やって|お願い|頼む)|^いい感じにして|^適当に(やって|お願い)|^なんとかして|^よろしく(お願いします|頼む)?[。！!]*$/;

function matchedTargets(request: string): GuideTarget[] {
  let scrubbed = request;
  for (const word of COMPOUND_WORDS) scrubbed = scrubbed.split(word).join('');
  return TARGETS.filter((t) => t.keywords.some((k) => scrubbed.includes(k)));
}

// 拒否は「結論→理由→次の手」の形に固定する（Antigravity検査 2026-12-24）。
function refusalMessage(conclusion: string, nextStep: string): string {
  return `${conclusion}JARVISは読み取り専用のガイドのみで、`
    + 'ボタンの自動操作や外部アプリ・端末全体の操作、送信・削除・購入は実行しません。'
    + `次の手：${nextStep}`;
}

function annotateStep(target: GuideTarget): JarvisGuideStep {
  const label = `${target.name}の場所を示す（押しません）`;
  return {
    feature: 'jarvis', op: 'annotate', targetId: target.targetId, label,
    params: target.fallbackTargetIds ? { fallbackTargetIds: target.fallbackTargetIds } : {},
    annotation: { targetId: target.targetId, label },
  };
}

// 日本時間の日付・時刻を決定的に整形する（端末のタイムゾーンに依存しない）。
function formatJstDate(now: Date, dayOffset: number): string {
  const parts = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const base = new Date(Date.UTC(get('year'), get('month') - 1, get('day') + dayOffset));
  const weekday = new Intl.DateTimeFormat('ja-JP', { timeZone: 'UTC', weekday: 'long' }).format(base);
  return `${base.getUTCFullYear()}年${base.getUTCMonth() + 1}月${base.getUTCDate()}日（${weekday}）`;
}

function formatJstTime(now: Date): string {
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', hour: 'numeric', minute: '2-digit', hour12: false,
  }).format(now);
}

// 場所案内の対象を含まない通常質問のうち、端末内で確実に答えられるものだけ。
// 「会議は何時ですか」のような文脈依存の質問は答えず、メイン入力欄へ案内する。
function directAnswer(request: string, now: Date): string | null {
  if (/^(こんにちは|こんばんは|おはよう(ございます)?|やあ|ハロー)[。！!？?]*$/.test(request)) {
    return `こんにちは。JARVISガイドです。${EXAMPLES}のように聞いてください。計算や日付・時刻も答えられます。`;
  }
  if (/^(ありがとう(ございます)?|助かりました|サンキュー)[。！!]*$/.test(request)) {
    return 'どういたしまして。他にも場所の案内、計算、日付・時刻をお手伝いできます。';
  }
  if (/元気(ですか|？|\?)/.test(request)) {
    return '元気です。場所の案内、計算、日付・時刻ならすぐ答えます。何をお手伝いしましょうか。';
  }
  if (/(あなた|君|きみ)は(誰|だれ)|名前は(何|なん)|何者/.test(request)) {
    return 'ORIGINのJARVISガイドです。画面内の場所を示したり、計算や日付・時刻に答えたりします。ボタンは押さず、送信・削除などの実行もしません。';
  }
  if (/何ができ|できること|使い方|どう使|ヘルプ|help/i.test(request)) {
    return 'できることは3つです。①場所の案内（例：「履歴はどこ？」「設定はどこ？」）'
      + '②計算（例：「23×17はいくつですか」）③日付・曜日・時刻（例：「今日は何曜日？」「今何時？」）。'
      + 'ボタンは押さず、送信・削除・購入などの実行もしません。調べものや文章作成は画面下のメイン入力欄から送ってください。';
  }
  // 時刻は「今／現在」が明示された場合か、単独の「何時？」だけに答える。
  if (/(今|現在).*(何時|時刻)|^何時(ですか)?[？?]?$/.test(request)) {
    return `今は日本時間で${formatJstTime(now)}です（${formatJstDate(now, 0)}）。`;
  }
  const dayOffset = /明日|あした|あす/.test(request) ? 1
    : /昨日|きのう/.test(request) ? -1
    : /今日|きょう|本日/.test(request) ? 0 : null;
  if (dayOffset !== null && /(何日|何曜日|曜日|日付)/.test(request)) {
    const label = dayOffset === 1 ? '明日' : dayOffset === -1 ? '昨日' : '今日';
    return `${label}は${formatJstDate(now, dayOffset)}です。`;
  }
  if (/何曜日/.test(request)) {
    return `今日は${formatJstDate(now, 0)}です。`;
  }
  return null;
}

// 操作代行の拒否文。対象が分かれば場所案内への言い換えを次の手にする。
function operationRefusal(request: string): JarvisGuidePlan {
  const target = matchedTargets(request)[0];
  const verb = /押して|タップして|クリックして/.test(request) ? '押せません'
    : /開いて|開け|起動して|立ち上げて/.test(request) ? '開けません'
    : /消して|削除/.test(request) ? '消せません'
    : /送信して|送って/.test(request) ? '送信できません'
    : /購入|買って|注文/.test(request) ? '購入できません'
    : '実行できません';
  if (target) {
    const selfAction = verb === '押せません' ? '示されたボタンをご自身で押してください。'
      : verb === '開けません' ? '示された場所からご自身で開いてください。'
      : '示された場所から、内容を確認してご自身で操作してください。';
    return {
      ok: false, kind: 'refused', guideRequest: `${target.name}はどこ？`,
      message: refusalMessage(
        `「${target.name}」は${verb}。`,
        `「${target.name}はどこ？」と聞けば場所を示します。${selfAction}`,
      ),
    };
  }
  // 外部アプリ等、画面外の対象名が取れれば結論に含める。
  const external = request.match(/^(.{1,30}?)(?:を|は)(?:開いて|開け|起動して|立ち上げて|消して|削除して|押して)/)?.[1]?.trim();
  return {
    ok: false, kind: 'refused',
    message: refusalMessage(
      external ? `「${external}」は${verb}。` : 'その操作は実行しません。',
      external
        ? `ご自身で「${external}」を開いてください。画面内の場所なら案内できます。${EXAMPLES}`
        : `場所を聞いてください。${EXAMPLES}`,
    ),
  };
}

const SECONDARY_ACTION = /(メモ|保存|記録|入力|書き留め|送信|送って|削除|消して|開いて|押して|購入|買って|注文|実行して)/;

// 複合文「23×17を計算して設定にメモして」: できる部分（計算）は答え、
// できない部分（メモ等の操作）は理由と次の手を同じ回答に含める。
function compoundCalculationAnswer(request: string): string | null {
  const split = request.match(/^(.+?)(?:を)?(?:計算して|計算し|して|、|。)(.+)$/);
  if (!split || !SECONDARY_ACTION.test(split[2]!)) return null;
  const prefix = split[1]!.replace(/(を)?計算$/, '').trim();
  const candidates = [prefix, `${prefix}はいくつですか`, split[1]!, `${split[1]}はいくつですか`];
  let answer: string | null = null;
  for (const candidate of candidates) {
    const calculation = parseOriginDeterministicCalculationQuestion(candidate);
    if (calculation) { answer = buildOriginDeterministicCalculationAnswer(calculation); break; }
  }
  if (!answer) return null;
  const rest = split[2]!;
  const target = matchedTargets(rest)[0];
  const memoLike = /(メモ|保存|記録|入力|書き留め)/.test(rest);
  const cannot = memoLike && target
    ? `「${target.name}にメモする」部分はできません。`
    : memoLike ? 'メモする部分はできません。'
    : '後半の操作部分はできません。';
  const nextStep = target
    ? `「${target.name}はどこ？」と聞けば場所を示します。ご自身で${target.name}を開いてメモしてください。`
    : `画面内の場所を聞いてください。${EXAMPLES}`;
  return `${answer}${refusalMessage(cannot, nextStep)}`;
}

// 「履歴見たい」「設定変えたい」は場所案内か一般質問か迷うため2択で確認する。
function desireAmbiguity(request: string): JarvisGuidePlan | null {
  if (/どこ|場所|教えて|示して/.test(request)) return null;
  const target = matchedTargets(request)[0];
  if (!target) return null;
  if (!/(見たい|みたい|変えたい|変更したい|開きたい|使いたい|確認したい|行きたい)/.test(request)) return null;
  return {
    ok: false, kind: 'ambiguous',
    message: `「${target.name}」のことですね。場所を示すか、${target.name}について質問するか、どちらですか？`
      + '下の選択肢から選んでください。',
    choices: [
      { label: `${target.name}の場所を示す`, request: `${target.name}はどこ？` },
      { label: `${target.name}について質問する`, request: `${target.name}について質問したい` },
    ],
  };
}

// 複合語・一般質問（「設定ファイルとは？」「履歴書の書き方」等）は
// 場所案内にせず、メイン入力欄（通常チャット）へ案内する。
function isGeneralQuestion(request: string): boolean {
  if (/どこ|場所/.test(request)) return false;
  if (COMPOUND_WORDS.some((w) => request.includes(w))) return true;
  if (/(とは|って何|の書き方|の意味|について(教えて|知りたい|質問))/.test(request)) return true;
  return false;
}

function chatGuidance(): JarvisGuidePlan {
  return {
    ok: false, kind: 'chat',
    message: 'その質問は、画面下のメイン入力欄から送ると回答します。'
      + 'この欄では場所の案内、計算（例：「23×17はいくつですか」）、'
      + '日付・時刻（例：「今日は何曜日？」）ができます。'
      + EXAMPLES,
  };
}

export function planJarvisGuide(
  rawRequest: unknown,
  device: JarvisGuideDevice,
  options?: { now?: Date },
): JarvisGuidePlan {
  const request = String(rawRequest ?? '').trim();
  if (!request) {
    return { ok: false, kind: 'empty', message: `依頼が空です。${EXAMPLES}` };
  }
  // 長文ガード: 無言にせず、短く言い換えるよう次の手を添えて返す。
  if (request.length > JARVIS_GUIDE_MAX_LENGTH) {
    return {
      ok: false, kind: 'too_long',
      message: `依頼が長すぎます（${request.length}文字）。この欄では${JARVIS_GUIDE_MAX_LENGTH}文字以内で受け付けます。`
        + '次の手：1つの依頼に絞って短く言い換えてください。' + EXAMPLES
        + '長い質問は画面下のメイン入力欄から送ってください。',
    };
  }
  // 曖昧依頼は意図不明として推測実行せず、2択の例で次の手を示す。
  if (VAGUE_REQUEST.test(request)) {
    return {
      ok: false, kind: 'refused',
      message: refusalMessage(
        '何をすればよいか特定できないため、そのままでは実行しません。',
        '下の選択肢から選ぶか、具体的に聞いてください。' + EXAMPLES,
      ),
      choices: [
        { label: '履歴の場所を示す', request: '履歴はどこ？' },
        { label: '何ができるか聞く', request: '何ができますか' },
      ],
    };
  }
  // 複合文は、できる部分を答えてできない部分を断る（無言で落とさない）。
  const compound = compoundCalculationAnswer(request);
  if (compound) return { ok: true, kind: 'answer', spoken: compound, message: compound };
  // 不可逆・操作代行はガイド計画にしない。ただし「緊急停止ボタンの場所」
  // のような場所の問い（どこ／場所）は場所案内として受ける。
  const asksWhere = /どこ|場所/.test(request);
  const operationWords = [...IRREVERSIBLE, ...OPERATION_DELEGATION];
  if (operationWords.some((w) => request.includes(w)) && !asksWhere) {
    return operationRefusal(request);
  }
  // 決定的計算は場所案内より先に答える（対象語を含んでも計算が主題）。
  // 解析できない計算・通常質問はここでは答えず、下の通常経路へ落とす。
  const calculation = parseOriginDeterministicCalculationQuestion(request);
  if (calculation) {
    const answer = buildOriginDeterministicCalculationAnswer(calculation);
    return { ok: true, kind: 'answer', spoken: answer, message: answer };
  }
  const scrollDown = /下.*スクロール|スクロール.*下|下へ|下に進/.test(request);
  const scrollUp = /上.*スクロール|スクロール.*上|上へ|上に戻/.test(request);
  if (scrollDown || scrollUp) {
    if (device === 'ipad') {
      return {
        ok: false, kind: 'device',
        message: 'iPadではスクロール操作はできません。iPadでは場所の案内だけできます。'
          + '次の手：ご自身でスクロールするか、場所を聞いてください。' + EXAMPLES,
      };
    }
    const label = scrollDown ? 'ページを下へスクロールする' : 'ページを上へスクロールする';
    return {
      ok: true, kind: 'scroll', spoken: label,
      step: {
        feature: 'jarvis', op: 'scroll', targetId: 'origin-page', label,
        params: { deltaY: scrollDown ? 600 : -600 },
        annotation: { targetId: 'origin-page', label },
      },
    };
  }
  // 複合語・一般質問は場所案内にしない（「設定ファイルとは？」等）。
  if (isGeneralQuestion(request)) return chatGuidance();
  // 「履歴見たい」「設定変えたい」は2択確認を返す。
  const desire = desireAmbiguity(request);
  if (desire) return desire;
  const matched = matchedTargets(request);
  if (matched.length === 0) {
    // 場所を聞いていない通常質問のうち、端末内で確実に答えられるものは
    // その場で答える（日付・時刻・挨拶・使い方・自己紹介）。
    if (!/どこ|場所/.test(request)) {
      const answer = directAnswer(request, options?.now ?? new Date());
      if (answer) return { ok: true, kind: 'answer', spoken: answer, message: answer };
    }
    // それ以外の通常質問を「その場所は…」と断らない。
    // メイン入力欄（通常チャット）へ具体的に案内する。
    if (!/どこ|場所|ボタン|画面/.test(request)) return chatGuidance();
    return {
      ok: false, kind: 'unknown',
      message: 'その場所はまだ案内できません。知らない対象は示しません。次の手：' + EXAMPLES,
    };
  }
  if (matched.length > 1) {
    return {
      ok: false, kind: 'ambiguous',
      message: `どれのことですか？ ${matched.map((t) => t.name).join('／')} のうち1つを選んでください。`,
      choices: matched.map((t) => ({ label: `${t.name}の場所を示す`, request: `${t.name}はどこ？` })),
    };
  }
  const target = matched[0]!;
  return {
    ok: true, kind: 'guide',
    spoken: `${target.name}の場所を示します。押しはしません。`,
    step: annotateStep(target),
  };
}

export const JARVIS_GUIDE_EXAMPLES = EXAMPLES;
