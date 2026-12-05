import { describe, expect, it } from 'vitest';
import { CHOOSE_COMPANY_TEXT, linkState, linkStatus, NO_LINK_TEXT, type LinkView } from '../src/logic/link-state.js';

const view = (over: Partial<LinkView> = {}): LinkView => ({
  loggedIn: true, workFolder: '/w', offline: false, updatedAt: '2026-12-01T10:00:00Z', tasksNote: null, chooseCompany: false,
  blocked: null, companies: [{}], ...over,
});

describe('linkStatus', () => {
  it('offline_is_brak_even_with_a_note', () => {
    expect(linkStatus(view({ offline: true }))).toBe('brak');
    expect(linkStatus(view({ offline: true, tasksNote: 'CDC nie odpowiada' }))).toBe('brak');
  });

  it('a_note_without_offline_is_odmowa', () => {
    expect(linkStatus(view({ tasksNote: 'Przełączanie zadań' }))).toBe('odmowa');
  });

  it('no_poll_yet_is_sprawdzam_and_a_poll_is_ok', () => {
    expect(linkStatus(view({ updatedAt: null }))).toBe('sprawdzam');
    expect(linkStatus(view())).toBe('ok');
  });
});

describe('choose company', () => {
  it('choose_company_is_a_lost_link_with_its_own_message', () => {
    expect(linkState(view({ chooseCompany: true }))).toEqual({ down: true, message: CHOOSE_COMPANY_TEXT, choice: true });
    expect(CHOOSE_COMPANY_TEXT).toBe('Wybierz firmę, w której chcesz pracować.');
    expect(linkState(view({ chooseCompany: true, loggedIn: false })).down).toBe(false);
    expect(linkState(view({ chooseCompany: true, workFolder: '' })).down).toBe(false);
    expect(linkState(view({ chooseCompany: true, tasksNote: 'x' })).message).toBe(CHOOSE_COMPANY_TEXT);
  });
});

describe('linkState', () => {
  it('a_working_session_shows_the_inbox', () => {
    expect(linkState(view())).toEqual({ down: false, message: '', choice: false });
  });

  it('a_note_from_the_server_replaces_the_inbox_and_is_the_message', () => {
    const note = 'Przełączanie zadań: zadania tej firmy przechodzą do CDC.';
    expect(linkState(view({ tasksNote: note, updatedAt: null }))).toEqual({ down: true, message: note, choice: false });
    expect(linkState(view({ tasksNote: note }))).toEqual({ down: true, message: note, choice: false });
  });

  it('offline_before_any_successful_poll_has_nothing_to_show', () => {
    expect(linkState(view({ offline: true, updatedAt: null }))).toEqual({ down: true, message: NO_LINK_TEXT, choice: false });
  });

  it('offline_after_a_successful_poll_keeps_the_tasks_on_screen', () => {
    expect(linkState(view({ offline: true }))).toEqual({ down: false, message: '', choice: false });
  });

  it('logged_out_or_unfinished_setup_is_not_a_lost_link', () => {
    expect(linkState(view({ loggedIn: false, tasksNote: 'x', offline: true, updatedAt: null })).down).toBe(false);
    expect(linkState(view({ workFolder: '', tasksNote: 'x' })).down).toBe(false);
  });
});

describe('blocked work with several companies', () => {
  it('shows_the_panel_with_the_reason_when_there_is_a_company_to_choose', () => {
    expect(linkState(view({ blocked: 'Brak dostępu do CogniFly: firma nie ma licencji na CogniFly.', companies: [{}, {}] })))
      .toEqual({ down: true, message: 'Brak dostępu do CogniFly: firma nie ma licencji na CogniFly.', choice: true });
  });

  it('with_one_company_only_the_banner_is_shown', () => {
    expect(linkState(view({ blocked: 'x', companies: [{}] })).down).toBe(false);
    expect(linkState(view({ blocked: 'x', companies: [] })).down).toBe(false);
  });
});
