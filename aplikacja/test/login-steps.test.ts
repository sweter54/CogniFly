import { describe, expect, it } from 'vitest';
import { stepsToShow } from '../src/windows/screens/login.js';

describe('login steps', () => {
  it('leaves out the work-folder step when the folder is already set', () => {
    expect(stepsToShow(true)).toEqual(['start', 'email', 'code', 'done']);
  });

  it('shows the work-folder step when no folder is set', () => {
    expect(stepsToShow(false)).toEqual(['start', 'email', 'code', 'folder', 'done']);
  });
});
