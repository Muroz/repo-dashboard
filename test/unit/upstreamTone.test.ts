import { describe, expect, it } from 'vitest';
import { UPSTREAM_TONE } from '../../src/renderer/styles/upstreamTone';

describe('UPSTREAM_TONE', () => {
  it('maps up to date to success', () => {
    expect(UPSTREAM_TONE.upToDate).toBe('success');
  });

  it('maps ahead only to the accent', () => {
    expect(UPSTREAM_TONE.ahead).toBe('accent');
  });

  it('maps behind only to warning', () => {
    expect(UPSTREAM_TONE.behind).toBe('warning');
  });

  it('maps ahead and behind to error', () => {
    expect(UPSTREAM_TONE.diverged).toBe('error');
  });

  it('maps no upstream to neutral', () => {
    expect(UPSTREAM_TONE.none).toBe('neutral');
  });

  it('maps no remote to neutral', () => {
    expect(UPSTREAM_TONE.noRemote).toBe('neutral');
  });
});
