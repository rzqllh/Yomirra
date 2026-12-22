"use client";

import { useEffect, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import styles from "./boot-splash.module.css";

const DATA_LIMIT_MS = 10_000;
const EXIT_FALLBACK_MS = 600;

interface BootSplashProps {
  appHydrated: boolean;
  dataReady: boolean;
  onGone: () => void;
}

export function BootSplash({ appHydrated, dataReady, onGone }: BootSplashProps) {
  const [phase, setPhase] = useState<"loading" | "leaving" | "gone">("loading");
  const [dataExpired, setDataExpired] = useState(false);
  const page = useRef<SVGSVGElement>(null);
  const leaving = appHydrated && phase === "leaving";

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Reserve the exit fallback within the data deadline. Auth and ownership never time out.
    const timer = window.setTimeout(() => setDataExpired(true), DATA_LIMIT_MS - EXIT_FALLBACK_MS);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    if (phase !== "loading" || !appHydrated || (!dataReady && !dataExpired)) return;
    if (dataExpired) {
      // A paused tab may never settle an entrance promise.
      setPhase("leaving");
      return;
    }
    let current = true;
    const panels = Array.from(page.current?.querySelectorAll(":scope > g") ?? []);
    // Only the three finite entrances matter. Descendants have looping animations.
    const entrances = panels.flatMap(panel => (panel.getAnimations?.() ?? []).map(a => a.finished));
    Promise.allSettled(entrances).then(() => {
      if (current) setPhase("leaving");
    });
    return () => { current = false; };
  }, [appHydrated, dataReady, dataExpired, phase]);

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setPhase("gone"), EXIT_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  useEffect(() => {
    if (phase === "gone" && appHydrated) onGone();
  }, [phase, appHydrated, onGone]);

  if (phase === "gone") return null;

  return (
    <div
      className={styles.splash}
      data-testid="splash-screen"
      data-phase={leaving ? "leaving" : "loading"}
      onAnimationEnd={event => {
        if (leaving && event.target === event.currentTarget) setPhase("gone");
      }}
    >
      <svg ref={page} className={styles.page} viewBox="0 0 196 230" aria-hidden="true">
        <defs>
          <path id="yr-splash-p1" d="M4 4H188V74L4 96Z" />
          <path id="yr-splash-p2" d="M4 108L112 95L92 222H4Z" />
          <path id="yr-splash-p3" d="M124 94L188 86V222H104Z" />
          <clipPath id="yr-splash-c1"><use href="#yr-splash-p1" /></clipPath>
          <clipPath id="yr-splash-c2"><use href="#yr-splash-p2" /></clipPath>
          <clipPath id="yr-splash-c3"><use href="#yr-splash-p3" /></clipPath>
          <pattern id="yr-splash-dot" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <circle cx="2" cy="2" r="1.5" fill="var(--text-muted)" />
          </pattern>
          <linearGradient id="yr-splash-fade" x1="0" x2=".8" y1="1" y2="0">
            <stop stopColor="currentColor" />
            <stop offset=".75" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
          <mask id="yr-splash-tone"><rect width="196" height="100" fill="url(#yr-splash-fade)" /></mask>
        </defs>
        <g className={styles.panel}>
          <use href="#yr-splash-p1" className={styles.shadow} x="4" y="5" />
          <use href="#yr-splash-p1" className={styles.paper} />
          <g clipPath="url(#yr-splash-c1)">
            <rect width="196" height="100" fill="url(#yr-splash-dot)" mask="url(#yr-splash-tone)" />
          </g>
          <path className={styles.ink} d="M122 16c23 0 42 10 42 22s-19 22-42 22q-9 0-17-2L82 73l9-21c-7-4-11-9-11-14 0-12 19-22 42-22Z" />
          <circle cx="107" cy="38" r="4.5" />
          <circle cx="122" cy="38" r="4.5" />
          <circle cx="137" cy="38" r="4.5" />
          <use href="#yr-splash-p1" className={styles.edge} />
        </g>
        <g className={styles.panel}>
          <use href="#yr-splash-p2" className={styles.shadow} x="4" y="5" />
          <use href="#yr-splash-p2" fill="var(--accent-fill)" />
          <g clipPath="url(#yr-splash-c2)">
            <path className={styles.boil} fill="var(--paper-washi)" d="M89 165L172 161L172 167ZM97 169L172 172L171 177ZM95 173L170 185L170 188ZM86 176L167 200L166 203ZM98 185L163 212L161 215ZM93 188L159 220L155 226ZM86 190L151 233L146 239ZM91 198L145 241L142 244ZM77 191L136 251L133 254ZM74 196L123 262L118 265ZM72 201L114 268L109 271ZM67 197L105 272L102 274ZM65 206L90 279L86 280ZM61 207L78 282L74 283ZM56 213L64 284L60 285ZM52 210L55 285L48 285ZM47 204L42 285L34 284ZM44 207L33 283L27 282ZM39 207L19 280L16 279ZM31 210L5 275L-0 273ZM31 199L-8 269L-13 266ZM25 202L-17 263L-21 260ZM16 204L-28 254L-32 251ZM26 188L-36 247L-40 242ZM8 196L-44 237L-48 232ZM16 186L-50 229L-53 224ZM13 184L-55 219L-57 215ZM19 177L-60 208L-62 202ZM14 174L-64 195L-65 190ZM17 168L-67 177L-68 172ZM0 165L-68 168L-68 161ZM13 160L-67 152L-67 147ZM1 155L-66 145L-65 137ZM16 154L-63 132L-62 128ZM12 148L-59 121L-57 115ZM22 148L-54 109L-52 104ZM15 139L-48 98L-43 92ZM19 135L-38 86L-34 82ZM29 139L-30 77L-25 73ZM22 123L-20 69L-14 65ZM31 129L-10 62L-7 61ZM38 133L3 56L6 54ZM40 130L11 52L15 51ZM44 132L22 49L26 48ZM47 124L35 46L38 46ZM53 119L53 45L56 45ZM56 124L60 45L65 46ZM61 115L71 46L78 48ZM65 123L87 50L90 51ZM68 127L96 53L100 55ZM71 133L113 62L115 63ZM79 130L124 69L127 71ZM75 139L130 74L135 78ZM91 132L141 85L145 90ZM85 140L147 92L149 95ZM91 143L155 104L158 110ZM87 149L160 112L162 118ZM101 151L166 128L168 135ZM100 156L169 140L170 144ZM93 161L171 151L172 154Z" />
          </g>
          <path className={styles.letter} d="M26 138H43L52 157L61 138H78L60 171V192H44V171Z" />
          <use href="#yr-splash-p2" className={styles.edge} />
        </g>
        <g className={styles.panel}>
          <use href="#yr-splash-p3" className={styles.shadow} x="4" y="5" />
          <use href="#yr-splash-p3" className={styles.paper} />
          <g clipPath="url(#yr-splash-c3)" className={styles.speed}>
            <path strokeWidth="3" d="M104 122l62-42M118 210l64-43M150 214l46-31" />
            <path strokeWidth="1.5" d="M112 138l40-27M108 228l38-26M164 132l34-23M170 196l26-18" />
          </g>
          <g className={styles.burst}>
            <path className={styles.ink} d="M150 120l8 18 20-10-8 21 16 9-19 7 6 22-18-12-12 20-3-23-22 3 15-17-14-14 21-1-2-21Z" />
            <path fill="var(--accent-fill)" d="M145 142H153L152 161H146ZM149 164a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" />
          </g>
          <use href="#yr-splash-p3" className={styles.edge} />
        </g>
      </svg>
      <h1 className={styles.title}>Yomirra</h1>
      <div className={styles.bar} aria-hidden="true"><i /></div>
      <p className={styles.status} role="status">Menyiapkan bacaan</p>
      <div className={styles.slow}>
        <p>Pemuatan lebih lama dari biasanya.</p>
        <a href="" className={buttonVariants({ variant: "secondary" })}>Muat ulang</a>
      </div>
    </div>
  );
}
