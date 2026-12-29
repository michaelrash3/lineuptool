import React, { useState } from "react";
import { signOut } from "firebase/auth";
import { Icons } from "../icons";
import { auth } from "../firebase";
import { useConfirm } from "../contexts";
import { TEAM_AGE_OPTIONS, allowedPitchingFormats } from "../constants/ui";
import {
  Button,
  Eyebrow,
  FORM_INPUT_CLASS,
  FORM_INPUT_RING_STYLE,
} from "../components/shared";

// /welcome — first-run page shown when a signed-in user has no teams yet
// (a routed page per the app-wide modals→pages rule). The coach names the
// team and picks its type, age group and pitching format before anything is
// created. The page is intentionally inescapable: MainShell redirects every
// path here while the user has zero teams (nothing else to fall back to), and
// redirects away once a team exists.
interface WelcomePageProps {
  onCreate?: (
    name: string,
    leagueRuleSet?: "NKB" | "USSSA",
    setup?: { teamAge?: string; pitchingFormat?: string },
  ) => Promise<any> | any;
}

export const WelcomePage = ({ onCreate }: WelcomePageProps) => {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [teamType, setTeamType] = useState<"NKB" | "USSSA" | null>(null);
  const [teamAge, setTeamAge] = useState("");
  const [pickedFormat, setPickedFormat] = useState("");
  // Only the formats this league + age can actually play (9U+ is always Kid
  // Pitch, Rec 6-8U is Machine Pitch, …) — the same rule Settings enforces.
  const formats =
    teamType && teamAge ? allowedPitchingFormats(teamType, teamAge) : [];
  const pitchingFormat =
    formats.length === 1
      ? formats[0]
      : formats.includes(pickedFormat)
        ? pickedFormat
        : "";
  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  // Sign-out runs through the app-wide confirm dialog (useConfirm) — the one
  // overlay system destructive confirms are consolidated on.
  const { confirm } = useConfirm();

  const requestSignOut = async () => {
    if (signingOut) return;
    const ok = await confirm({
      title: "Sign out?",
      message:
        "You'll need to sign in again to access your team. Any in-progress data is already saved.",
      confirmLabel: "Sign Out",
    });
    if (!ok) return;
    setSigningOut(true);
    try {
      if (typeof window !== "undefined") {
        try {
          window.sessionStorage.clear();
        } catch {}
      }
      await signOut(auth);
      if (typeof window !== "undefined") {
        window.location.reload();
      }
    } catch {
      // best-effort: if signOut fails we just let the user re-try.
      setSigningOut(false);
    }
  };

  const trimmedName = name.trim();

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    if (!teamType) {
      setError("Pick a team type — Rec or Tournament.");
      return;
    }
    if (!teamAge) {
      setError("Pick your age group.");
      return;
    }
    if (!pitchingFormat) {
      setError("Pick who pitches — kids, coaches or a machine.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      // Empty name falls back to "My Team" — matches the prior bootstrap default.
      const finalName = trimmedName || "My Team";
      const result = await onCreate?.(finalName, teamType, {
        teamAge,
        pitchingFormat,
      });
      if (result === false) {
        setError("We couldn't create your team. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <main
      aria-label="Welcome — create your team"
      className="min-h-screen w-full flex items-center justify-center p-4"
    >
      <div className="bg-surface max-w-lg w-full rounded-2xl shadow-2xl border border-line overflow-hidden">
        <div
          className="h-1.5 w-full"
          style={{ backgroundColor: "var(--team-primary)" }}
        />
        <div className="p-7">
          <div className="flex items-start gap-4 mb-6">
            <div
              className="shrink-0 w-14 h-14 rounded-2xl flex items-center justify-center"
              style={{ backgroundColor: "var(--team-primary-15)" }}
            >
              <Icons.Clipboard
                className="w-7 h-7"
                style={{ color: "var(--team-ink)" }}
              />
            </div>
            <div className="min-w-0 flex-1">
              <Eyebrow>Welcome</Eyebrow>
              <h2 className="t-card-title mt-1.5">Set up your team</h2>
              <p className="t-body mt-2 leading-relaxed">
                Name your team, pick its type, age group and who pitches — all
                changeable later in Settings.
              </p>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 px-3 py-2 rounded-lg bg-loss-bg border border-line text-loss text-xs font-bold"
            >
              {error}
            </div>
          )}

          <form
            onSubmit={handleCreate}
            className="rounded-xl border border-line bg-surface p-5"
          >
            <div className="grid grid-cols-2 gap-2 mb-3">
              {[
                {
                  v: "NKB" as const,
                  label: "Rec",
                  desc: "Everybody plays — fairness across the season.",
                },
                {
                  v: "USSSA" as const,
                  label: "Tournament",
                  desc: "Competitive — best lineup, minimum-play floor.",
                },
              ].map((opt) => (
                <button
                  key={opt.v}
                  type="button"
                  onClick={() => {
                    setError("");
                    setTeamType(opt.v);
                  }}
                  className={`tap-h text-left p-3 rounded-xl border transition-all ${
                    teamType === opt.v
                      ? "border-[var(--team-primary)] bg-surface-2 ring-2 ring-[var(--team-primary)]"
                      : "border-line bg-surface hover:bg-surface-2"
                  }`}
                >
                  <div className="t-h3 text-[13px] tracking-widest text-ink">
                    {opt.label}
                  </div>
                  <div className="t-body text-[11px] text-ink-3 mt-1 leading-tight">
                    {opt.desc}
                  </div>
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
              <label className="block">
                <span className="block text-[10px] font-black uppercase tracking-widest text-ink-3 mb-1">
                  Age group
                </span>
                <select
                  value={teamAge}
                  onChange={(e) => {
                    setError("");
                    setTeamAge(e.target.value);
                  }}
                  className={`${FORM_INPUT_CLASS} w-full font-bold`}
                  style={FORM_INPUT_RING_STYLE}
                >
                  <option value="">Pick one</option>
                  {TEAM_AGE_OPTIONS.map((age) => (
                    <option key={age} value={age}>
                      {age}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <span className="block text-[10px] font-black uppercase tracking-widest text-ink-3 mb-1">
                  Who pitches
                </span>
                {formats.length === 0 ? (
                  <p className="t-body text-xs text-ink-3 py-2">
                    Pick a team type and age group first.
                  </p>
                ) : formats.length === 1 ? (
                  <p className="t-body text-xs font-bold text-ink py-2">
                    {formats[0]} — the only option at this age and level.
                  </p>
                ) : (
                  <div
                    className="flex flex-wrap gap-1.5"
                    role="radiogroup"
                    aria-label="Who pitches"
                  >
                    {formats.map((f) => (
                      <button
                        key={f}
                        type="button"
                        role="radio"
                        aria-checked={pitchingFormat === f}
                        onClick={() => {
                          setError("");
                          setPickedFormat(f);
                        }}
                        className={`min-h-[44px] px-3 rounded-lg border text-xs font-bold ${
                          pitchingFormat === f
                            ? "border-[var(--team-primary)] ring-2 ring-[var(--team-primary)] bg-surface-2"
                            : "border-line bg-surface"
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-col sm:flex-row items-stretch gap-2">
              <input
                type="text"
                autoComplete="off"
                value={name}
                onChange={(e) => {
                  setError("");
                  setName(e.target.value);
                }}
                placeholder="My Team"
                maxLength={60}
                aria-label="Team name"
                className={`${FORM_INPUT_CLASS} flex-1 font-bold`}
                style={FORM_INPUT_RING_STYLE}
              />
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={busy}
                style={
                  busy ? { opacity: 0.6, cursor: "not-allowed" } : undefined
                }
              >
                {busy ? (
                  <>
                    <Icons.Refresh className="w-4 h-4 animate-spin" /> Creating…
                  </>
                ) : (
                  <>
                    <Icons.Plus className="w-4 h-4" /> Create Team
                  </>
                )}
              </Button>
            </div>
          </form>

          <p className="t-meta text-center mt-6 text-ink-3">
            Signed in. Create your team to continue, or{" "}
            <button
              type="button"
              disabled={signingOut}
              onClick={requestSignOut}
              className="underline hover:text-ink-2 disabled:opacity-60"
            >
              {signingOut ? "signing out…" : "sign out"}
            </button>
            .
          </p>
        </div>
      </div>
    </main>
  );
};
