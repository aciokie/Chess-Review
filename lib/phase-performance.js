// Presentation bands for an aggregate phase accuracy, not move annotations.
// Keep contextual labels (Brilliant, Great, Miss, Book) exclusive to moves.
// Ported verbatim from upstream (tip 6f52778a): the fork's scorecards, dials and phase rows
// share this one threshold table — and its out-of-range guard, so a corrupt value can never
// masquerade as a band (the fork's old inline bander read -5 as "Blunder").
export const PHASE_PERFORMANCE_BANDS = Object.freeze([
  {minimum: 90, category: 'excellent'},
  {minimum: 80, category: 'good'},
  {minimum: 65, category: 'inacc'},
  {minimum: 50, category: 'mistake'},
  {minimum: 0, category: 'blunder'},
]);

export function phasePerformance(accuracy) {
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) return null;
  return PHASE_PERFORMANCE_BANDS.find(band => accuracy >= band.minimum);
}