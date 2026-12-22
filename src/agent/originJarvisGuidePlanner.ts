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

export type JarvisGuideDevice = 'pc' | 'android' | 'ipad';

export type JarvisGuideStep = {
  feature: 'jarvis';
  op: 'annotate' | 'scroll';
  targetId: string;
  label: string;
  params: Record<string, unknown>;
  annotation: { targetId: string; label: string };
};

export type JarvisGuidePlan =
  | { ok: true; kind: 'guide' | 'scroll'; step: JarvisGuideStep; spoken: string }
  | { ok: false; kind: 'empty' | 'unknown' | 'ambiguous' | 'refused' | 'device'; message: string };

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
const EXAMPLES = '例：「履歴はどこ？」「設定はどこ？」「下にスクロールして」';

function annotateStep(target: GuideTarget): JarvisGuideStep {
  const label = `${target.name}の場所を示す（押しません）`;
  return {
    feature: 'jarvis', op: 'annotate', targetId: target.targetId, label,
    params: target.fallbackTargetIds ? { fallbackTargetIds: target.fallbackTargetIds } : {},
    annotation: { targetId: target.targetId, label },
  };
}

export function planJarvisGuide(rawRequest: unknown, device: JarvisGuideDevice): JarvisGuidePlan {
  const request = String(rawRequest ?? '').trim();
  if (!request) {
    return { ok: false, kind: 'empty', message: `依頼が空です。${EXAMPLES}` };
  }
  // 不可逆・実行系はガイド計画にしない。ただし「緊急停止ボタンの場所」は
  // 場所案内なので許可リスト側で受ける（押す依頼は下で断る）。
  const asksWhere = /どこ|場所|教えて|示して/.test(request);
  if (IRREVERSIBLE.some((w) => request.includes(w)) && !asksWhere) {
    // 拒否は理由と次の手を必ずセットで返す（無言失敗・理由なし拒否の禁止）。
    // 対象が分かれば「◯◯はどこ？」への言い換えを具体的に示す。
    const target = TARGETS.find((t) => t.keywords.some((k) => request.includes(k)));
    return {
      ok: false, kind: 'refused',
      message: target
        ? `「${target.name}」は押せません。JARVISは読み取り専用のガイドのみで、`
          + '送信・削除・購入・押す操作は実行しません。'
          + `次の手：「${target.name}はどこ？」と聞けば場所を示します。`
          + '示されたボタンをご自身で押してください。'
        : 'その操作は実行しません。JARVISは読み取り専用のガイドのみで、'
          + '送信・削除・購入・押す操作はできません。'
          + '次の手：場所を聞いてください。' + EXAMPLES,
    };
  }
  const scrollDown = /下.*スクロール|スクロール.*下|下へ|下に進/.test(request);
  const scrollUp = /上.*スクロール|スクロール.*上|上へ|上に戻/.test(request);
  if (scrollDown || scrollUp) {
    if (device === 'ipad') {
      return {
        ok: false, kind: 'device',
        message: 'iPadではスクロール操作はできません。場所の案内だけできます。' + EXAMPLES,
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
  const matched = TARGETS.filter((t) => t.keywords.some((k) => request.includes(k)));
  if (matched.length === 0) {
    return {
      ok: false, kind: 'unknown',
      message: 'その場所はまだ案内できません。知らない対象は示しません。' + EXAMPLES,
    };
  }
  if (matched.length > 1) {
    return {
      ok: false, kind: 'ambiguous',
      message: `どれのことですか？ ${matched.map((t) => t.name).join('／')} のうち1つで聞いてください。`,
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
