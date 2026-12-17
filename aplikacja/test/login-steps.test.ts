import { describe, expect, it } from 'vitest';
import { leavesLogin, stepsToShow } from '../src/windows/screens/login.js';

describe('login steps', () => {
  it('leaves out the work-folder step when the folder is already set', () => {
    expect(stepsToShow(true)).toEqual(['start', 'email', 'code', 'done']);
  });

  it('shows the work-folder step when no folder is set', () => {
    expect(stepsToShow(false)).toEqual(['start', 'email', 'code', 'folder', 'done']);
  });
});

describe('leavesLogin', () => {
  it('leaves the idle start screen when a session is restored', () => {
    expect(leavesLogin(false, true, true, 'start')).toBe(true);
  });

  it('never moves a person who is in the middle of the flow', () => {
    for (const step of ['email', 'code', 'folder', 'done'] as const) expect(leavesLogin(false, true, true, step)).toBe(false);
  });

  it('stays when there is no folder yet or nothing changed', () => {
    expect(leavesLogin(false, true, false, 'start')).toBe(false);
    expect(leavesLogin(true, true, true, 'start')).toBe(false);
    expect(leavesLogin(false, false, true, 'start')).toBe(false);
  });
});
