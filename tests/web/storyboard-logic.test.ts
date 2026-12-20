// Pure helpers behind Storyboard playback: the slide list, the counter, stepping by key, auto-advance and when it is
// held, the state badge and the gate line.
import { describe, expect, it } from 'vitest';
import type { StoryFrame, Storyboard } from '../../shared/storyboard.ts';
import {
  ADVANCE_MS, advances, autoNext, counterText, dayText, frameBadge, frameNote, keyStep, passedText, routeOf, slidesOf, startIndex, stepTo,
} from '../../web/src/screens/storyboard/storyboard-logic.ts';

const frame = (over: Partial<StoryFrame> = {}): StoryFrame => ({
  stage: 'design', number: 4, title: 'Design', owner: 'Solution Architect', agent: 'Solution designer', purpose: 'Builds the design.', state: 'approved',
  inputs: ['202 approved requirements'], outputs: ['19 capabilities'], examples: [{ id: 'CAP-3', text: 'Receive the file' }], gate: 'The design is approved by the Solution Architect.',
  link: '#/p/VEEF/design', ...over,
});
const sb: Storyboard = { project: { key: 'VEEF', name: 'Feed' }, summary: 's', frames: Array.from({ length: 11 }, (_, i) => frame({ number: i + 1 })) };

describe('slides and counter', () => {
  it('puts the title frame first, then one per stage', () => {
    const s = slidesOf(sb);
    expect(s).toHaveLength(12);
    expect(s[0]).toEqual({ kind: 'title' });
    expect(s[4]).toEqual({ kind: 'frame', frame: sb.frames[3] });
  });
  it('counts from one', () => {
    expect(counterText(3, 12)).toBe('4 of 12');
    expect(counterText(0, 12)).toBe('1 of 12');
    expect(counterText(40, 12)).toBe('12 of 12');
  });
  it('opens on a frame the address names, else the title', () => {
    expect(startIndex('?frame=4', 12)).toBe(4);
    expect(startIndex('', 12)).toBe(0);
    expect(startIndex('?frame=99', 12)).toBe(11);
    expect(startIndex('?frame=x', 12)).toBe(0);
  });
});

describe('stepping', () => {
  it('stays inside the strip', () => {
    expect(stepTo(0, 12, 'prev')).toBe(0);
    expect(stepTo(0, 12, 'next')).toBe(1);
    expect(stepTo(11, 12, 'next')).toBe(11);
    expect(stepTo(5, 12, 'first')).toBe(0);
    expect(stepTo(5, 12, 'last')).toBe(11);
    expect(stepTo(3, 0, 'next')).toBe(0);
  });
  it('maps arrows, Home, End and Space, and leaves modified keys and typing alone', () => {
    expect(keyStep({ key: 'ArrowRight' })).toBe('next');
    expect(keyStep({ key: 'ArrowLeft' })).toBe('prev');
    expect(keyStep({ key: 'Home' })).toBe('first');
    expect(keyStep({ key: 'End' })).toBe('last');
    expect(keyStep({ key: ' ' })).toBe('toggle');
    expect(keyStep({ key: 'ArrowLeft', altKey: true })).toBeNull(); // Alt+Left is "back" in the app
    expect(keyStep({ key: 'ArrowRight', ctrlKey: true })).toBeNull();
    expect(keyStep({ key: 'ArrowRight', typing: true })).toBeNull();
    expect(keyStep({ key: 'k' })).toBeNull(); // k moves in lists elsewhere
  });
});

describe('playing', () => {
  it('advances every six seconds and stops on the last frame', () => {
    expect(ADVANCE_MS).toBe(6000);
    expect(autoNext(3, 12)).toEqual({ index: 4, playing: true });
    expect(autoNext(11, 12)).toEqual({ index: 11, playing: false });
  });
  it('holds while the pointer or focus is on the strip, and never moves when less motion is asked for', () => {
    const base = { playing: true, hovered: false, focused: false, reducedMotion: false };
    expect(advances(base)).toBe(true);
    expect(advances({ ...base, hovered: true })).toBe(false);
    expect(advances({ ...base, focused: true })).toBe(false);
    expect(advances({ ...base, reducedMotion: true })).toBe(false);
    expect(advances({ ...base, playing: false })).toBe(false);
  });
});

describe('frame wording', () => {
  it('names the state', () => {
    expect(frameBadge(frame())).toEqual({ text: 'Approved', tone: 'green' });
    expect(frameBadge(frame({ state: 'awaiting-approval', note: 'Waiting for approval.' }))).toEqual({ text: 'Waiting for approval', tone: 'amber' });
    expect(frameBadge(frame({ state: 'locked', note: 'Not run yet: this is what it will do.' }))).toEqual({ text: 'Not run yet', tone: 'grey' });
    expect(frameBadge(frame({ stage: 'plan', state: 'ready' }))).toEqual({ text: 'Open, no approval needed', tone: 'teal' });
    expect(frameBadge(frame({ state: 'stale' })).tone).toBe('amber');
  });
  it('says who passed the gate and when, and nothing when no one did', () => {
    expect(passedText(frame({ passedBy: 'Pat', passedAt: '2026-11-06T09:00:00Z' }))).toBe('Passed by Pat on 6 Nov 2026');
    expect(passedText(frame())).toBeUndefined();
    expect(dayText('')).toBe('');
  });
  it('does not repeat the badge in the note, and turns a link into a route', () => {
    expect(frameNote({ note: 'Waiting for approval. 3 questions still open.' })).toBe('3 questions still open.');
    expect(frameNote({ note: 'Waiting for approval.' })).toBeUndefined();
    expect(routeOf('#/p/VEEF/design')).toBe('/p/VEEF/design');
  });
});
