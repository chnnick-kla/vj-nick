import { lockEscape } from './popout.ts';

/** Full-screen toggle for the output (projector/TV). Pop-out window comes in Phase 4. */
export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen().then(() => lockEscape(document), () => {});
}

/**
 * Show/hide the controls, debug overlay and cursor (H). Toggle only: nothing pops back on mouse move,
 * so the output stays clean on a projector. Shows a short hint when hiding.
 */
export function toggleUi(hidden = !document.body.classList.contains('ui-hidden')) {
  document.body.classList.toggle('ui-hidden', hidden);
  const hint = document.getElementById('hint');
  if (!hint) return;
  hint.hidden = !hidden;
  hint.classList.remove('fade');
  if (hidden) requestAnimationFrame(() => requestAnimationFrame(() => hint.classList.add('fade')));
}
