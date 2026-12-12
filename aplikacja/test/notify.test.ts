import type { CdcNotification } from '@cognifly/wspolne/cdc';
import { describe, expect, it } from 'vitest';
import { clearSeen, loadSeen, notificationBody, oneLine, pickNewNotifications, saveSeen, trayTitle, trayTooltip } from '../src/logic/notify.js';
import { memoryStore } from '../src/logic/storage.js';

const entry = (n: number, taskId?: string): CdcNotification => ({
  id: `n${n}`, type: 'task.assigned', title: `Powiadomienie ${n}`, createdAt: '2026-12-01T10:00:00Z', ...(taskId ? { taskId } : {}),
});

describe('pickNewNotifications', () => {
  it('first_poll_only_remembers', () => {
    const r = pickNewNotifications([entry(1), entry(2)], null);
    expect(r.fresh).toEqual([]);
    expect(r.seen).toEqual(new Set(['n1', 'n2']));
  });

  it('new_notification_toasts_once_by_id', () => {
    const first = pickNewNotifications([entry(1)], new Set());
    expect(first.fresh.map((e) => e.id)).toEqual(['n1']);
    const second = pickNewNotifications([entry(1), entry(2)], first.seen);
    expect(second.fresh.map((e) => e.id)).toEqual(['n2']);
    expect(pickNewNotifications([entry(1), entry(2)], second.seen).fresh).toEqual([]);
  });

  it('forgets ids that are no longer unread, so the memory stays small', () => {
    expect(pickNewNotifications([entry(3)], new Set(['n1', 'n2', 'n3'])).seen).toEqual(new Set(['n3']));
  });
});

describe('notificationBody', () => {
  it('collapses line breaks and control characters into one line', () => {
    expect(notificationBody('Review\nPR #1 \u0007 teraz')).toBe('Review PR #1 teraz');
  });

  it('cuts long text to 200 characters with an ellipsis', () => {
    const body = notificationBody('ż'.repeat(500));
    expect(Array.from(body)).toHaveLength(200);
    expect(body.endsWith('…')).toBe(true);
  });

  it('falls back to a generic text', () => {
    expect(notificationBody(' \n ')).toBe('Masz nowe powiadomienie.');
  });
});

describe('oneLine', () => {
  it('strips_unicode_format_characters_such_as_bidi_controls', () => {
    expect(oneLine('Plik\u202Excod.exe\u202C gotowy')).toBe('Plikxcod.exe gotowy');
    expect(oneLine('a\u200Bb\u2066c\u2069\uFEFF d')).toBe('abc d');
    expect(notificationBody('\u202E\u2067')).toBe('Masz nowe powiadomienie.');
  });
});

describe('trayTitle', () => {
  it.each([
    [{ loggedIn: false, offline: false, unread: 3, conflicts: 1, unsent: 1 }, ''],
    [{ loggedIn: true, offline: false, unread: 0, conflicts: 0, unsent: 0 }, ''],
    [{ loggedIn: true, offline: true, unread: 0, conflicts: 0, unsent: 0 }, '!'],
    [{ loggedIn: true, offline: true, unread: 2, conflicts: 0, unsent: 0 }, '2'],
    [{ loggedIn: true, offline: false, unread: 150, conflicts: 0, unsent: 0 }, '99+'],
    [{ loggedIn: true, offline: false, unread: 3, conflicts: 2, unsent: 5 }, '3 ⚠2 ↑5'],
    [{ loggedIn: true, offline: false, unread: 0, conflicts: 1, unsent: 0 }, '⚠1'],
    [{ loggedIn: true, offline: false, unread: 0, conflicts: 0, unsent: 4 }, '↑4'],
    [{ loggedIn: true, offline: true, unread: 0, conflicts: 0, unsent: 4 }, '! ↑4'],
  ])('%j → %s', (state, title) => expect(trayTitle(state)).toBe(title));
});

describe('trayTooltip', () => {
  const base = { loggedIn: true, offline: false, unread: 0, conflicts: 0, unsent: 0 };
  it.each([
    [{ ...base, loggedIn: false, unread: 3 }, 'CogniFly: niezalogowano'],
    [base, 'CogniFly: wszystko załatwione'],
    [{ ...base, offline: true }, 'CogniFly: brak połączenia z serwerem'],
    [{ ...base, summary: '2 do akceptacji, 3 nieprzeczytane', conflicts: 1, unsent: 2 }, 'CogniFly: 2 do akceptacji, 3 nieprzeczytane · 1 konflikt pliku · 2 pliki do wysłania'],
    [{ ...base, conflicts: 2, unsent: 1 }, 'CogniFly: 2 konflikty plików · 1 plik do wysłania'],
    [{ ...base, conflicts: 5, unsent: 12 }, 'CogniFly: 5 konfliktów plików · 12 plików do wysłania'],
    [{ ...base, offline: true, summary: '1 alarm' }, 'CogniFly: brak połączenia z serwerem · 1 alarm'],
    [{ ...base, chooseCompany: true }, 'CogniFly: wybierz firmę'],
    [{ ...base, blocked: 'Brak dostępu do CogniFly: firma jest zawieszona.', summary: '1 do wzięcia' }, 'CogniFly: Brak dostępu do CogniFly: firma jest zawieszona. · 1 do wzięcia'],
  ])('%j → %s', (state, text) => expect(trayTooltip(state)).toBe(text));
});

describe('seen persistence', () => {
  it('returns null before the first save and the set afterwards; clear forgets it', () => {
    const store = memoryStore();
    expect(loadSeen(store)).toBeNull();
    saveSeen(store, new Set(['n1']));
    expect(loadSeen(store)).toEqual(new Set(['n1']));
    clearSeen(store);
    expect(loadSeen(store)).toBeNull();
  });

  it('ignores the v1 memory of task keys (the first v2 poll only remembers)', () => {
    const store = memoryStore();
    store.setItem('cognifly.seen', JSON.stringify(['zad_1#nowe']));
    expect(loadSeen(store)).toBeNull();
  });
});
