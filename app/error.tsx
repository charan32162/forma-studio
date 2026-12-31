"use client";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="grid h-dvh place-content-center gap-4 p-6 text-center">
      <h1>Studio couldn’t load this view.</h1>
      <p>Reopen it to check your saved work. No new task will start.</p>
      <button className="primary" onClick={reset}>
        Reopen studio
      </button>
    </main>
  );
}
