"use client";

import { useEffect, useState } from "react";
import { BRAIN_PARTS, type BrainPart, type BrainPartId } from "@/data/brainParts";

// The picture's own pixel size, so the overlay can use real pixel positions.
const W = 1240;
const H = 1061;

// Where each pointer line ends and its label sits, kept in the white space
// around the brain so the words never cover the drawing.
const CALLOUT: Record<
  BrainPartId,
  { end: { x: number; y: number }; text: { x: number; y: number }; anchor: "start" | "middle" | "end" }
> = {
  alarm: { end: { x: 330, y: 870 }, text: { x: 330, y: 935 }, anchor: "middle" },
  clerk: { end: { x: 1120, y: 870 }, text: { x: 1225, y: 935 }, anchor: "end" },
  supervisor: { end: { x: 130, y: 160 }, text: { x: 30, y: 70 }, anchor: "start" },
  line: { end: { x: 560, y: 140 }, text: { x: 560, y: 58 }, anchor: "middle" },
};

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

// Spotlight + bold ring + pointer line with the part's name. Drawn in the
// picture's own pixels so it lines up at any size. No motion when the reader
// has asked their device for reduced motion.
function Highlight({ part }: { part: BrainPart }) {
  const reduced = useReducedMotion();
  const cx = (part.pos.x / 100) * W;
  const cy = (part.pos.y / 100) * H;
  const c = CALLOUT[part.id];

  return (
    <svg
      key={part.id}
      viewBox={`0 0 ${W} ${H}`}
      className="absolute inset-0 w-full h-full pointer-events-none"
      aria-hidden="true"
    >
      <defs>
        {/* Soft-edged hole in the dimming, centred on the part. */}
        <radialGradient id="brain-hole" cx={cx} cy={cy} r={150} gradientUnits="userSpaceOnUse">
          <stop offset="0.55" stopColor="black" />
          <stop offset="1" stopColor="white" />
        </radialGradient>
        <mask id="brain-dim">
          <rect width={W} height={H} fill="url(#brain-hole)" />
        </mask>
      </defs>

      <rect width={W} height={H} fill="#0F172A" opacity={0.6} mask="url(#brain-dim)">
        {!reduced && <animate attributeName="opacity" from="0" to="0.6" dur="0.3s" />}
      </rect>

      {/* Pointer line, with a white underlay so it shows on the brain and the white space. */}
      <line x1={cx} y1={cy} x2={c.end.x} y2={c.end.y} stroke="white" strokeWidth={14} strokeLinecap="round" />
      <line x1={cx} y1={cy} x2={c.end.x} y2={c.end.y} stroke={part.color} strokeWidth={7} strokeLinecap="round">
        {!reduced && <animate attributeName="stroke-dasharray" from="0 2000" to="2000 0" dur="0.5s" />}
      </line>
      <circle cx={c.end.x} cy={c.end.y} r={11} fill={part.color} stroke="white" strokeWidth={5} />
      <text
        x={c.text.x}
        y={c.text.y}
        textAnchor={c.anchor}
        fontSize={46}
        fontWeight={700}
        fill="#1E293B"
        stroke="white"
        strokeWidth={12}
        paintOrder="stroke"
        strokeLinejoin="round"
      >
        {part.nickname}
      </text>
      <text
        x={c.text.x}
        y={c.text.y + 44}
        textAnchor={c.anchor}
        fontSize={34}
        fill="#475569"
        stroke="white"
        strokeWidth={10}
        paintOrder="stroke"
        strokeLinejoin="round"
      >
        {part.realName}
      </text>

      {/* The ring on the part itself. */}
      <circle cx={cx} cy={cy} r={58} fill={part.color} opacity={0.35} />
      <circle cx={cx} cy={cy} r={44} fill="none" stroke="white" strokeWidth={16} />
      <circle cx={cx} cy={cy} r={44} fill="none" stroke={part.color} strokeWidth={9} />
      {!reduced && (
        <circle cx={cx} cy={cy} r={44} fill="none" stroke={part.color} strokeWidth={6}>
          <animate attributeName="r" from="44" to="120" dur="1.2s" repeatCount="2" />
          <animate attributeName="opacity" from="0.9" to="0" dur="1.2s" repeatCount="2" fill="freeze" />
        </circle>
      )}
    </svg>
  );
}

// A real medical illustration (Blausen 0614, CC BY) with four parts marked.
export default function BrainMap() {
  const [active, setActive] = useState<BrainPartId | null>(null);
  const activePart = BRAIN_PARTS.find((p) => p.id === active);

  return (
    <div className="my-6">
      <div className="relative w-full max-w-[400px] mx-auto overflow-hidden">
        <img
          src="/Images/limbic-system.png"
          alt="A side view of the brain showing the limbic system, with the smoke alarm, filing clerk, calm supervisor and phone line marked"
          width={1240}
          height={1061}
          loading="lazy"
          decoding="async"
          className="w-full h-auto block"
        />

        {/* When a part is tapped: the rest of the picture dims, a bold ring
            pulses on the part, and a pointer line runs out to its name. */}
        {activePart && <Highlight part={activePart} />}
      </div>

      <p className="text-center text-[13px] text-[var(--text-secondary)] mt-2 mb-1">
        Tap a part below — it’ll light up on the picture too
      </p>
      <p className="text-center text-[12px] text-[var(--text-secondary)] mb-4">
        Illustration: “Blausen 0614 - Limbic system” by Blausen.com staff (2014), CC BY, via Medical gallery of Blausen Medical 2014
      </p>

      {/* Legend — the tap targets. One column on a phone. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {BRAIN_PARTS.map((part) => {
          const isActive = active === part.id;
          return (
            <button
              key={part.id}
              onClick={() => setActive(isActive ? null : part.id)}
              aria-pressed={isActive}
              className={`card flex items-center gap-3 px-4 py-3 text-left transition-all cursor-pointer ${
                isActive
                  ? "bg-[color-mix(in_srgb,var(--primary)_12%,transparent)]"
                  : "border-[var(--border-color)] bg-[var(--background-light)] hover:border-[var(--primary-light)]"
              }`}
              style={isActive ? { borderColor: part.color } : undefined}
            >
              <span
                className="w-4 h-4 rounded-full shrink-0"
                style={{ background: part.color }}
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="block text-[15px] font-semibold leading-snug text-[var(--text-primary)]">
                  {part.nickname}
                </span>
                <span className="block text-[12px] leading-snug text-[var(--text-secondary)]">
                  {part.realName}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {/* Detail card — what it does, and where it is on your own head */}
      {activePart && (
        <div
          className="card mt-4 px-6 py-5"
          style={{ borderColor: activePart.color }}
        >
          <div className="flex items-baseline justify-between gap-4 mb-3">
            <div className="text-[17px] font-semibold tracking-tight text-[var(--text-primary)]">
              {activePart.nickname}
            </div>
            <button
              onClick={() => setActive(null)}
              className="btn-ghost shrink-0"
              aria-label="Close"
            >
              Close
            </button>
          </div>

          <p className="text-[15px] leading-relaxed text-[var(--text-primary)] mb-4">
            {activePart.job}
          </p>

          <div className="pt-3 border-t border-[var(--border-color)]">
            <div className="text-[12px] font-semibold uppercase tracking-[0.18em] text-[var(--text-secondary)] mb-1.5">
              Where it is on you
            </div>
            <p className="text-[15px] leading-relaxed text-[var(--text-primary)]">
              {activePart.where}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}