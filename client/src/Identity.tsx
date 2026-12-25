export function Brand() {
  return <a className="wordmark" href="#match" aria-label="Krikbuzz Live match centre">
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="18" fill="none" stroke="currentColor" strokeWidth="2"/>
      <path d="M12 28 24 10l6 4-12 18z" fill="currentColor"/>
      <path d="m24 10 4-6M8 14l6 4m-8 3 5 3" stroke="currentColor" strokeWidth="2"/>
    </svg>
    <span className="brand-type">Krikbuzz <strong>LIVE</strong><span>The Intelligent Cricket Arena</span></span>
  </a>;
}

export function Crest({ team }: { team: string }) {
  const bengaluru = team.toLowerCase().includes("bengaluru");
  return <svg className="crest" viewBox="0 0 72 72" aria-hidden="true">
    {bengaluru ? <>
      <path d="M36 4 63 15v24c0 13-13 23-27 29C22 62 9 52 9 39V15Z" fill="#41251d" stroke="#ffab76" strokeWidth="2"/>
      <path d="M40 12c4 15 15 20 15 32a19 19 0 0 1-38 0c0-8 5-14 10-18-1 8 2 10 4 10 6-6 9-13 9-24Z" fill="#ffab76"/>
      <path d="m41 35-12 12h7l-4 11 14-16h-8Z" fill="#41251d"/>
    </> : <>
      <path d="M36 4 64 20v32L36 68 8 52V20Z" fill="#18293f" stroke="#9fc8ff" strokeWidth="2"/>
      <path d="m16 46 10-23 10 13 10-13 10 23h-7l-5-11-8 10-8-10-5 11Z" fill="#9fc8ff"/>
      <path d="m22 52 14 7 14-7" fill="none" stroke="#9fc8ff" strokeWidth="2"/>
    </>}
  </svg>;
}
