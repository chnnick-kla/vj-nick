/** Full-screen toggle for the output (projector/TV). Pop-out window comes in Phase 4. */
export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen();
}

/** In full-screen, hide the cursor and UI after a few idle seconds; show them again on mouse move. */
export function autoHideUi(idleMs = 2500) {
  let timer = 0;
  const show = () => {
    document.body.classList.remove('idle');
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (document.fullscreenElement) document.body.classList.add('idle');
    }, idleMs);
  };
  window.addEventListener('mousemove', show);
  document.addEventListener('fullscreenchange', show);
}
