"use client";
import { useState } from "react";
import { ArrowRight, Eye, EyeOff, LockKeyhole } from "lucide-react";
import { Mark } from "./dialog";
export default function Login() {
  const [show, setShow] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <main className="access">
      <section className="cover">
        <div className="flex items-center gap-3 text-xl font-semibold">
          <Mark size={32} />
          Forma Studio
        </div>
        <div>
          <small>01 &nbsp; / &nbsp; CINEMATIC SCENE</small>
          <h2>Beyond the horizon</h2>
        </div>
      </section>
      <section className="signin">
        <form
          method="post"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const data = new FormData(e.currentTarget);
            setBusy(true);
            setError("");
            try {
              const res = await fetch("/api/auth/login", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "x-forma": "studio",
                },
                body: JSON.stringify(Object.fromEntries(data)),
              });
              if (res.ok) {
                location.replace("/");
                return;
              }
              setError((await res.json()).message);
            } catch {
              setError("Could not connect. Please try again.");
            }
            setBusy(false);
          }}
        >
          <small>REVIEWER ACCESS</small>
          <h1>Welcome back</h1>
          <p>Sign in to your Forma Studio workspace.</p>
          <label htmlFor="user">Reviewer ID</label>
          <input
            id="user"
            name="user"
            autoComplete="username"
            placeholder="Enter your reviewer ID"
            required
            maxLength={128}
          />
          <label htmlFor="password">Password</label>
          <div className="relative">
            <input
              id="password"
              name="password"
              type={show ? "text" : "password"}
              placeholder="Enter your password"
              autoComplete="current-password"
              required
              maxLength={256}
            />
            <button
              className="absolute inset-y-0 right-4 text-zinc-400 hover:text-white"
              type="button"
              onClick={() => setShow(!show)}
              aria-label={show ? "Hide password" : "Show password"}
            >
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
          {error && (
            <div className="mt-4 text-rose-300" role="alert">
              {error}
            </div>
          )}
          <button className="enter" type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
            <ArrowRight size={17} />
          </button>
          <p className="flex items-center justify-center gap-2 text-xs">
            <LockKeyhole size={13} />
            Private workspace · 4-hour session
          </p>
        </form>
      </section>
    </main>
  );
}
