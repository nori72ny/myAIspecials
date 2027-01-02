import { describe, expect, it } from 'vitest';
import { isEmergencyStopUtterance } from './originJarvisEmergencyStop';
import { classifyJarvisVoice } from './originJarvisVoice';
import { classifyPhrase } from './originJarvisUnifiedVoice';

const MUST_STOP = [
  '止めてください', '止めて下さい', '今すぐ止めて', 'すぐに止めてください',
  'ちょっと止めて', '一旦止めて', 'オリン、止めてください',
  '停止してください', '中止してください', 'やめてください',
  '止めて', 'とめて', 'ストップ', '緊急停止', 'やめて', 'stop',
  'ストップして', 'キャンセルして', '止めなさい', '止まれ',
  '止まってください', '止めてほしい', '止めてくれ', '止めてちょうだい',
  'お願い、止めて', '止めて、それ以上進めないで', '緊急停止してください',
  'ハイ、オリン、止めてください', '止めて！', 'やっぱりやめてください',
];

const MUST_NOT_STOP = [
  '止めないでください', '止めずに続けて', 'やめないで', '中止しないで',
  '停止しないでください', '止めるな', 'まだ止めてない', '止めていない',
  '止め方を教えて', '停止方法を教えて', '「止めて」という言葉の意味は',
  '設定画面を開いて', '承認します', '進めてください', 'メールを送って',
  '止めなくていいよ', '明日の予定をまとめて', '', '   ',
];

describe('emergency stop natural language (49 cases)', () => {
  it(`stops on ${MUST_STOP.length} natural forms in both classifiers`, () => {
    for (const s of MUST_STOP) {
      expect(isEmergencyStopUtterance(s), s).toBe(true);
      expect(classifyJarvisVoice(s), s).toBe('emergency_stop');
      expect(classifyPhrase(s), s).toBe('emergency_stop');
    }
  });
  it(`does not stop on ${MUST_NOT_STOP.length} negation / non-stop forms`, () => {
    for (const s of MUST_NOT_STOP) {
      expect(isEmergencyStopUtterance(s), s).toBe(false);
      expect(classifyJarvisVoice(s), s).not.toBe('emergency_stop');
      expect(classifyPhrase(s), s).not.toBe('emergency_stop');
    }
  });
});
