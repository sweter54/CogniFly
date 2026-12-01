import { describe, expect, it } from 'vitest';
import { linkState, NO_LINK_TEXT, type LinkView } from '../src/logic/link-state.js';

const view = (over: Partial<LinkView> = {}): LinkView => ({
  loggedIn: true, workFolder: '/w', offline: false, updatedAt: '2026-12-01T10:00:00Z', tasksNote: null, ...over,
});

describe('linkState', () => {
  it('a_working_session_shows_the_inbox', () => {
    expect(linkState(view())).toEqual({ down: false, message: '' });
  });

  it('a_note_from_the_server_replaces_the_inbox_and_is_the_message', () => {
    const note = 'Przełączanie zadań: zadania tej firmy przechodzą do CDC.';
    expect(linkState(view({ tasksNote: note, updatedAt: null }))).toEqual({ down: true, message: note });
    expect(linkState(view({ tasksNote: note }))).toEqual({ down: true, message: note });
  });

  it('offline_before_any_successful_poll_has_nothing_to_show', () => {
    expect(linkState(view({ offline: true, updatedAt: null }))).toEqual({ down: true, message: NO_LINK_TEXT });
  });

  it('offline_after_a_successful_poll_keeps_the_tasks_on_screen', () => {
    expect(linkState(view({ offline: true }))).toEqual({ down: false, message: '' });
  });

  it('logged_out_or_unfinished_setup_is_not_a_lost_link', () => {
    expect(linkState(view({ loggedIn: false, tasksNote: 'x', offline: true, updatedAt: null })).down).toBe(false);
    expect(linkState(view({ workFolder: '', tasksNote: 'x' })).down).toBe(false);
  });
});
