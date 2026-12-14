// Local deadlines bound work that an external provider may not cancel. A
// timed-out provider call has an unknown outcome, so callers must treat the
// sentinel as uncertain rather than as proof of failure.
export const DEADLINE_EXCEEDED = Symbol("deadline-exceeded");

export async function withDeadline<T>(
  work: Promise<T>,
  milliseconds: number,
): Promise<T | typeof DEADLINE_EXCEEDED> {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof DEADLINE_EXCEEDED>((resolve) => {
    handle = setTimeout(() => resolve(DEADLINE_EXCEEDED), milliseconds);
  });
  // The losing branch may reject after the race has settled.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, deadline]);
  } finally {
    if (handle) clearTimeout(handle);
  }
}
