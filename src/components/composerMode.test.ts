import { describe, expect, it } from 'vitest';
import {
  composerModeHint,
  composerModeMeta,
  isHandoffComposerMode,
  resolveComposerSend,
  starterChipMode,
  toggleComposerMode,
  type ComposerMode,
} from './composerMode';

const base = { text: '依頼文', attachmentCount: 0, isLoading: false, isOffline: false };

describe('composerMode（P1-7第2段）', () => {
  it('トグルは再選択で解除、別モードで置き換え（排他）', () => {
    expect(toggleComposerMode(null, 'agent')).toBe('agent');
    expect(toggleComposerMode('agent', 'agent')).toBeNull();
    expect(toggleComposerMode('agent', 'image')).toBe('image');
    expect(toggleComposerMode('research', 'research')).toBeNull();
  });

  it('候補チップ種別からモードを決める（メールはモードなし）', () => {
    expect(starterChipMode('news')).toBe('research');
    expect(starterChipMode('proposal')).toBe('documents');
    expect(starterChipMode('image')).toBe('image');
    expect(starterChipMode('mail')).toBeNull();
  });

  it('全モードにラベル・送信先説明・placeholderがある（ja/en）', () => {
    const modes: ComposerMode[] = ['research', 'agent', 'coding', 'image', 'documents'];
    for (const mode of modes) {
      for (const language of ['ja', 'en'] as const) {
        const meta = composerModeMeta(mode, language);
        expect(meta.label.length).toBeGreaterThan(0);
        expect(meta.description.length).toBeGreaterThan(0);
        expect(meta.placeholder.length).toBeGreaterThan(0);
      }
    }
    // research の placeholder は現行文言を維持する
    expect(composerModeMeta('research', 'ja').placeholder).toBe('調べたいことを書いてください');
  });

  it('通常・research は生成中・オフラインでも現行経路（キュー等）へ渡す', () => {
    expect(resolveComposerSend({ ...base, mode: null })).toEqual({ action: 'chat', reason: null });
    expect(resolveComposerSend({ ...base, mode: 'research' })).toEqual({ action: 'research', reason: null });
    expect(resolveComposerSend({ ...base, mode: null, isLoading: true }).action).toBe('chat');
    expect(resolveComposerSend({ ...base, mode: 'research', isLoading: true }).action).toBe('research');
    expect(resolveComposerSend({ ...base, mode: null, isOffline: true }).action).toBe('chat');
    expect(resolveComposerSend({ ...base, mode: 'research', isOffline: true }).action).toBe('research');
  });

  it('agent/coding/image は依頼文があれば各経路へ振り分ける', () => {
    for (const mode of ['agent', 'coding', 'image'] as const) {
      expect(isHandoffComposerMode(mode)).toBe(true);
      expect(resolveComposerSend({ ...base, mode })).toEqual({ action: mode, reason: null });
      // 添付があっても依頼文があれば送れる
      expect(resolveComposerSend({ ...base, mode, attachmentCount: 1 }).action).toBe(mode);
    }
    expect(isHandoffComposerMode('research')).toBe(false);
    expect(isHandoffComposerMode('documents')).toBe(false);
    expect(isHandoffComposerMode(null)).toBe(false);
  });

  it('agent/coding/image は空欄・添付のみでは送れない', () => {
    for (const mode of ['agent', 'coding', 'image'] as const) {
      expect(resolveComposerSend({ ...base, mode, text: '' }))
        .toEqual({ action: 'blocked', reason: 'empty' });
      expect(resolveComposerSend({ ...base, mode, text: '  ', attachmentCount: 2 }))
        .toEqual({ action: 'blocked', reason: 'empty' });
    }
  });

  it('agent/coding/image はオフライン・生成中では送れない', () => {
    for (const mode of ['agent', 'coding', 'image'] as const) {
      expect(resolveComposerSend({ ...base, mode, isOffline: true }))
        .toEqual({ action: 'blocked', reason: 'offline' });
      expect(resolveComposerSend({ ...base, mode, isLoading: true }))
        .toEqual({ action: 'blocked', reason: 'loading' });
    }
  });

  it('documents は通常送信だが生成中はキューに入れない', () => {
    expect(resolveComposerSend({ ...base, mode: 'documents' })).toEqual({ action: 'documents', reason: null });
    expect(resolveComposerSend({ ...base, mode: 'documents', isOffline: true }).action).toBe('documents');
    expect(resolveComposerSend({ ...base, mode: 'documents', isLoading: true }))
      .toEqual({ action: 'blocked', reason: 'loading' });
    expect(resolveComposerSend({ ...base, mode: 'documents', text: '', attachmentCount: 1 }).action)
      .toBe('documents');
  });

  it('通常・research・documents の完全な空欄は送れない', () => {
    for (const mode of [null, 'research', 'documents'] as const) {
      expect(resolveComposerSend({ ...base, mode, text: '' }))
        .toEqual({ action: 'blocked', reason: 'empty' });
      expect(resolveComposerSend({ ...base, mode, text: '', attachmentCount: 1 }).action)
        .not.toBe('blocked');
    }
  });

  it('理由表示は必要な組み合わせだけに出る', () => {
    expect(composerModeHint('agent', 'empty', 'ja')).toContain('依頼文');
    expect(composerModeHint('coding', 'offline', 'ja')).toContain('オフライン');
    expect(composerModeHint('image', 'loading', 'ja')).toContain('終わってから');
    expect(composerModeHint('documents', 'loading', 'ja')).toContain('終わってから');
    expect(composerModeHint('documents', 'empty', 'ja')).toBeNull();
    expect(composerModeHint('research', 'empty', 'ja')).toBeNull();
    expect(composerModeHint(null, 'empty', 'ja')).toBeNull();
    expect(composerModeHint('agent', null, 'ja')).toBeNull();
    expect(composerModeHint('agent', 'empty', 'en')).toContain('Write the request');
  });
});
