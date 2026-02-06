import { estimatePlaybackPositionMs, formatMmSs, shouldRestartFromBeginning } from '../src/screens/PlatformSensorsScreen';

test('formatMmSs formatta mm:ss correttamente', () => {
  expect(formatMmSs(0)).toBe('00:00');
  expect(formatMmSs(999)).toBe('00:00');
  expect(formatMmSs(1000)).toBe('00:01');
  expect(formatMmSs(61_000)).toBe('01:01');
  expect(formatMmSs(3_661_000)).toBe('61:01');
});

test('estimatePlaybackPositionMs avanza e clamp-a sulla durata', () => {
  const next = estimatePlaybackPositionMs({
    lastPositionMs: 2_000,
    lastUpdateWallMs: 1_000,
    nowWallMs: 2_500,
    durationMs: 10_000,
  });
  expect(next).toBe(3_500);

  const clamped = estimatePlaybackPositionMs({
    lastPositionMs: 9_900,
    lastUpdateWallMs: 0,
    nowWallMs: 2_000,
    durationMs: 10_000,
  });
  expect(clamped).toBe(10_000);
});

test('shouldRestartFromBeginning scatta se in pausa a fine audio', () => {
  expect(
    shouldRestartFromBeginning({
      playbackState: 'paused',
      positionMs: 9_900,
      durationMs: 10_000,
    }),
  ).toBe(true);

  expect(
    shouldRestartFromBeginning({
      playbackState: 'paused',
      positionMs: 9_700,
      durationMs: 10_000,
    }),
  ).toBe(false);

  expect(
    shouldRestartFromBeginning({
      playbackState: 'playing',
      positionMs: 9_999,
      durationMs: 10_000,
    }),
  ).toBe(false);
});
