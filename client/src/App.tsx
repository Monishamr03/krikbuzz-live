import { useEffect, useState, type FormEvent } from "react";
import { authenticate, expiresAt, storageKey, validate, type Session } from "./auth";

import { Brand } from "./Identity";
import InstallApp from "./InstallApp";
import type { Status } from "./stream";
import MatchCentre, { matchViews } from "./MatchCentre";

function readToken() {
  try { return sessionStorage.getItem(storageKey); } catch { return null; }
}

function message(error: unknown) {
  return error instanceof Error && error.name === "Error"
    ? error.message : "Couldn’t reach Krikbuzz. Check your connection and try again.";
}

export default function App() {
  const [connection, setConnection] = useState<Status>("Connecting");
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [page, setPage] = useState(location.hash);
  const signup = page === "#signup";
  const viewing = !["#login", "#signup", "#account"].includes(page);
  const matchView = matchViews.find(({ hash }) => hash === page)?.id
    ?? (page === "#scorecard" ? "analytics" : page === "#command-centre" ? "ask" : "match");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function logout(reason = "") {
    try { sessionStorage.removeItem(storageKey); } catch { /* Memory-only session */ }
    setSession(null);
    setVisible(false);
    setError(reason);
    location.hash = "login";
  }

  useEffect(() => {
    function navigate() {
      setPage(location.hash);
      setVisible(false);
      if (location.hash === "#signup") setError("");
    }
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);

  useEffect(() => {
    let active = true;
    const token = readToken();
    if (!token) setChecking(false);
    else authenticate("me", token)
      .then(value => { if (active) setSession(value); })
      .catch(err => { if (active) setError(message(err)); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (checking) return;
    if (!session) {
      if (location.hash === "#account") location.replace("#login");
      return;
    }
    if (!viewing) location.replace("#account");
    const expiry = expiresAt(session.token);
    let timer: number;
    function check() {
      const remaining = expiry - Date.now();
      if (remaining <= 0) logout("Your session ended. Please log in again.");
      else timer = window.setTimeout(check, Math.min(remaining, 2_000_000_000));
    }
    check();
    return () => clearTimeout(timer);
  }, [session, checking, page, viewing]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get("email")).trim();
    const password = String(fields.get("password"));
    const name = signup ? String(fields.get("name")).trim() : undefined;
    const problem = validate(email, password, name);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      const value = await authenticate(signup ? "signup" : "login", { email, password, name });
      try { sessionStorage.setItem(storageKey, value.token); }
      catch { setError("Browser storage is off. Refreshing will sign you out."); }
      location.hash = "match";
      setSession(value);
    } catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  }

  return <div className="app-shell">
    <a className="skip-link" href="#main-content">Skip to main content</a>
    <header className="site-header"><Brand/>
      {viewing && <nav className="section-nav" aria-label="Match sections">
        {matchViews.map(({ id, hash, label }) =>
          <a key={id} href={hash} aria-current={id === matchView ? "page" : undefined}>{label}</a>)}
      </nav>}
      {viewing && <span className="connection" role="status" data-status={connection}>{connection === "Live" ? "Connected" : connection}</span>}
      <InstallApp />
      <nav className="account-nav" aria-label="Account">
        {!viewing && <a href="#match">Match centre</a>}
        {viewing && (session ? <><a href="#account">Account</a><button onClick={() => logout()}>Log out</button></>
          : !checking && <a href="#login">Log in</a>)}
      </nav>
    </header>
    <main id="main-content" tabIndex={-1}>
    {viewing ? <MatchCentre view={matchView} session={session} onStatus={setConnection} /> : <>
    <div className="layout">
      <aside aria-hidden="true">
        <div className="ball"><div /></div>
        <p>Every ball.<br/><em>Every beat.</em></p>
      </aside>
      <section aria-label="Account">
        {checking ? <p role="status">Checking your session…</p> : session ?
          <div className="break-words">
            <small>{session.user.role} ACCOUNT</small>
            <h1>Hi, {session.user.name}.</h1>
            <p>{session.user.email}</p>
            <a href="#match">Open match centre →</a>
            <button className="action" onClick={() => logout()}>Log out</button>
          </div> :
          <form onSubmit={submit} key={String(signup)} noValidate>
            <small>Match centre</small>
            <h1>{signup ? "Create account" : "Welcome back"}</h1>
            <p>{signup ? "Join Krikbuzz Live as a fan." : "Log in to your Krikbuzz Live account."}</p>
            <fieldset disabled={busy}>
              {signup && <label>Display name<input name="name" autoComplete="nickname" placeholder="Your name" required maxLength={60}/></label>}
              <label>Email address<input name="email" type="email" autoComplete="email" placeholder="you@example.com" required maxLength={254}/></label>
              <label htmlFor="password">Password</label>
              <div className="relative">
                <input id="password" name="password" type={visible ? "text" : "password"}
                  autoComplete={signup ? "new-password" : "current-password"} required maxLength={128}
                  placeholder={signup ? "8–128 characters" : "Enter your password"}/>
                <button type="button" className="toggle" aria-label={visible ? "Hide password" : "Show password"}
                  onClick={() => setVisible(!visible)}>{visible ? "Hide" : "Show"}</button>
              </div>
              <button className="action" aria-busy={busy}>
                {busy ? "Please wait…" : signup ? "Create account" : "Log in"} <span aria-hidden="true">→</span>
              </button>
            </fieldset>
            <p className="switch">{signup ? "Already a member?" : "New to Krikbuzz?"}{" "}
              <a href={signup ? "#login" : "#signup"} onClick={e => busy ? e.preventDefault() : setError("")}>
                {signup ? "Log in" : "Sign up"}
              </a>
            </p>
          </form>}
        <p role="alert">{error}</p>
      </section>
    </div>
    </>}
    </main>
  </div>;
}
