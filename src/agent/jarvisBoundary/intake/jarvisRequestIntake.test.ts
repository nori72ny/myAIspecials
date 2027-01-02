import { describe, expect, it } from "vitest";
import {
  JarvisRequestIntake,
  encodeIntakeFragment,
  containsSecretLike,
  type IntakePayloadV1,
} from "./jarvisRequestIntake.js";

const NOW = 1_767_000_000_000;
const base = "https://origin-personal.vercel.app/?jarvis=preview&jarvisUnified=1";

function payload(over: Partial<IntakePayloadV1> = {}): IntakePayloadV1 {
  return { v: 1, id: "nonce-1234567890abcd", issuedAt: NOW, text: "明日の天気を調べて", ...over };
}
function url(p: IntakePayloadV1): string {
  return base + encodeIntakeFragment(p);
}

describe("JarvisRequestIntake", () => {
  it("正常系: 受け取りは保留まで。下書き化は画面ボタン確認後のみ", () => {
    const intake = new JarvisRequestIntake(true);
    const r = intake.receiveFromUrl(url(payload()), NOW + 1_000);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.pending.text).toBe("明日の天気を調べて");
    expect(r.strippedUrl).toBe(base); // フラグメント消去用URL
    // 確認なしでは下書きに入らない（自動送信・自動入力なし）
    expect(intake.confirmToDraft(NOW + 2_000, false)).toBeNull();
    expect(intake.confirmToDraft(NOW + 2_000, true)).toBe("明日の天気を調べて");
    // 一度使ったら消える
    expect(intake.confirmToDraft(NOW + 3_000, true)).toBeNull();
    expect(intake.currentPending(NOW + 3_000)).toBeNull();
  });

  it("既定OFFでは受け取らない", () => {
    const intake = new JarvisRequestIntake(false);
    const r = intake.receiveFromUrl(url(payload()), NOW);
    expect(r).toMatchObject({ ok: false, reason: "DISABLED" });
  });

  it("クエリ文字列経由は受け付けない（サーバーログに残る経路を塞ぐ）", () => {
    const intake = new JarvisRequestIntake(true);
    const frag = encodeIntakeFragment(payload()).slice(1);
    const r = intake.receiveFromUrl(`https://origin-personal.vercel.app/?${frag}`, NOW);
    expect(r).toMatchObject({ ok: false, reason: "NO_FRAGMENT" });
  });

  it("期限切れ（60秒超）と未来時刻は拒否", () => {
    const intake = new JarvisRequestIntake(true);
    expect(intake.receiveFromUrl(url(payload()), NOW + 61_000)).toMatchObject({ ok: false, reason: "EXPIRED" });
    expect(intake.receiveFromUrl(url(payload({ id: "nonce-abcdefgh123456", issuedAt: NOW + 60_000 })), NOW))
      .toMatchObject({ ok: false, reason: "EXPIRED" });
  });

  it("同じnonceの再利用（リプレイ）は拒否", () => {
    const intake = new JarvisRequestIntake(true);
    expect(intake.receiveFromUrl(url(payload()), NOW).ok).toBe(true);
    intake.dismiss(NOW + 1_000);
    expect(intake.receiveFromUrl(url(payload()), NOW + 2_000)).toMatchObject({ ok: false, reason: "REPLAY" });
  });

  it("保留中は2件目を受け取らない", () => {
    const intake = new JarvisRequestIntake(true);
    expect(intake.receiveFromUrl(url(payload()), NOW).ok).toBe(true);
    const second = payload({ id: "nonce-zzzzzzzz123456", text: "別の依頼" });
    expect(intake.receiveFromUrl(url(second), NOW + 1_000)).toMatchObject({ ok: false, reason: "PENDING_EXISTS" });
  });

  it("余分な項目（画面ラベル等）を含むスキーマは拒否", () => {
    const intake = new JarvisRequestIntake(true);
    const evil = { ...payload(), screenLabels: ["残高 100万円"] } as unknown as IntakePayloadV1;
    expect(intake.receiveFromUrl(url(evil), NOW)).toMatchObject({ ok: false, reason: "SCHEMA" });
  });

  it("フラグメントに他項目を混ぜたら拒否", () => {
    const intake = new JarvisRequestIntake(true);
    expect(intake.receiveFromUrl(url(payload()) + "&extra=1", NOW)).toMatchObject({ ok: false, reason: "SCHEMA" });
  });

  it("秘密らしい文は拒否（電話・メール・カード・認証コード・パスワード）", () => {
    const intake = new JarvisRequestIntake(true);
    const cases = [
      "09012345678に電話して",
      "test@example.comに送って",
      "4111 1111 1111 1111で払って",
      "認証コード 123456 を入れて",
      "パスワードは abc12345 です",
    ];
    cases.forEach((text, i) => {
      const p = payload({ id: `nonce-secretcase${String(i).padStart(4, "0")}`, text });
      expect(intake.receiveFromUrl(url(p), NOW), text).toMatchObject({ ok: false, reason: "SECRET_LIKE" });
    });
    expect(containsSecretLike("明日の天気を調べて")).toBe(false);
    expect(containsSecretLike("会議は15時から")).toBe(false);
  });

  it("長すぎる文・空文・制御文字は拒否", () => {
    const intake = new JarvisRequestIntake(true);
    expect(intake.receiveFromUrl(url(payload({ text: "あ".repeat(501) })), NOW))
      .toMatchObject({ ok: false, reason: "TOO_LARGE" });
    expect(intake.receiveFromUrl(url(payload({ id: "nonce-emptycase12345", text: "   " })), NOW))
      .toMatchObject({ ok: false, reason: "EMPTY" });
    expect(intake.receiveFromUrl(url(payload({ id: "nonce-ctrlcase123456", text: "調べて\u0007" })), NOW))
      .toMatchObject({ ok: false, reason: "SCHEMA" });
  });

  it("壊れた符号化・壊れたJSONは拒否し、消去用URLは返す", () => {
    const intake = new JarvisRequestIntake(true);
    const r = intake.receiveFromUrl(base + "#jarvisReq=!!!not-base64!!!", NOW);
    expect(r.ok).toBe(false);
    expect(r.strippedUrl).toBe(base);
  });

  it("保留は期限で消え、監査に本文が残らない", () => {
    const intake = new JarvisRequestIntake(true);
    expect(intake.receiveFromUrl(url(payload()), NOW).ok).toBe(true);
    expect(intake.currentPending(NOW + 61_000)).toBeNull();
    const auditJson = JSON.stringify(intake.auditLog());
    expect(auditJson).not.toContain("天気");
    expect(intake.auditLog().map((a) => a.code)).toContain("RECEIVED");
  });

  it("ゼロ幅・双方向制御文字は除去される", () => {
    const intake = new JarvisRequestIntake(true);
    const p = payload({ text: "天気\u202Eを調べて\u200B" });
    const r = intake.receiveFromUrl(url(p), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.pending.text).toBe("天気を調べて");
  });
});
