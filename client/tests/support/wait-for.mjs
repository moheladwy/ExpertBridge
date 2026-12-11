// Poll a DOM or store condition inside act() until it holds. RTK's autoBatchEnhancer delays subscriber
// notifications on a timer, so a fixed sleep before a DOM assertion is flaky on slower runners (CI uses Node 22).
// On timeout it returns quietly, so the caller's assertion reports the real state.
export async function waitFor(act, condition, { timeout = 3000, interval = 10 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let met = false;
    await act(async () => {
      met = Boolean(condition());
      if (!met) await new Promise((resolve) => { setTimeout(resolve, interval); });
    });
    if (met || Date.now() > deadline) return;
  }
}
