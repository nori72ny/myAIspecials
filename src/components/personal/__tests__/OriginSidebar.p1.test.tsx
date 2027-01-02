// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import OriginSidebar from '../OriginSidebar';

afterEach(() => cleanup());

const noop = () => undefined;

describe('OriginSidebar UI/UX P1 grouping', () => {
  it('groups 11 entries into Work (5) and Look up (4) without hiding any', () => {
    render(
      <OriginSidebar
        open
        workspace="chat"
        isEn={false}
        onClose={noop}
        onNavigate={noop}
        onNewConversation={noop}
        onOpenSettings={noop}
        onOpenImagePanel={noop}
        onOpenFeatureCatalog={noop}
        onOpenDocuments={noop}
        onOpenArtifacts={noop}
      />,
    );
    expect(screen.getByText('作業')).toBeTruthy();
    expect(screen.getByText('見る・探す')).toBeTruthy();
    for (const id of [
      'sidebar-new-conversation',
      'sidebar-nav-chat',
      'sidebar-nav-agent',
      'sidebar-nav-coding',
      'sidebar-image',
      'sidebar-documents',
      'sidebar-artifacts',
      'sidebar-nav-ai-news',
      'sidebar-nav-remaining',
      'sidebar-feature-catalog',
      'sidebar-settings',
    ]) {
      expect(screen.getByTestId(id), id).toBeTruthy();
    }
    // Group order: 作業 heading before チャット, 見る・探す before 成果物.
    const work = screen.getByText('作業');
    const chat = screen.getByTestId('sidebar-nav-chat');
    const lookup = screen.getByText('見る・探す');
    const artifacts = screen.getByTestId('sidebar-artifacts');
    expect(work.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lookup.compareDocumentPosition(artifacts) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
