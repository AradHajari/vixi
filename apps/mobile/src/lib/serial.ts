// Run an async job one at a time. Calls made while it runs share ONE follow-up run (not one each), so a burst of
// triggers costs at most two runs and two never overlap.
export function coalesce(job: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  return () => {
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do { again = false; await job(); } while (again);
      } finally { running = null; }
    })();
    return running;
  };
}
