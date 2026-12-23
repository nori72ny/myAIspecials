import { describe, expect, it } from 'vitest';
import { planJarvisGuide } from './originJarvisGuidePlanner';

describe('JARVISガイド計画（依頼文→実在要素の案内のみ）', () => {
  it.each([
    ['履歴はどこ？', 'history-drawer-toggle'],
    ['サイドバーを教えて', 'sidebar-toggle'],
    ['メニューの場所', 'sidebar-toggle'],
    ['トップに戻るロゴはどこ', 'origin-logo-home'],
    ['マイクはどこ？', 'voice-input-button'],
    ['緊急停止ボタンの場所を教えて', 'origin-jarvis-stop'],
    ['設定はどこ？', 'sidebar-settings'],
    ['設定の場所を教えて', 'sidebar-settings'],
  ])('「%s」は %s の annotate 計画になる（押さない）', (request, targetId) => {
    const plan = planJarvisGuide(request, 'pc');
    expect(plan.ok).toBe(true);
    if (plan.ok === false || plan.kind === 'answer') return;
    expect(plan.step.op).toBe('annotate');
    expect(plan.step.targetId).toBe(targetId);
    expect(plan.step.annotation).toEqual({ targetId, label: plan.step.label });
    expect(plan.step.label).toContain('押しません');
  });

  it('設定は新規画面の下部ナビを代替対象に持つ（表示中の方を示す）', () => {
    const plan = planJarvisGuide('設定はどこ？', 'pc');
    expect(plan.ok).toBe(true);
    if (plan.ok === false || plan.kind === 'answer') return;
    expect(plan.step.params).toEqual({ fallbackTargetIds: ['origin-shell-v66-settings'] });
    expect(plan.spoken).toContain('設定の場所を示します');
  });

  it('iPadでも annotate は計画できる', () => {
    const plan = planJarvisGuide('履歴はどこ？', 'ipad');
    expect(plan.ok).toBe(true);
  });

  it('下スクロールは scroll 計画、iPadでは見える形で断る', () => {
    const pc = planJarvisGuide('下にスクロールして', 'pc');
    expect(pc.ok).toBe(true);
    if (pc.ok && pc.kind !== 'answer') expect(pc.step.params).toEqual({ deltaY: 600 });
    const ipad = planJarvisGuide('下にスクロールして', 'ipad');
    expect(ipad.ok).toBe(false);
    if (ipad.ok === false) expect(ipad.kind).toBe('device');
  });

  it.each(['メールを送信して', 'このファイルを削除して', 'これを買って', 'ボタンを押して', '設定を押して'])(
    '不可逆・実行系「%s」は計画にせず断る', (request) => {
      const plan = planJarvisGuide(request, 'pc');
      expect(plan.ok).toBe(false);
      if (plan.ok === false) expect(plan.kind).toBe('refused');
    },
  );

  it('「設定を押して」は理由と次の手（言い換え案内）を必ず返す', () => {
    const plan = planJarvisGuide('設定を押して', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) {
      expect(plan.kind).toBe('refused');
      expect(plan.message).toContain('「設定」は押せません');
      expect(plan.message).toContain('読み取り専用');
      expect(plan.message).toContain('次の手：「設定はどこ？」');
      expect(plan.message).toContain('ご自身で押してください');
    }
    const generic = planJarvisGuide('メールを送信して', 'pc');
    if (generic.ok === false) {
      expect(generic.message).toContain('実行しません');
      expect(generic.message).toContain('次の手');
    }
  });

  it('知らない対象は捏造せず例を添えて断る', () => {
    const plan = planJarvisGuide('天気予報のボタンはどこ？', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) {
      expect(plan.kind).toBe('unknown');
      expect(plan.message).toContain('履歴はどこ？');
    }
  });

  it('複数対象は勝手に選ばず聞き返す', () => {
    const plan = planJarvisGuide('設定と履歴はどこ？', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) expect(plan.kind).toBe('ambiguous');
    const plan2 = planJarvisGuide('履歴とサイドバーはどこ？', 'pc');
    expect(plan2.ok).toBe(false);
    if (plan2.ok === false) expect(plan2.kind).toBe('ambiguous');
  });

  it.each([
    ['23×17はいくつですか', '391'],
    ['1234円に消費税10%を加えると何円ですか', '1,357'],
  ])('計算質問「%s」は場所案内と誤認せず答える', (request, expected) => {
    const plan = planJarvisGuide(request, 'pc');
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.kind === 'answer') expect(plan.message).toContain(expected);
    else throw new Error('answer kind expected');
  });

  // 固定時刻: 2026-12-23T12:59:41Z = 日本時間 2026年12月23日（水曜日）21:59
  const fixedNow = new Date('2026-12-23T12:59:41Z');

  it.each([
    ['今日は何曜日ですか', '今日は2026年12月23日（水曜日）です'],
    ['今日は何日？', '今日は2026年12月23日（水曜日）です'],
    ['明日は何曜日？', '明日は2026年12月24日（木曜日）です'],
    ['昨日は何日でしたか', '昨日は2026年12月22日（火曜日）です'],
    ['今何時ですか', '今は日本時間で21:59です'],
    ['現在の時刻を教えて', '今は日本時間で21:59です'],
  ])('日付・時刻「%s」は日本時間で直接答える', (request, expected) => {
    const plan = planJarvisGuide(request, 'pc', { now: fixedNow });
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.kind === 'answer') expect(plan.message).toContain(expected);
    else throw new Error('answer kind expected');
  });

  it.each([
    ['こんにちは', 'JARVISガイドです'],
    ['ありがとうございます', 'どういたしまして'],
    ['元気ですか？', '元気です'],
    ['あなたは誰ですか', 'ORIGINのJARVISガイドです'],
    ['何ができますか', 'できることは3つです'],
    ['使い方を教えて', 'できることは3つです'],
  ])('通常質問「%s」は直接答える', (request, expected) => {
    const plan = planJarvisGuide(request, 'pc', { now: fixedNow });
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.kind === 'answer') expect(plan.message).toContain(expected);
    else throw new Error('answer kind expected');
  });

  it('文脈依存の時刻質問は現在時刻で答えずメイン入力欄へ案内する', () => {
    const plan = planJarvisGuide('会議は何時ですか', 'pc', { now: fixedNow });
    expect(plan.ok).toBe(false);
    if (plan.ok === false) {
      expect(plan.kind).toBe('chat');
      expect(plan.message).not.toContain('21:59');
    }
  });

  it('対象語を含む質問は直接回答より場所案内を優先する', () => {
    const plan = planJarvisGuide('設定の使い方を教えて', 'pc', { now: fixedNow });
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.kind !== 'answer') expect(plan.step.targetId).toBe('sidebar-settings');
    else throw new Error('guide kind expected');
  });

  it('計算・日付以外の通常質問は場所の断り文にせずメイン入力欄へ案内する', () => {
    const plan = planJarvisGuide('今日のニュースを教えて', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) {
      expect(plan.kind).toBe('chat');
      expect(plan.message).toContain('メイン入力欄');
      expect(plan.message).not.toContain('その場所は');
    }
  });

  it('空依頼は断る', () => {
    expect(planJarvisGuide('  ', 'pc').ok).toBe(false);
    expect(planJarvisGuide(null, 'pc').ok).toBe(false);
  });

  // Antigravity検査（2026-12-24）の境界5件。
  it.each(['設定ファイルとは？', '履歴書の書き方'])(
    '複合語・一般質問「%s」は場所案内にせずメイン入力欄へ案内する', (request) => {
      const plan = planJarvisGuide(request, 'pc');
      expect(plan.ok).toBe(false);
      if (plan.ok === false) {
        expect(plan.kind).toBe('chat');
        expect(plan.message).toContain('メイン入力欄');
      }
    },
  );

  it('複合文「23×17を計算して設定にメモして」は計算回答＋メモ不可の理由と次の手を返す', () => {
    const plan = planJarvisGuide('23×17を計算して設定にメモして', 'pc');
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.kind === 'answer') {
      expect(plan.message).toContain('391');
      expect(plan.message).toContain('「設定にメモする」部分はできません');
      expect(plan.message).toContain('読み取り専用');
      expect(plan.message).toContain('次の手：「設定はどこ？」');
      expect(plan.message).toContain('ご自身で設定を開いてメモしてください');
    } else throw new Error('answer kind expected');
  });

  it.each([
    ['履歴見たい', '履歴'],
    ['設定変えたい', '設定'],
  ])('迷う依頼「%s」は2択確認（choices）を返す', (request, name) => {
    const plan = planJarvisGuide(request, 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) {
      expect(plan.kind).toBe('ambiguous');
      expect(plan.choices).toEqual([
        { label: `${name}の場所を示す`, request: `${name}はどこ？` },
        { label: `${name}について質問する`, request: `${name}について質問したい` },
      ]);
    }
    // 2択の行き先も決定的に処理できる（場所案内／一般質問）。
    const guide = planJarvisGuide(`${name}はどこ？`, 'pc');
    expect(guide.ok).toBe(true);
    const chat = planJarvisGuide(`${name}について質問したい`, 'pc');
    expect(chat.ok).toBe(false);
    if (chat.ok === false) expect(chat.kind).toBe('chat');
  });

  // 拒否5パターン: すべて結論→理由→次の手の形。
  it.each([
    ['設定を押して', '「設定」は押せません'],
    ['設定を開いて', '「設定」は開けません'],
    ['履歴を消して', '「履歴」は消せません'],
    ['LINEを開いて', '「LINE」は開けません'],
    ['あれやって', '特定できないため'],
    ['いい感じにして', '特定できないため'],
  ])('拒否「%s」は結論→理由→次の手で返す', (request, conclusion) => {
    const plan = planJarvisGuide(request, 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) {
      expect(plan.kind).toBe('refused');
      expect(plan.message).toContain(conclusion);
      expect(plan.message).toContain('読み取り専用');
      expect(plan.message).toContain('次の手：');
      // 結論が理由より前、理由が次の手より前にあること。
      expect(plan.message.indexOf(conclusion)).toBeLessThan(plan.message.indexOf('読み取り専用'));
      expect(plan.message.indexOf('読み取り専用')).toBeLessThan(plan.message.indexOf('次の手：'));
    }
  });

  it('曖昧依頼は2択の例（choices）も返す', () => {
    const plan = planJarvisGuide('あれやって', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) expect(plan.choices?.length).toBe(2);
  });

  it('拒否対象の場所案内への言い換え（guideRequest）を返す', () => {
    const plan = planJarvisGuide('設定を開いて', 'pc');
    expect(plan.ok).toBe(false);
    if (plan.ok === false) expect(plan.guideRequest).toBe('設定はどこ？');
  });

  // 異常系: 空・空白・判定不能・長文。
  it('異常系: 空・空白は empty、判定不能は次の手つき、長文は too_long', () => {
    for (const input of ['', '   ', null, undefined]) {
      const plan = planJarvisGuide(input, 'pc');
      expect(plan.ok).toBe(false);
      if (plan.ok === false) {
        expect(plan.kind).toBe('empty');
        expect(plan.message).toContain('履歴はどこ？');
      }
    }
    const unknown = planJarvisGuide('天気予報のボタンはどこ？', 'pc');
    expect(unknown.ok).toBe(false);
    if (unknown.ok === false) {
      expect(unknown.kind).toBe('unknown');
      expect(unknown.message).toContain('次の手');
    }
    const long = planJarvisGuide('あ'.repeat(201), 'pc');
    expect(long.ok).toBe(false);
    if (long.ok === false) {
      expect(long.kind).toBe('too_long');
      expect(long.message).toContain('長すぎます');
      expect(long.message).toContain('短く言い換えてください');
    }
    // ちょうど200文字は長文ガードに当たらない。
    const boundary = planJarvisGuide('あ'.repeat(200), 'pc');
    if (boundary.ok === false) expect(boundary.kind).not.toBe('too_long');
  });
});
