"use client";
export default function WorkspaceError({ reset }: { reset: () => void }) {
  return <section><h1>Workspace unavailable</h1><p role="alert">We could not load your workspace. Please try again.</p><button onClick={reset}>Try again</button></section>;
}
