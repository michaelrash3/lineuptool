// Team finances (money math) — pure helpers behind the Finances tab. Extracted
// from utils/helpers.ts to shrink that module; re-exported from there so
// existing `import { ... } from "../utils/helpers"` call sites keep working.
// All amounts are dollars; display formatting handles cents. Malformed/missing
// values read as 0 so a partial doc never crashes the tab.

import { csvCell } from "./csv";
import type {
  BudgetItem,
  ExternalOrgFee,
  FinanceAttribution,
  FinancePastSeason,
  Player,
  Team,
  TeamFinances,
} from "../types";
import { genId } from "./id";
import { isValidIsoDate } from "./dates";
import {
  inferCategory,
  FINANCE_CATEGORIES,
  inferRevenueCategory,
  REVENUE_CATEGORIES,
  type FinanceCategoryId,
  type RevenueCategoryId,
} from "../constants/financeCategories";

// ---------- Team finances (money math) ----------
// Pure helpers behind the Finances tab. All amounts are dollars; display
// formatting handles cents. Malformed/missing values read as 0 so a partial
// doc never crashes the tab.

const money = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// Round to whole cents. Aggregations and comparisons must go through this at
// their boundaries (audit finding 3.3): float sums drift by sub-cent amounts
// (0.1 + 0.2 class errors), and an unrounded `eff - paid > 0` can call a
// settled family unpaid by a fraction of a cent. On clean 2-decimal inputs
// every call is an identity.
export const round2 = (n: number): number => Math.round(n * 100) / 100;

// A money record is "voided" (soft-deleted) once it carries a voidedAt stamp.
// Voided rows stay VISIBLE in the ledger as an audit trail but count for $0 in
// every aggregation — so this single predicate gates the skip at each reader
// and the exclusion can never drift between the P&L, the cash-flow chart, and
// the CSV export. Legacy rows (no voidedAt) are never voided.
export const isVoided = (
  e: { voidedAt?: string; voidedBy?: string } | null | undefined,
): boolean => !!e?.voidedAt;

// Resolve a per-player fee adjustment (scholarship / sibling discount /
// override) to a dollar amount OFF the base fee. A `pct` is a percentage of the
// base (sticker) fee, clamped to 0–100; an `amount` is a flat dollar reduction.
// Floored at 0 so an adjustment never adds to the fee.
export const feeAdjustmentAmount = (
  adj: { amount?: number; pct?: number } | null | undefined,
  baseFee: number,
): number => {
  if (!adj) return 0;
  if (adj.pct != null) {
    const pct = Math.max(0, Math.min(100, money(adj.pct)));
    return round2((Math.max(0, baseFee) * pct) / 100);
  }
  return Math.max(0, money(adj.amount));
};

// Sanity cap on typed dollar amounts — a youth team's ledger has no business
// holding a seven-figure entry; beyond this it's a typo.
export const MAX_MONEY_INPUT = 1_000_000;

// Parse a typed dollars input into whole cents. Handles "$ 1,500" (thousands),
// "1,50" (comma-decimal — previously read as 150), and rejects malformed
// grouping ("1,0000"), over-cap values, and NaN. Non-positive returns null
// unless `allowZero` (fee/deposit fields treat 0 as "clear").
export const parseMoneyInput = (
  raw: string,
  opts?: { allowZero?: boolean },
): number | null => {
  let s = String(raw).replace(/[$\s]/g, "");
  if (!s) return null;
  if (/^\d+,\d{1,2}$/.test(s)) {
    s = s.replace(",", ".");
  } else if (s.includes(",")) {
    if (!/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) return null;
    s = s.replace(/,/g, "");
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > MAX_MONEY_INPUT) return null;
  const cents = round2(n);
  if (cents <= 0 && !opts?.allowZero) return null;
  return cents;
};

// "$1,250" / "$12.50" / "-$80" — whole dollars unless cents are present.
export const formatCurrency = (value: unknown): string => {
  const n = money(value);
  const abs = Math.abs(n);
  const hasCents = Math.round(abs * 100) % 100 !== 0;
  const body = abs.toLocaleString("en-US", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `${n < 0 ? "-" : ""}$${body}`;
};

// Effective cost of one budget item: quantity mode (qty × unitAmount, e.g.
// 8 tournaments × $450 entry) when both fields are present, else the flat
// amount. Single reader for the planner math so the two shapes never drift.
export const budgetItemAmount = (
  item:
    | {
        amount?: number;
        qty?: number;
        unitAmount?: number;
        taxable?: boolean;
      }
    | null
    | undefined,
  salesTaxPct?: number,
): number => {
  if (!item) return 0;
  const base =
    item.qty != null && item.unitAmount != null
      ? Math.max(0, money(item.qty)) * money(item.unitAmount)
      : money(item.amount);
  // Taxable items (pre-tax quotes) project at their real, taxed cost. The
  // tax multiply is the planner's one sub-cent producer — round it here.
  const pct = item.taxable ? Math.max(0, money(salesTaxPct)) : 0;
  return round2(base * (1 + pct / 100));
};

const itemsTotal = (
  items: BudgetItem[] | null | undefined,
  salesTaxPct?: number,
): number =>
  round2(
    (items || []).reduce(
      (sum, item) => sum + budgetItemAmount(item, salesTaxPct),
      0,
    ),
  );

// Total of THIS club year's working budget (budgetItems).
export const budgetTotal = (
  finances: TeamFinances | null | undefined,
): number => itemsTotal(finances?.budgetItems, finances?.salesTaxPct);

// Total of NEXT club year's draft budget (nextBudgetItems). 0 until a draft
// is started — the draft is optional and fall shouldn't be nagged.
export const nextBudgetTotal = (
  finances: TeamFinances | null | undefined,
): number => itemsTotal(finances?.nextBudgetItems, finances?.salesTaxPct);

// An item the coach plans to cover with FUNDRAISING instead of the team fee
// (BudgetItem.fundedBy). Absent = "fees" — full back-compat: legacy items keep
// funding the fee math exactly as before. One predicate so the fee-suggestion
// exclusion, the fundraising goal, and the row badge can never drift apart.
export const isFundraiseFunded = (
  item: { fundedBy?: "fees" | "fundraising" } | null | undefined,
): boolean => item?.fundedBy === "fundraising";

// The slice of a budget list the TEAM FEE must cover: everything not marked
// fundraise-funded. budgetTotal/nextBudgetTotal deliberately keep the FULL
// plan (meters and the archive want the whole picture); the fee suggestions
// divide only this slice.
export const feeFundedBudgetTotal = (
  finances: TeamFinances | null | undefined,
): number =>
  itemsTotal(
    (finances?.budgetItems || []).filter((b) => !isFundraiseFunded(b)),
    finances?.salesTaxPct,
  );

export const feeFundedNextBudgetTotal = (
  finances: TeamFinances | null | undefined,
): number =>
  itemsTotal(
    (finances?.nextBudgetItems || []).filter((b) => !isFundraiseFunded(b)),
    finances?.salesTaxPct,
  );

// This year's fundraising GOAL: the total of fundraise-marked working-budget
// items — what the club has committed to raise so those lines never hit the
// team fee. (The draft's own goal is nextFundraisingGoalTotal; no progress is
// tracked for it — that year hasn't happened.)
export const fundraisingGoalTotal = (
  finances: TeamFinances | null | undefined,
): number =>
  itemsTotal(
    (finances?.budgetItems || []).filter((b) => isFundraiseFunded(b)),
    finances?.salesTaxPct,
  );

export const nextFundraisingGoalTotal = (
  finances: TeamFinances | null | undefined,
): number =>
  itemsTotal(
    (finances?.nextBudgetItems || []).filter((b) => isFundraiseFunded(b)),
    finances?.salesTaxPct,
  );

// Round up to the next multiple of `increment` (the fee buffer: incidentals
// are covered and the fee lands on a clean $25/$50 number). 0/unset keeps
// the plain next-dollar ceiling.
export const roundUpToIncrement = (n: number, increment?: number): number => {
  const inc = Math.max(0, money(increment));
  if (!(n > 0)) return 0;
  if (inc <= 0) return Math.ceil(n);
  return Math.ceil(n / inc) * inc;
};

// Sponsorships / fundraising / donations — everything received that isn't a
// family's club-fee payment.
export const incomeTotal = (
  finances: TeamFinances | null | undefined,
): number =>
  round2(
    (finances?.incomes || []).reduce(
      (sum, i) => sum + (isVoided(i) ? 0 : money(i?.amount)),
      0,
    ),
  );

// A pass-through fee-relief fundraiser: money HELD for disbursement back to
// families, not club money. One predicate so the exclusions (dues credit,
// free cash, carryover, outlook) can never drift apart. Precedence: an entry
// carrying BOTH earmark and fundraising counts as pass-through ONLY — the
// earmark wins, so held money can never also discount dues (double-count).
export const isFamilyPayoutEarmark = (
  e: { earmark?: string } | null | undefined,
): boolean => e?.earmark === "familyPayout";

// A fee-relief payout row (Reimbursement.kind). Absent kind = the classic
// volunteer reimbursement — full back-compat.
const isFeeRelief = (r: { kind?: string } | null | undefined): boolean =>
  r?.kind === "feeRelief";

// THIS season's ledger income flagged as fundraising — the slice of income
// that reduces each family's dues. Split into money attributed to a specific
// child (credits that kid's fee first) and unattributed money (splits evenly).
// Whether a sponsor's money credits dues is that ENTRY's own choice: a sponsor
// income carries `fundraising: true` only when the coach left its "reduces
// team fees" switch on, so this loop needs no sponsor special-casing.
// Pass-through (earmarked) fundraisers are excluded even if flagged: their
// money is owed back OUT to families, never a credit against dues.
const fundraisingBreakdown = (
  finances: TeamFinances | null | undefined,
): { byPlayer: Record<string, number>; unattributed: number } => {
  const byPlayer: Record<string, number> = {};
  let unattributed = 0;
  for (const i of finances?.incomes || []) {
    if (!i?.fundraising || isVoided(i) || isFamilyPayoutEarmark(i)) continue;
    const amt = money(i?.amount);
    const pid = String(i?.playerId || "");
    if (pid) byPlayer[pid] = (byPlayer[pid] || 0) + amt;
    else unattributed += amt;
  }
  return { byPlayer, unattributed };
};

// Sponsorships pledged toward NEXT season's budget (Budget Planner entries
// with a sponsor name) — the gross total, for display.
export const sponsorshipTotal = (
  finances: TeamFinances | null | undefined,
): number =>
  round2(
    (finances?.sponsorships || []).reduce(
      (sum, s) => sum + money(s?.amount),
      0,
    ),
  );

// The slice of pledged sponsorships that actually offsets the suggested fee:
// each pledge carries its own "reduces team fees" switch (default on), so a
// sponsor whose money the coach wants held as plain club income is skipped.
export const feeOffsetSponsorshipTotal = (
  finances: TeamFinances | null | undefined,
): number =>
  round2(
    (finances?.sponsorships || []).reduce(
      (sum, s) => (s?.reducesFees === false ? sum : sum + money(s?.amount)),
      0,
    ),
  );

// Suggested THIS-year fee per paying player: what clubFee should be for the
// working budget (budgetItems) to be covered by this year's roster. Split
// across the CURRENT paying roster (fee-exempt players don't dilute it) and
// rounded UP so the club never plans a shortfall. Sponsorship PLEDGES are
// next-season money by definition (they convert to income at the fall roll),
// so they offset the DRAFT's suggestion (suggestedNextFeePerPlayer), never
// this one. Fundraise-funded items are EXCLUDED — they're covered by the
// fundraising goal, "so that it is all covered without an additional team
// fee". null when there's nothing to split (no fee-funded budget or no
// payers).
export const suggestedFeePerPlayer = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): number | null => {
  const total = feeFundedBudgetTotal(finances);
  if (total <= 0) return null;
  const payers = currentPayerCount(finances, players);
  if (payers === 0) return null;
  // The buffer rounds UP to the nearest $25/$50 so incidentals are covered
  // and the fee is a clean number; without one, next-dollar ceiling.
  return roundUpToIncrement(total / payers, finances?.feeBufferIncrement);
};

// Suggested NEXT-season fee per paying player, computed from the DRAFT budget
// (nextBudgetItems) in isolation: planned costs minus sponsorships pledged for
// that year, split across the anticipated roster and rounded UP. The CURRENT
// year's ledger (this year's fees, fundraising, spending) stays out of it —
// leftover cash carries into the new year's ledger when the season advances,
// it doesn't pre-discount the fee. Fundraise-funded draft items are EXCLUDED
// (same rule as this year's suggestion — the draft's fundraising goal covers
// them). 0 when sponsorships cover everything; null when there's nothing to
// split (no fee-funded draft or no paying players).
export const suggestedNextFeePerPlayer = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): number | null => {
  const total = feeFundedNextBudgetTotal(finances);
  if (total <= 0) return null;
  const payers = plannedPayerCount(finances, players);
  if (payers === 0) return null;
  // Only pledges whose own "reduces team fees" switch is on offset the fee;
  // the rest are planned as plain club income and families split that part
  // of the budget themselves.
  const uncovered = Math.max(0, total - feeOffsetSponsorshipTotal(finances));
  return roundUpToIncrement(uncovered / payers, finances?.feeBufferIncrement);
};

// Start next year's draft from this year's working budget: the same lines
// with FRESH ids, so draft edits and expense links can never collide with the
// live list. Pure — the caller writes the result to nextBudgetItems.
export const draftBudgetFromCurrent = (
  finances: TeamFinances | null | undefined,
): BudgetItem[] =>
  (finances?.budgetItems || []).map(({ id: _replaced, ...rest }) => ({
    ...rest,
    id: genId("b"),
  }));

// THIS year's paying roster: everyone not fee-exempt. The divisor for this
// year's fee guidance (the draft's divisor is plannedPayerCount, which lets
// the coach anticipate next season's roster size).
export const currentPayerCount = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): number => {
  const exempt = new Set(finances?.feeExemptIds || []);
  return (players || []).filter((p) => p?.id && !exempt.has(p.id)).length;
};

// The outside organization's per-player fee (families pay it DIRECTLY — e.g.
// a parent org's $525 for insurance/tournaments/facilities). Normalized here
// so every surface shares one gate: null unless a non-blank label AND a
// positive amount exist. Display CONTEXT only — deliberately referenced by NO
// money math. budgetTotal, the suggested fees, financeSummary/balanceNow, and
// the ledger must never see it; it exists so the coach can show families'
// TOTAL burden (clubFee + this) beside the team fee.
export const externalOrgFeeContext = (
  finances: TeamFinances | null | undefined,
): ExternalOrgFee | null => {
  const raw = finances?.externalOrgFee;
  const label = String(raw?.label || "").trim();
  const amount = round2(money(raw?.amount));
  if (!label || amount <= 0) return null;
  return { label, amount };
};

// The DRAFT's outside-org burden context: the staged next-season value
// (nextExternalOrgFee — the nextClubFee pattern) when one is set, else the
// current externalOrgFee (an org fee is a standing fact about the club, so
// the draft assumes it continues until the coach stages a change). Same
// normalization gate as the sibling; display context only, referenced by NO
// money math.
export const nextExternalOrgFeeContext = (
  finances: TeamFinances | null | undefined,
): ExternalOrgFee | null => {
  const raw = finances?.nextExternalOrgFee;
  const label = String(raw?.label || "").trim();
  const amount = round2(money(raw?.amount));
  if (label && amount > 0) return { label, amount };
  return externalOrgFeeContext(finances);
};

export interface FundraisingGoalSummary {
  goal: number; // Σ fundraise-funded working-budget items
  raised: number; // qualifying ledger income (see the rule below)
  remaining: number; // max(0, goal − raised)
}

// Progress toward this year's fundraising goal. What counts as `raised` is
// deliberately narrow — PLAIN income whose revenue source is "Fundraisers"
// (stored category or inferred from the label), because that's the only money
// that honestly covers a fundraise-funded budget line:
//   - pass-through earmarked entries (earmark: "familyPayout") are EXCLUDED —
//     that money is held to pay back OUT to families, never club money;
//   - dues-credit entries (fundraising: true) are EXCLUDED — that money is
//     already discounting each family's fee, and counting it here would let
//     one dollar serve two purposes;
//   - season-carryover entries are EXCLUDED — the roll's "Carried over"
//     income infers to the Fundraisers source (prior-year money), but last
//     year's closing balance is not this year's fundraising achievement.
// Voided rows count $0 like everywhere else. The goal card states this rule
// so the coach knows exactly what moves the meter.
const isCarryoverIncome = (i: { id?: string; label?: string }): boolean =>
  String(i.id || "").startsWith("carry-") ||
  /^Carried over/.test(String(i.label || ""));

export const fundraisingGoalSummary = (
  finances: TeamFinances | null | undefined,
): FundraisingGoalSummary => {
  const goal = fundraisingGoalTotal(finances);
  let raised = 0;
  for (const i of finances?.incomes || []) {
    if (!i || isVoided(i) || isFamilyPayoutEarmark(i) || i.fundraising) {
      continue;
    }
    if (isCarryoverIncome(i) || incomeCategory(i) !== "fundraiser") continue;
    raised += money(i.amount);
  }
  raised = round2(raised);
  return { goal, raised, remaining: Math.max(0, round2(goal - raised)) };
};

// The divisor for the NEXT-season suggested-fee split: the coach's
// anticipated roster size for next season when set, otherwise this season's
// paying players.
export const plannedPayerCount = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): number => {
  const planned = Math.round(money(finances?.plannedPlayerCount));
  if (planned > 0) return planned;
  return currentPayerCount(finances, players);
};

// Per-player breakdown for the parent-facing fee sheet: the fee one family
// pays, split across the budget's expected expenses PROPORTIONALLY so the
// lines total EXACTLY the fee. The fee runs a touch above the raw sum of the
// expense shares (the rounding buffer, plus any sponsor offset); spreading it
// proportionally across the lines folds that internal math invisibly into the
// numbers, so a document handed to parents never exposes a "buffer" or
// "sponsorship" line — every dollar of the fee simply maps to a real expense.
// The budget and the fee are BOTH this club year's: the active club fee when
// set, otherwise this year's suggested fee, spread across the working budget.
// Fundraise-funded items are EXCLUDED from the lines — the family's fee does
// not pay for them, and a handout must never claim it does.
// null when there's no fee or no priced expenses to show.
export const buildPlayerFeeBreakdown = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): { fee: number; lines: Array<{ label: string; amount: number }> } | null => {
  const items = (finances?.budgetItems || [])
    .filter((item) => !isFundraiseFunded(item))
    .map((item) => ({
      label: (item?.label || "").trim() || "Team expense",
      amount: budgetItemAmount(item, finances?.salesTaxPct),
    }))
    .filter((it) => it.amount > 0);
  const total = items.reduce((sum, it) => sum + it.amount, 0);
  if (total <= 0) return null;

  const setFee = money(finances?.clubFee);
  const fee = setFee > 0 ? setFee : suggestedFeePerPlayer(finances, players);
  if (fee == null || fee <= 0) return null;

  // Each expense's proportional share of the fee, rounded to cents. Rounding
  // drift (a cent or two) lands on the largest line so the column still sums
  // to the fee exactly — the printed Total always reconciles.
  const lines = items.map((it) => ({
    label: it.label,
    amount: Math.round(((fee * it.amount) / total) * 100) / 100,
  }));
  const allocated = lines.reduce((sum, l) => sum + l.amount, 0);
  const residual = Math.round((fee - allocated) * 100) / 100;
  if (residual !== 0 && lines.length > 0) {
    let maxIdx = 0;
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i].amount > lines[maxIdx].amount) maxIdx = i;
    }
    lines[maxIdx].amount =
      Math.round((lines[maxIdx].amount + residual) * 100) / 100;
  }
  return { fee, lines };
};

// Rough next-season budget proposed from THIS season's actual spending:
// one item per budget category that saw money (label kept, amount = the
// larger of plan vs actual, rounded up to a clean $25), plus a single
// "Other" line for unplanned spending. null when the season has no spending
// to learn from. Ids are freshly generated so the proposal never collides
// with existing items.
export const estimateBudgetFromSeason = (
  finances: TeamFinances | null | undefined,
): { items: BudgetItem[]; total: number } | null => {
  const actuals = budgetActuals(finances);
  const items: BudgetItem[] = [];
  for (const item of finances?.budgetItems || []) {
    const spent = money(actuals.byItem[item.id]);
    const planned = budgetItemAmount(item, finances?.salesTaxPct);
    const basis = Math.max(spent, planned);
    if (basis <= 0) continue;
    items.push({
      id: genId("b"),
      label: item.label,
      amount: roundUpToIncrement(basis, 25),
      // A line the club fundraises for stays fundraise-funded in the seeded
      // draft — the funding plan is part of the plan being carried forward.
      ...(isFundraiseFunded(item) ? { fundedBy: "fundraising" as const } : {}),
    });
  }
  if (money(actuals.unplanned) > 0) {
    items.push({
      id: genId("b"),
      label: "Other (unplanned this season)",
      amount: roundUpToIncrement(actuals.unplanned, 25),
    });
  }
  if (items.length === 0) return null;
  return {
    items,
    total: items.reduce((sum, i) => sum + money(i.amount), 0),
  };
};

export interface FinanceSummary {
  collected: number; // every club-fee payment recorded
  otherIncome: number; // sponsorships / fundraising / donations
  spent: number; // every expense recorded
  balanceNow: number; // collected + otherIncome − spent
  stillOwed: number; // Σ per-player max(0, effective fee − paid)
  balanceOnceAllPaid: number; // balanceNow + stillOwed
  paidByPlayer: Record<string, number>; // playerId → total paid
  // Even-split fundraising credit: unattributed fundraising plus any per-child
  // surplus, divided across paying players — the baseline per-family discount.
  duesCreditPerPlayer: number;
  // clubFee minus the even-split credit (never below 0) — the baseline a family
  // with no fundraising attributed to their child owes this season.
  effectiveFeePerPlayer: number;
  // Per-child total credit (their attributed fundraising, capped at the fee,
  // plus the even-split credit). playerId → dollars.
  creditByPlayer: Record<string, number>;
  // Per-child effective fee: clubFee minus that child's total credit, never
  // below 0. playerId → dollars. The source of truth for what each owes.
  effectiveFeeByPlayer: Record<string, number>;
}

// The P&L tiles + Collections math in one pass. `players` defines who owes
// the club fee; payments from kids no longer on the roster still count toward
// collected/balance (money is money) but add nothing to stillOwed.
export const financeSummary = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): FinanceSummary => {
  const fee = Math.max(0, money(finances?.clubFee));
  const paidByPlayer: Record<string, number> = {};
  let collected = 0;
  for (const pay of finances?.payments || []) {
    if (isVoided(pay)) continue;
    // Refunds carry a positive amount but count NEGATIVE: the family's paid
    // total shrinks and their owed balance grows back.
    const amt = pay?.refund ? -money(pay?.amount) : money(pay?.amount);
    collected += amt;
    const pid = String(pay?.playerId || "");
    if (pid) paidByPlayer[pid] = (paidByPlayer[pid] || 0) + amt;
  }
  collected = round2(collected);
  for (const pid of Object.keys(paidByPlayer)) {
    paidByPlayer[pid] = round2(paidByPlayer[pid]);
  }
  const otherIncome = incomeTotal(finances);
  let spent = 0;
  for (const e of finances?.expenses || []) {
    if (isVoided(e)) continue;
    spent += money(e?.amount);
  }
  spent = round2(spent);
  // Fee-exempt players (fall pickups, scholarships) never owe the club fee.
  const exempt = new Set(finances?.feeExemptIds || []);
  const payers = (players || []).filter((p) => p?.id && !exempt.has(p.id));
  const payerIds = new Set(payers.map((p) => p.id));
  // Fundraising comes off dues — the money is already in the balance (it's
  // income), so it only shrinks what's still owed. Money attributed to a child
  // credits that kid's fee first (capped at the fee); the unattributed money
  // and any per-child surplus pool into an even split across all families.
  const { byPlayer: rawAttributed, unattributed } =
    fundraisingBreakdown(finances);
  const attributedCredit: Record<string, number> = {};
  let evenPool = unattributed;
  for (const [pid, rawAmt] of Object.entries(rawAttributed)) {
    if (!payerIds.has(pid)) {
      // Credited to an exempt or off-roster kid (no fee to offset) — the whole
      // amount rolls into the team's even split.
      evenPool += rawAmt;
      continue;
    }
    attributedCredit[pid] = Math.min(rawAmt, fee);
    evenPool += Math.max(0, rawAmt - fee); // surplus over the fee → team pool
  }
  const duesCreditPerPlayer =
    payers.length > 0 ? round2(evenPool / payers.length) : 0;
  const effectiveFeePerPlayer = Math.max(0, fee - duesCreditPerPlayer);
  // Per-player fee adjustments (scholarships / sibling discounts) stack AFTER
  // the fundraising credit and are floored at 0; a pct resolves against the
  // base fee. Adjustments only apply to actual payers (an exempt or off-roster
  // player has no fee to reduce).
  const adjByPlayer: Record<string, number> = {};
  for (const adj of finances?.feeAdjustments || []) {
    const pid = String(adj?.playerId || "");
    if (!pid || !payerIds.has(pid)) continue;
    adjByPlayer[pid] = round2(
      (adjByPlayer[pid] || 0) + feeAdjustmentAmount(adj, fee),
    );
  }
  const creditByPlayer: Record<string, number> = {};
  const effectiveFeeByPlayer: Record<string, number> = {};
  let stillOwed = 0;
  for (const p of payers) {
    const credit = (attributedCredit[p.id] || 0) + duesCreditPerPlayer;
    creditByPlayer[p.id] = round2(credit);
    const eff = round2(Math.max(0, fee - credit - (adjByPlayer[p.id] || 0)));
    effectiveFeeByPlayer[p.id] = eff;
    stillOwed += Math.max(0, round2(eff - (paidByPlayer[p.id] || 0)));
  }
  stillOwed = round2(stillOwed);
  const balanceNow = round2(collected + otherIncome - spent);
  return {
    collected,
    otherIncome,
    spent,
    balanceNow,
    stillOwed,
    balanceOnceAllPaid: round2(balanceNow + stillOwed),
    paidByPlayer,
    duesCreditPerPlayer,
    effectiveFeePerPlayer,
    creditByPlayer,
    effectiveFeeByPlayer,
  };
};

// Dashboard-facing rollup of where the season's Team Fees stand, including
// the optional up-front deposit slice. Built on financeSummary so the money
// math (fundraising credit, fee-exempt players, partial payments) stays in
// one place. `depositOwed*` only matter when a deposit amount is configured.
export interface TeamFeesStatus {
  hasFee: boolean; // a club fee is configured (> 0)
  effectiveFee: number; // per-player fee after fundraising credit
  stillOwed: number; // Σ outstanding on the full fee
  fullOwedCount: number; // # paying families with any balance left
  depositAmount: number; // configured deposit slice (0 = none)
  depositOutstanding: number; // Σ of unmet deposit slices
  depositOwedCount: number; // # families who haven't met the deposit yet
  depositDueDate: string | null;
  feeDueDate: string | null;
}

export const teamFeesStatus = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): TeamFeesStatus => {
  const s = financeSummary(finances, players);
  const exempt = new Set(finances?.feeExemptIds || []);
  const payers = (players || []).filter((p) => p?.id && !exempt.has(p.id));
  // Deposit can't exceed a family's effective fee — a family that's met the fee
  // has met the deposit by definition. With per-child fundraising credit the
  // effective fee varies, so the deposit is capped per family.
  const baseDeposit = Math.max(0, money(finances?.depositAmount));
  let fullOwedCount = 0;
  let depositOwedCount = 0;
  let depositOutstanding = 0;
  for (const p of payers) {
    const paid = s.paidByPlayer[p.id] || 0;
    const eff = s.effectiveFeeByPlayer[p.id] ?? s.effectiveFeePerPlayer;
    // Rounded comparisons: a family within half a cent of settled is settled,
    // not "owes" (audit finding 3.3).
    if (round2(eff - paid) > 0) fullOwedCount++;
    const deposit = Math.min(baseDeposit, eff);
    if (deposit > 0) {
      const short = round2(deposit - paid);
      if (short > 0) {
        depositOwedCount++;
        depositOutstanding += short;
      }
    }
  }
  // Headline deposit slice for display (capped at the baseline effective fee).
  const depositAmount = Math.min(baseDeposit, s.effectiveFeePerPlayer);
  return {
    hasFee: s.effectiveFeePerPlayer > 0,
    effectiveFee: s.effectiveFeePerPlayer,
    stillOwed: s.stillOwed,
    fullOwedCount,
    depositAmount,
    depositOutstanding: round2(depositOutstanding),
    depositOwedCount,
    depositDueDate: finances?.depositDueDate || null,
    feeDueDate: finances?.feeDueDate || null,
  };
};

// Forward-looking Season Outlook for the next-season draft — 100% derived
// from the DRAFT plan (planned roster size, pledged sponsorships,
// nextBudgetItems) plus the set / suggested next-season fee. Answers "are we
// going to be short?" before the season starts. Nothing is persisted.
export interface SeasonOutlook {
  plannedPayers: number; // divisor: anticipated roster or this year's payers
  budget: number; // total planned cost — the FULL draft, fundraised lines included
  // The slice of `budget` the fee must cover (fundraise-funded lines out) —
  // the base for breakEvenFee and the projection, mirroring
  // suggestedNextFeePerPlayer so the outlook can't call the suggested fee
  // "short" by exactly the fundraising goal.
  feeFundedBudget: number;
  fundraisingGoal: number; // budget − feeFundedBudget: planned to be fundraised
  sponsorOffset: number; // pledges whose switch offsets the fee
  feeUsed: number; // the fee the projection assumes (set or suggested)
  feeSource: "set" | "suggested";
  breakEvenFee: number; // per-player fee that exactly covers the net fee-funded budget
  projectedEndBalance: number; // surplus/shortfall if every payer pays feeUsed
  bufferPerPlayer: number; // feeUsed − breakEvenFee (the per-family cushion)
  bufferTotal: number; // cushion × payers (equals projectedEndBalance)
  // This year's closing balance rolling in, NET of undisbursed pass-through:
  // money held for families is not club money and never projects forward.
  carryover: number;
  projectedWithCarryover: number; // carryover + projectedEndBalance
}

// null when there's nothing to project (no budget, no payers, or no fee yet) —
// mirrors suggestedFeePerPlayer's null semantics.
export const seasonOutlook = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): SeasonOutlook | null => {
  const budget = nextBudgetTotal(finances);
  if (budget <= 0) return null;
  const plannedPayers = plannedPayerCount(finances, players);
  if (plannedPayers <= 0) return null;
  const setFee = money(finances?.nextClubFee);
  const suggested = suggestedNextFeePerPlayer(finances, players);
  const feeUsed = setFee > 0 ? setFee : suggested;
  if (feeUsed == null || feeUsed <= 0) return null;
  const feeSource: "set" | "suggested" = setFee > 0 ? "set" : "suggested";
  const sponsorOffset = feeOffsetSponsorshipTotal(finances);
  // Fees only answer for the fee-funded slice: fundraise-marked lines are the
  // fundraising goal's problem, so break-even and the projection exclude them
  // (otherwise the suggested fee would always project "short" by the goal).
  const feeFundedBudget = feeFundedNextBudgetTotal(finances);
  const fundraisingGoal = nextFundraisingGoalTotal(finances);
  const breakEvenFee = round2(
    Math.max(0, feeFundedBudget - sponsorOffset) / plannedPayers,
  );
  const projectedEndBalance = round2(
    feeUsed * plannedPayers + sponsorOffset - feeFundedBudget,
  );
  const bufferPerPlayer = round2(feeUsed - breakEvenFee);
  const bufferTotal = round2(bufferPerPlayer * plannedPayers);
  // Held-for-families money (undisbursed pass-through) is inside balanceNow
  // but is NOT club money — it never carries into next season's projection.
  const carryover = round2(
    financeSummary(finances, players).balanceNow -
      passThroughSummary(finances).undisbursed,
  );
  const projectedWithCarryover = round2(carryover + projectedEndBalance);
  return {
    plannedPayers,
    budget,
    feeFundedBudget,
    fundraisingGoal,
    sponsorOffset,
    feeUsed,
    feeSource,
    breakEvenFee,
    projectedEndBalance,
    bufferPerPlayer,
    bufferTotal,
    carryover,
    projectedWithCarryover,
  };
};

export interface ReimbursementsSummary {
  unpaid: number; // every unpaid payout row, both kinds
  paid: number; // every paid payout row, both kinds
  // Money still owed to VOLUNTEERS (= volunteerUnpaid). Fee-relief payouts
  // are excluded: those are owed to families and already live inside the
  // undisbursed pass-through liability.
  outstanding: number;
  volunteerUnpaid: number;
  volunteerPaid: number;
  feeReliefUnpaid: number; // owed to families (subset of undisbursed pass-through)
  feeReliefPaid: number;
}

// Payout-queue rollup, split by kind so "owed to volunteers" and "owed to
// families" never blur. An UNPAID row is a liability that does NOT touch
// balanceNow or the ledger (the cash is still in the bank); it hits cash only
// when marked paid, posted as a normal expense. `outstanding` (volunteer
// unpaid) feeds the coach-only free-cash view — fee-relief unpaid must NOT be
// subtracted there too, because undisbursed pass-through already contains it.
export const reimbursementsSummary = (
  finances: TeamFinances | null | undefined,
): ReimbursementsSummary => {
  let volunteerUnpaid = 0;
  let volunteerPaid = 0;
  let feeReliefUnpaid = 0;
  let feeReliefPaid = 0;
  for (const r of finances?.reimbursements || []) {
    if (isVoided(r)) continue;
    const amt = money(r?.amount);
    if (isFeeRelief(r)) {
      if (r?.status === "paid") feeReliefPaid += amt;
      else feeReliefUnpaid += amt;
    } else if (r?.status === "paid") volunteerPaid += amt;
    else volunteerUnpaid += amt;
  }
  return {
    unpaid: round2(volunteerUnpaid + feeReliefUnpaid),
    paid: round2(volunteerPaid + feeReliefPaid),
    outstanding: round2(volunteerUnpaid),
    volunteerUnpaid: round2(volunteerUnpaid),
    volunteerPaid: round2(volunteerPaid),
    feeReliefUnpaid: round2(feeReliefUnpaid),
    feeReliefPaid: round2(feeReliefPaid),
  };
};

// ---- Pass-through fee-relief fundraisers -----------------------------------

export interface PassThroughFundraiser {
  id: string;
  label: string;
  amount: number; // raised (the earmarked income entry)
  // Σ non-voided feeRelief payout rows linked via sourceIncomeId — UNPAID
  // AND paid both count: a promised payout is already spoken for.
  allocated: number;
  disbursed: number; // the paid slice of `allocated` (cash actually out)
  // amount − allocated, floored at 0 for display. Over-allocation is
  // prevented where payout rows are CREATED (the distribute action refuses a
  // total beyond this), not just clamped here.
  remaining: number;
  // amount − disbursed, floored at 0: cash still sitting in the bank that
  // belongs to families, whether or not payout rows exist for it yet.
  undisbursed: number;
}

export interface PassThroughSummary {
  fundraisers: PassThroughFundraiser[]; // non-voided earmarked incomes, ledger order
  raised: number;
  disbursed: number;
  remaining: number;
  undisbursed: number; // the held-for-families liability (free-cash subtrahend)
}

// Per-fundraiser accounting for earmarked (pass-through) incomes:
//   allocated(E) = Σ non-voided feeRelief rows with sourceIncomeId = E.id
//   remaining(E) = E.amount − allocated(E)   (floor 0 for display)
//   undisbursed(E) = E.amount − paidOut(E)   (floor 0; unpaid rows stay inside)
export const passThroughSummary = (
  finances: TeamFinances | null | undefined,
): PassThroughSummary => {
  const bySource = new Map<string, { allocated: number; disbursed: number }>();
  for (const r of finances?.reimbursements || []) {
    if (!isFeeRelief(r) || isVoided(r)) continue;
    const src = String(r?.sourceIncomeId || "");
    if (!src) continue;
    const cur = bySource.get(src) || { allocated: 0, disbursed: 0 };
    const amt = money(r?.amount);
    cur.allocated += amt;
    if (r?.status === "paid") cur.disbursed += amt;
    bySource.set(src, cur);
  }
  const fundraisers: PassThroughFundraiser[] = [];
  for (const i of finances?.incomes || []) {
    if (!i || isVoided(i) || !isFamilyPayoutEarmark(i)) continue;
    const linked = bySource.get(i.id) || { allocated: 0, disbursed: 0 };
    const amount = round2(money(i.amount));
    const allocated = round2(linked.allocated);
    const disbursed = round2(linked.disbursed);
    fundraisers.push({
      id: i.id,
      label: String(i.label || "Fundraiser"),
      amount,
      allocated,
      disbursed,
      remaining: Math.max(0, round2(amount - allocated)),
      undisbursed: Math.max(0, round2(amount - disbursed)),
    });
  }
  const sum = (pick: (f: PassThroughFundraiser) => number) =>
    round2(fundraisers.reduce((acc, f) => acc + pick(f), 0));
  return {
    fundraisers,
    raised: sum((f) => f.amount),
    disbursed: sum((f) => f.disbursed),
    remaining: sum((f) => f.remaining),
    undisbursed: sum((f) => f.undisbursed),
  };
};

export interface FreeCashSummary {
  balanceNow: number;
  owedToVolunteers: number; // unpaid VOLUNTEER reimbursements only
  heldForFamilies: number; // undisbursed pass-through
  // balanceNow − owedToVolunteers − heldForFamilies. NO double counting:
  // unpaid feeRelief payout rows are already inside heldForFamilies
  // (amount − paidOut includes them), so they are never subtracted twice.
  freeCash: number;
  // Any earmarked fundraiser on the books (drives whether the free-cash /
  // held-for-families split is shown at all).
  hasPassThrough: boolean;
}

// What the club can actually spend: the bank balance minus what's promised to
// volunteers and what's being held to pay back out to families.
export const freeCashSummary = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): FreeCashSummary => {
  const balanceNow = financeSummary(finances, players).balanceNow;
  const owedToVolunteers = reimbursementsSummary(finances).outstanding;
  const passThrough = passThroughSummary(finances);
  return {
    balanceNow,
    owedToVolunteers,
    heldForFamilies: passThrough.undisbursed,
    freeCash: round2(balanceNow - owedToVolunteers - passThrough.undisbursed),
    hasPassThrough: passThrough.fundraisers.length > 0,
  };
};

// Split `total` into `n` cent-exact parts that sum EXACTLY to round2(total):
// floor-to-cents base, leftover cents spread one per row from the front. Used
// by the fee-relief distribute action so an even split can never exceed a
// fundraiser's remaining balance by a rounding cent.
export const splitEvenly = (total: number, n: number): number[] => {
  if (!(n > 0)) return [];
  const cents = Math.round(Math.max(0, money(total)) * 100);
  const base = Math.floor(cents / n);
  const extra = cents - base * n;
  return Array.from(
    { length: n },
    (_, i) => (base + (i < extra ? 1 : 0)) / 100,
  );
};

export interface ReconciliationRow {
  month: string; // "2026-03"
  label: string; // "Mar"
  reconciled: boolean;
  bankBalance: number | null;
  ledgerBalanceNow: number; // month-end ledger balance as it stands now
  variance: number | null; // bankBalance − ledgerBalanceNow (0 = matches)
  drifted: boolean; // reconciled, but the ledger changed since
}

// Month-by-month reconciliation view, built on the dated cash-flow months. Each
// month carries its end-of-month ledger balance and, if reconciled, the bank
// figure + variance, plus a `drifted` flag when the ledger moved AFTER the
// month was reconciled (a sign to re-check). (monthlyCashflow is defined below;
// it's only referenced at call time, so the forward reference is fine.)
export const reconciliationStatus = (
  finances: TeamFinances | null | undefined,
  players?: Array<{ id: string; name?: string }> | null,
): ReconciliationRow[] => {
  const byMonth = new Map(
    (finances?.reconciliations || []).map((r) => [String(r?.month || ""), r]),
  );
  return monthlyCashflow(finances, players).map((m) => {
    const rec = byMonth.get(m.month);
    const ledgerBalanceNow = m.balanceEnd;
    if (!rec) {
      return {
        month: m.month,
        label: m.label,
        reconciled: false,
        bankBalance: null,
        ledgerBalanceNow,
        variance: null,
        drifted: false,
      };
    }
    const bankBalance = round2(money(rec.bankBalance));
    return {
      month: m.month,
      label: m.label,
      reconciled: true,
      bankBalance,
      ledgerBalanceNow,
      variance: round2(bankBalance - ledgerBalanceNow),
      drifted:
        round2(ledgerBalanceNow - money(rec.ledgerBalanceAtReconcile)) !== 0,
    };
  });
};

export interface LedgerRow {
  id: string;
  date: string;
  label: string;
  amount: number;
  direction: "in" | "out";
  // Which finances array this row lives in. Club-fee payments are managed
  // from Collections, so only income/expense rows are deletable in the ledger.
  source: "payment" | "income" | "expense";
  // Club balance after this transaction, walking everything received and
  // spent in date order (ties keep entry order: money in before money out).
  balanceAfter: number;
  // Income rows flagged as fundraising (they reduce per-player dues).
  fundraising?: boolean;
  // Income rows earmarked as pass-through fee relief (held for families —
  // real cash, but never a dues credit and never free cash).
  passThrough?: boolean;
  // Display name of the child a fundraising row is credited to (when attributed
  // to a specific player); absent when it splits evenly.
  creditedTo?: string;
  // Who entered this record and when (audit finding 3.7); absent on rows
  // predating the attribution stamps.
  recordedBy?: string;
  recordedAt?: string;
  // Most recent in-place edit (absent if never edited).
  lastEditedBy?: string;
  lastEditedAt?: string;
  // Soft-delete: a voided row stays in the ledger (struck through) as an audit
  // trail but contributes $0 to every balance/total. Money views (cash-flow,
  // CSV) drop it entirely; only the on-screen ledger shows it.
  voided?: boolean;
  voidedBy?: string;
  voidedAt?: string;
  voidReason?: string;
  // The payment/income named a player who is no longer on the roster (deleted
  // mid-season) — surfaced with a "removed" marker beside the fallback name.
  removedRef?: boolean;
}

// One dated ledger of EVERYTHING received (club-fee payments, sponsorships,
// fundraising) and spent, with a running club balance. `players` resolves
// payment rows to kid names for display.
export const transactionLedger = (
  finances: TeamFinances | null | undefined,
  players?: Array<{ id: string; name?: string }> | null,
): LedgerRow[] => {
  // Map lookup instead of a per-row players.find — O(payments + players)
  // rather than O(payments × players) (audit finding 3.8).
  const byId = new Map(
    (players || []).filter((p) => p?.id).map((p) => [p.id, p]),
  );
  const nameOf = (pid: string): string => {
    const p = byId.get(pid);
    return p?.name ? String(p.name) : "Player";
  };
  const attribution = (e: FinanceAttribution): Partial<LedgerRow> => ({
    ...(e.recordedBy ? { recordedBy: e.recordedBy } : {}),
    ...(e.recordedAt ? { recordedAt: e.recordedAt } : {}),
    ...(e.lastEditedBy ? { lastEditedBy: e.lastEditedBy } : {}),
    ...(e.lastEditedAt ? { lastEditedAt: e.lastEditedAt } : {}),
    ...(e.voidedAt ? { voided: true, voidedAt: e.voidedAt } : {}),
    ...(e.voidedBy ? { voidedBy: e.voidedBy } : {}),
    ...(e.voidReason ? { voidReason: e.voidReason } : {}),
  });
  const rows: Array<Omit<LedgerRow, "balanceAfter">> = [];
  for (const pay of finances?.payments || []) {
    if (!pay) continue;
    const pid = String(pay.playerId || "");
    rows.push({
      id: pay.id,
      date: String(pay.date || ""),
      label: pay.refund
        ? `Refund — ${nameOf(pid)}`
        : `Team fee — ${nameOf(pid)}`,
      amount: money(pay.amount),
      // A refund is money OUT of the club back to the family.
      direction: pay.refund ? "out" : "in",
      source: "payment",
      // Names a player who has since left the roster (deleted mid-season).
      ...(pid && !byId.has(pid) ? { removedRef: true } : {}),
      ...attribution(pay),
    });
  }
  for (const inc of finances?.incomes || []) {
    if (!inc) continue;
    rows.push({
      id: inc.id,
      date: String(inc.date || ""),
      label: String(inc.label || "Income"),
      amount: money(inc.amount),
      direction: "in",
      source: "income",
      // Earmark precedence: a pass-through row never wears the fundraising
      // badge (it isn't a dues credit even if the flag leaked on).
      ...(isFamilyPayoutEarmark(inc) ? { passThrough: true } : {}),
      ...(inc.fundraising && !isFamilyPayoutEarmark(inc)
        ? { fundraising: true }
        : {}),
      ...(inc.fundraising && !isFamilyPayoutEarmark(inc) && inc.playerId
        ? { creditedTo: nameOf(String(inc.playerId)) }
        : {}),
      ...(inc.fundraising &&
      !isFamilyPayoutEarmark(inc) &&
      inc.playerId &&
      !byId.has(String(inc.playerId))
        ? { removedRef: true }
        : {}),
      ...attribution(inc),
    });
  }
  for (const exp of finances?.expenses || []) {
    if (!exp) continue;
    rows.push({
      id: exp.id,
      date: String(exp.date || ""),
      label: String(exp.label || "Expense"),
      amount: money(exp.amount),
      direction: "out",
      source: "expense",
      ...attribution(exp),
    });
  }
  // Stable sort: date order; ties keep push order (in-rows precede out-rows).
  // Blank/malformed dates (legacy imports) sink to the BOTTOM instead of
  // floating to the top and distorting the running balance from row one
  // (audit finding 3.4).
  const dateKey = (d: string): string => (isValidIsoDate(d) ? d : "9999-99-99");
  const sorted = rows
    .map((r, i) => ({ r, i }))
    .sort(
      (a, b) => dateKey(a.r.date).localeCompare(dateKey(b.r.date)) || a.i - b.i,
    )
    .map((x) => x.r);
  let running = 0;
  return sorted.map((r) => {
    // Voided rows stay in the list (audit trail) but don't move the running
    // balance — they show the balance as it stood without them.
    if (r.voided) return { ...r, balanceAfter: running };
    // Cent-rounded at every step so the displayed balances and the CSV's
    // toFixed(2) column always agree exactly.
    running = round2(running + (r.direction === "in" ? r.amount : -r.amount));
    return { ...r, balanceAfter: running };
  });
};

// Roll the club's money into a new SEASON YEAR. The season year runs Fall →
// Spring, so this fires only when the season advances INTO a Fall
// (Spring→Fall); the mid-year Fall→Spring advance leaves finances running
// untouched. On a roll:
//   - the closing balance carries over (an opening "Carried over" income
//     entry — or an expense when the club ended in the red); money held for
//     families (undisbursed pass-through fee relief) is carved out of that
//     cash carry and rolls as its own still-earmarked entries instead,
//   - the fee-collection cycle resets (payments clear; last year's checks
//     never look like this year's fees) and fee waivers clear with it,
//   - the Budget Planner's "next season's fee" is promoted to the active
//     club fee, and a non-empty next-season DRAFT budget (nextBudgetItems)
//     is consumed and becomes the new year's working budgetItems — when no
//     draft exists the outgoing budget is kept as the new season's reference,
//   - the year's totals are archived as a compact FinancePastSeason row,
//     including a snapshot of the outgoing budget plan (planned total +
//     per-category planned-vs-spent) so last year's plan stays reviewable.
// Pass-through when there's nothing recorded, so teams that never opened
// the Finances tab are untouched.
// Budget vs actual: how much has actually been spent against each Budget
// Planner category (expenses linked via budgetItemId), plus the unplanned
// bucket for everything spent outside the plan.
export const budgetActuals = (
  finances: TeamFinances | null | undefined,
): { byItem: Record<string, number>; unplanned: number } => {
  const ids = new Set((finances?.budgetItems || []).map((b) => b.id));
  const byItem: Record<string, number> = {};
  let unplanned = 0;
  for (const e of finances?.expenses || []) {
    if (isVoided(e)) continue;
    const amt = money(e?.amount);
    const link = e?.budgetItemId;
    if (link && ids.has(link)) byItem[link] = (byItem[link] || 0) + amt;
    else unplanned += amt;
  }
  return { byItem, unplanned };
};

export interface FinanceIntegrity {
  // Non-voided payments / fundraising incomes naming a player no longer on the
  // roster (they fall back to "Player" in the ledger).
  orphanPlayerRefs: number;
  // Non-voided expenses linked to a budget item that no longer exists (they
  // silently fall back to "unplanned" in budgetActuals).
  orphanExpenseLinks: number;
  // Non-voided UNPAID feeRelief payout rows whose source fundraiser is gone —
  // the linked income is missing, voided, or no longer earmarked. They still
  // show as owed to families and stay markable-as-paid even though the money
  // behind them was struck (residue from before the void cleanup in
  // FinancesTab.voidLedgerRow, or from a deliberately demoted earmark). Paid
  // rows are skipped: they posted real expenses and are history.
  orphanFeeReliefLinks: number;
}

// Non-blocking data-health check behind the reconcile nudge: how many finance
// rows point at something that was since deleted. The money math is unaffected
// (orphaned money still counts in balances) — this only surfaces rows a coach
// may want to re-attribute. Mirrors the per-row `removedRef` flag on the
// ledger.
export const financeIntegrity = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): FinanceIntegrity => {
  const roster = new Set((players || []).filter((p) => p?.id).map((p) => p.id));
  const budgetIds = new Set((finances?.budgetItems || []).map((b) => b.id));
  let orphanPlayerRefs = 0;
  for (const pay of finances?.payments || []) {
    if (isVoided(pay)) continue;
    const pid = String(pay?.playerId || "");
    if (pid && !roster.has(pid)) orphanPlayerRefs += 1;
  }
  for (const inc of finances?.incomes || []) {
    if (isVoided(inc) || !inc?.fundraising) continue;
    const pid = String(inc?.playerId || "");
    if (pid && !roster.has(pid)) orphanPlayerRefs += 1;
  }
  let orphanExpenseLinks = 0;
  for (const e of finances?.expenses || []) {
    if (isVoided(e)) continue;
    if (e?.budgetItemId && !budgetIds.has(e.budgetItemId)) {
      orphanExpenseLinks += 1;
    }
  }
  // Unpaid fee-relief payouts whose sourceIncomeId no longer resolves to a
  // live earmarked fundraiser: liabilities pointing at money that was struck.
  const incomeById = new Map(
    (finances?.incomes || []).filter((i) => i?.id).map((i) => [i.id, i]),
  );
  let orphanFeeReliefLinks = 0;
  for (const r of finances?.reimbursements || []) {
    if (isVoided(r) || !isFeeRelief(r) || r?.status === "paid") continue;
    const src = String(r?.sourceIncomeId || "");
    if (!src) continue;
    const inc = incomeById.get(src);
    if (!inc || isVoided(inc) || !isFamilyPayoutEarmark(inc)) {
      orphanFeeReliefLinks += 1;
    }
  }
  return { orphanPlayerRefs, orphanExpenseLinks, orphanFeeReliefLinks };
};

// ---- By-category reporting (docs/finance-categories.md PR2) -----------------

// The spending area a budget item belongs to: its explicit category when set,
// else inferred from the label. Legacy items (no category) still roll up — the
// migration is read-side, nothing is rewritten.
export const budgetItemCategory = (
  item: BudgetItem | null | undefined,
): FinanceCategoryId => item?.category ?? inferCategory(item?.label);

// The category an expense counts toward: the linked budget item's category
// (budget-vs-actual stays consistent with the plan), else inferred from the
// expense's own label for unplanned spending.
export const expenseCategory = (
  expense: { budgetItemId?: string; label?: string } | null | undefined,
  budgetItems: BudgetItem[] | null | undefined,
): FinanceCategoryId => {
  const link = expense?.budgetItemId;
  if (link) {
    const item = (budgetItems || []).find((b) => b.id === link);
    if (item) return budgetItemCategory(item);
  }
  return inferCategory(expense?.label);
};

export interface CategoryBudgetRow {
  category: FinanceCategoryId;
  label: string;
  planned: number;
  spent: number;
}

// Budget-vs-actual rolled up by spending area: planned from the budget items in
// each category, spent from every expense mapped to its category (linked items
// follow the plan; unlinked spending is inferred from its label). Ordered by
// the canonical category order; only areas with any planned or actual money.
export const budgetByCategory = (
  finances: TeamFinances | null | undefined,
): CategoryBudgetRow[] => {
  const items = finances?.budgetItems || [];
  const planned: Partial<Record<FinanceCategoryId, number>> = {};
  const spent: Partial<Record<FinanceCategoryId, number>> = {};
  for (const b of items) {
    const cat = budgetItemCategory(b);
    planned[cat] =
      (planned[cat] || 0) + budgetItemAmount(b, finances?.salesTaxPct);
  }
  for (const e of finances?.expenses || []) {
    if (!e || isVoided(e)) continue;
    // expenseCategory owns the linked-item-else-label rule — one reader, so
    // this rollup can never drift from a row-level category resolution.
    const cat = expenseCategory(e, items);
    spent[cat] = (spent[cat] || 0) + money(e.amount);
  }
  return FINANCE_CATEGORIES.map((c) => ({
    category: c.id,
    label: c.label,
    planned: round2(planned[c.id] || 0),
    spent: round2(spent[c.id] || 0),
  })).filter((r) => r.planned > 0 || r.spent > 0);
};

// Donut-ready actual spend per category (drops categories with no spend).
export const spendingByCategory = (
  finances: TeamFinances | null | undefined,
): Array<{ label: string; value: number }> =>
  budgetByCategory(finances)
    .filter((r) => r.spent > 0)
    .map((r) => ({ label: r.label, value: r.spent }));

// The revenue source an income entry counts toward: stored category first,
// else inferred from the label — read-side, nothing rewritten (the same
// non-destructive pattern as budgetItemCategory).
export const incomeCategory = (
  entry: { category?: RevenueCategoryId; label?: string } | null | undefined,
): RevenueCategoryId => entry?.category ?? inferRevenueCategory(entry?.label);

export interface RevenueSourceRow {
  category: RevenueCategoryId;
  label: string;
  amount: number;
}

// Money IN by source — the accountant's other half, beside the by-category
// spend rollup. Club-fee payments post to "Registration & dues" (net of
// refunds, exactly like financeSummary.collected); income entries bucket by
// their stored-or-inferred source. Canonical order; only sources with money.
export const incomeByCategory = (
  finances: TeamFinances | null | undefined,
): RevenueSourceRow[] => {
  const totals: Partial<Record<RevenueCategoryId, number>> = {};
  // Every family payment is dues revenue; refunds net out.
  for (const pay of finances?.payments || []) {
    if (isVoided(pay)) continue;
    const amt = pay?.refund ? -money(pay?.amount) : money(pay?.amount);
    totals.dues = (totals.dues || 0) + amt;
  }
  for (const inc of finances?.incomes || []) {
    if (!inc || isVoided(inc)) continue;
    const cat = incomeCategory(inc);
    totals[cat] = (totals[cat] || 0) + money(inc.amount);
  }
  return REVENUE_CATEGORIES.map((c) => ({
    category: c.id,
    label: c.label,
    amount: round2(totals[c.id] || 0),
  })).filter((r) => r.amount !== 0);
};

export interface YearComparisonRow {
  label: string;
  in: number; // collected fees + sponsorships/other income
  out: number;
  closing: number;
}

// Year-over-year money picture: every archived season (rolled at the Fall
// advance) plus the current year so far.
export const yearComparison = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string }> | null | undefined,
): YearComparisonRow[] => {
  const rows: YearComparisonRow[] = (finances?.pastSeasons || []).map((ps) => ({
    label: String(ps?.season || ""),
    in: money(ps?.collected) + money(ps?.otherIncome),
    out: money(ps?.spent),
    closing: money(ps?.closingBalance),
  }));
  const s = financeSummary(finances, players);
  if (s.collected + s.otherIncome + s.spent > 0 || rows.length > 0) {
    rows.push({
      label: "This year",
      in: s.collected + s.otherIncome,
      out: s.spent,
      closing: s.balanceNow,
    });
  }
  return rows;
};

export interface CashflowMonth {
  month: string; // "2026-03"
  label: string; // "Mar"
  in: number;
  out: number;
  balanceEnd: number;
}

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

// Monthly money in / money out / end-of-month balance, derived from the
// dated transaction ledger (already sorted with a running balance). Months
// with no activity between the first and last are filled in so the chart
// has a continuous axis.
export const monthlyCashflow = (
  finances: TeamFinances | null | undefined,
  players?: Array<{ id: string; name?: string }> | null,
): CashflowMonth[] => {
  // Voided rows are excluded from the money picture entirely (they show only
  // in the on-screen ledger). Without this they'd leak into the monthly
  // in/out sums even though transactionLedger already keeps them out of the
  // running balance.
  const rows = transactionLedger(finances, players).filter(
    (r) => /^\d{4}-\d{2}/.test(r.date) && !r.voided,
  );
  if (rows.length === 0) return [];
  const byMonth = new Map<string, CashflowMonth>();
  for (const r of rows) {
    const month = r.date.slice(0, 7);
    let m = byMonth.get(month);
    if (!m) {
      const mi = Math.max(0, Math.min(11, parseInt(month.slice(5, 7), 10) - 1));
      m = { month, label: MONTH_LABELS[mi], in: 0, out: 0, balanceEnd: 0 };
      byMonth.set(month, m);
    }
    if (r.direction === "in") m.in = round2(m.in + r.amount);
    else m.out = round2(m.out + r.amount);
    m.balanceEnd = r.balanceAfter; // rows arrive in date order
  }
  // Fill silent months so the axis is continuous, carrying the balance.
  const keys = [...byMonth.keys()].sort();
  const out: CashflowMonth[] = [];
  let [y, mo] = keys[0].split("-").map((x) => parseInt(x, 10));
  const last = keys[keys.length - 1];
  let carry = 0;
  for (;;) {
    const key = `${y}-${String(mo).padStart(2, "0")}`;
    const m = byMonth.get(key);
    if (m) {
      out.push(m);
      carry = m.balanceEnd;
    } else {
      out.push({
        month: key,
        label: MONTH_LABELS[mo - 1],
        in: 0,
        out: 0,
        balanceEnd: carry,
      });
    }
    if (key === last) break;
    mo += 1;
    if (mo > 12) {
      mo = 1;
      y += 1;
    }
    if (out.length > 36) break; // safety: never build an unbounded axis
  }
  return out;
};

// One-tap dues reminder: a copyable list of every family that still owes,
// skipping waived and settled players, with the total at the end.
export const owesReminderText = (
  finances: TeamFinances | null | undefined,
  players: Array<{ id: string; name?: string }> | null | undefined,
  season?: string,
): string => {
  const s = financeSummary(finances, players);
  const exempt = new Set(finances?.feeExemptIds || []);
  const lines: string[] = [];
  for (const p of players || []) {
    if (!p?.id || exempt.has(p.id)) continue;
    // Fundraising credit already applied: each family owes their effective fee
    // (which varies when fundraising is credited to specific children).
    const fee = s.effectiveFeeByPlayer[p.id] ?? s.effectiveFeePerPlayer;
    const owed = Math.max(0, fee - (s.paidByPlayer[p.id] || 0));
    if (owed > 0) lines.push(`${p.name || "Player"}: ${formatCurrency(owed)}`);
  }
  if (lines.length === 0) return "All team fees are paid in full. 🎉";
  const header = `Team fee reminder${season ? ` — ${season}` : ""} (fee ${formatCurrency(
    s.effectiveFeePerPlayer,
  )}${
    s.duesCreditPerPlayer > 0
      ? ` after ${formatCurrency(s.duesCreditPerPlayer)} fundraising credit`
      : ""
  }):`;
  return [
    header,
    ...lines,
    `Total outstanding: ${formatCurrency(s.stillOwed)}`,
  ].join("\n");
};

// Full ledger as a spreadsheet for records/treasurer handoff.
export const ledgerCsv = (
  finances: TeamFinances | null | undefined,
  players?: Array<{ id: string; name?: string }> | null,
): string => {
  // The shared cell writer — entry labels are free text, and this file is
  // the one that gets forwarded to a treasurer.
  const esc = csvCell;
  // Voided rows are omitted from the treasurer handoff — the CSV is a
  // money-of-record view, and the running balance already skips them.
  const rows = transactionLedger(finances, players)
    .filter((r) => !r.voided)
    .map((r) =>
      [
        esc(r.date),
        esc(r.label),
        r.direction === "in" ? r.amount.toFixed(2) : "",
        r.direction === "out" ? r.amount.toFixed(2) : "",
        r.balanceAfter.toFixed(2),
      ].join(","),
    );
  return ["Date,Entry,In,Out,Balance", ...rows].join("\n");
};

// Whether advancing into `nextSeason` should roll the money. The season YEAR
// runs Fall → Spring: the ledger, collections, and fee schedule carry straight
// through the mid-year Fall→Spring advance UNTOUCHED, and the money rolls only
// when a new Fall begins (balance carries over, collections reset, the planned
// fee is promoted, the year is archived). ANY staged next-season plan — fee,
// deposit, org-fee context, or a drafted budget — triggers the roll even with
// no recorded money: the Budget Planner promised those take effect when the
// new year starts. This gate must list every plan field the plan-only branch
// of rollFinancesForNewSeason promotes, or a staged value silently never
// promotes (the roll is only invoked when this returns true).
// No-op when Finances was never used. Extracted from TeamProvider.advanceSeason
// so the fall→spring guarantee is unit-testable.
export const shouldRollFinances = (
  nextSeason: string,
  finances: TeamFinances | null | undefined,
): boolean => {
  const rollingIntoFall = String(nextSeason || "")
    .toLowerCase()
    .startsWith("fall");
  if (!rollingIntoFall) return false;
  const hadActivity =
    (finances?.payments || []).length > 0 ||
    (finances?.incomes || []).length > 0 ||
    (finances?.expenses || []).length > 0;
  const hasPlannedFee = finances?.nextClubFee != null;
  const hasPlannedDeposit =
    finances?.nextDepositAmount != null || !!finances?.nextDepositDueDate;
  const hasPlannedOrgFee = finances?.nextExternalOrgFee != null;
  const hasDraftBudget = (finances?.nextBudgetItems || []).length > 0;
  return (
    hadActivity ||
    hasPlannedFee ||
    hasPlannedDeposit ||
    hasPlannedOrgFee ||
    hasDraftBudget
  );
};

export const rollFinancesForNewSeason = (
  finances: TeamFinances | null | undefined,
  archivedSeason: string,
  dateIso: string,
  // The OUTGOING season's roster — used only to snapshot who still owed dues
  // at year-close (audit finding 3.6). Optional so older call sites compile.
  players?: Array<{ id: string; name?: string }> | null,
): TeamFinances | null | undefined => {
  const hadActivity =
    (finances?.payments || []).length > 0 ||
    (finances?.incomes || []).length > 0 ||
    (finances?.expenses || []).length > 0;
  const hasPlannedFee = finances?.nextClubFee != null;
  const hasPlannedDeposit =
    finances?.nextDepositAmount != null || !!finances?.nextDepositDueDate;
  // A staged next-season org fee is a plan too — it promotes at the roll.
  const hasPlannedOrgFee = finances?.nextExternalOrgFee != null;
  // A drafted next-season budget is a plan with the same promise as a planned
  // fee: it takes effect when the new year starts.
  const draftBudget = finances?.nextBudgetItems || [];
  if (
    !finances ||
    (!hadActivity &&
      !hasPlannedFee &&
      !hasPlannedDeposit &&
      !hasPlannedOrgFee &&
      !draftBudget.length)
  )
    return finances;
  const date = String(dateIso || "").slice(0, 10);
  // Sponsorship pledges planned for the incoming year become real income
  // entries in the new year's ledger, named after the sponsor.
  const pledgedIncomes = (finances.sponsorships || [])
    .filter((sp) => money(sp?.amount) > 0)
    .map((sp) => ({
      id: `inc-${sp.id}`,
      date,
      label: `Sponsorship — ${sp.sponsor || "Sponsor"}`,
      amount: money(sp.amount),
    }));
  // Unpaid reimbursements are real debt — carry them into the new year; paid
  // ones (their expense already reset with the ledger) are dropped to bound
  // growth.
  const keptReimbursements = (finances.reimbursements || []).filter(
    (r) => r?.status !== "paid",
  );
  if (!hadActivity) {
    // Plan-only roll: the coach planned next season (fee / deposit / draft
    // budget) before recording any money. Promote the plan so Fall opens on
    // it; there is no balance to carry and no year worth archiving.
    const {
      nextClubFee: promoted,
      nextDepositAmount: promotedDeposit,
      nextDepositDueDate: promotedDepositDueDate,
      nextExternalOrgFee: promotedOrgFee,
      nextBudgetItems: _consumedDraft,
      feeExemptIds: _cleared,
      feeAdjustments: _clearedAdj,
      sponsorships: _converted,
      reimbursements: _allReimb,
      reconciliations: _clearedRec,
      ...rest
    } = finances;
    return {
      ...rest,
      clubFee: promoted != null ? promoted : finances.clubFee,
      depositAmount:
        promotedDeposit != null ? promotedDeposit : finances.depositAmount,
      depositDueDate: promotedDepositDueDate || finances.depositDueDate,
      // The staged next-season org fee becomes the standing fact; without one
      // the current context (in `rest`) survives untouched. The consumed
      // `nextExternalOrgFee` key vanishes and withFinanceKeyDeletes turns
      // that into an explicit delete, like its siblings.
      ...(promotedOrgFee != null ? { externalOrgFee: promotedOrgFee } : {}),

      // A non-empty draft becomes the new year's working budget (the
      // nextClubFee → clubFee pattern); otherwise the current budget (in
      // `rest`) survives as the new season's reference.
      ...(draftBudget.length > 0 ? { budgetItems: draftBudget } : {}),
      payments: [],
      incomes: pledgedIncomes,
      expenses: [],
      ...(keptReimbursements.length
        ? { reimbursements: keptReimbursements }
        : {}),
    };
  }
  // Label the archived year by its closing season ("through Spring 2027").
  const yearLabel = `through ${archivedSeason}`;
  // stillOwed isn't part of the carry-over (unpaid fees still die with the
  // year) — but who owed WHAT is snapshotted onto the archived row below so
  // the rollover no longer silently destroys that record. balanceNow itself
  // is player-independent, so the carry math is unchanged.
  const s = financeSummary(finances, players || []);
  const balance = round2(s.balanceNow);
  const exempt = new Set(finances.feeExemptIds || []);
  const outstanding = (players || [])
    .filter((p) => p?.id && !exempt.has(p.id))
    .map((p) => ({
      playerId: p.id,
      name: p.name || "Player",
      owed: round2(
        Math.max(
          0,
          (s.effectiveFeeByPlayer[p.id] ?? s.effectiveFeePerPlayer) -
            (s.paidByPlayer[p.id] || 0),
        ),
      ),
    }))
    .filter((o) => o.owed > 0);
  // Undisbursed pass-through (fee-relief money still owed out to families) is
  // NOT club money: each earmarked fundraiser rolls as its OWN income entry —
  // SAME id, so the unpaid feeRelief payout rows that survive the roll keep
  // their sourceIncomeId links, and next fall the coach still owes exactly
  // the right families exactly the right amounts. Only the rest of the
  // balance carries as club cash, so the new year's books still sum to the
  // old balanceNow while the carryover-discount prompt never sees
  // held-for-families money.
  const passThrough = passThroughSummary(finances);
  const passThroughCarry = passThrough.fundraisers
    .filter((f) => f.undisbursed > 0)
    .map((f) => {
      const src = (finances.incomes || []).find((i) => i?.id === f.id);
      return {
        id: f.id,
        date,
        label: f.label,
        amount: f.undisbursed,
        earmark: "familyPayout" as const,
        ...(src?.category ? { category: src.category } : {}),
      };
    });
  const cashCarry = round2(balance - passThrough.undisbursed);
  const carryId = genId(`carry-${date}`);
  const incomes = [
    ...(cashCarry > 0
      ? [
          {
            id: carryId,
            date,
            label: `Carried over (${yearLabel})`,
            amount: cashCarry,
          },
        ]
      : []),
    ...passThroughCarry,
    ...pledgedIncomes,
  ];
  const expenses =
    cashCarry < 0
      ? [
          {
            id: carryId,
            date,
            label: `Debt carried over (${yearLabel})`,
            amount: Math.abs(cashCarry),
          },
        ]
      : [];
  // Snapshot the OUTGOING year's budget plan onto the archive row before the
  // draft replaces it (or before the kept plan is edited for the new year):
  // the plan's total plus per-category planned-vs-spent. Skipped when the
  // closed year never had a plan, keeping those archive rows byte-identical
  // to the pre-snapshot shape.
  const planSnapshot =
    (finances.budgetItems || []).length > 0
      ? {
          budgetPlanned: budgetTotal(finances),
          budgetCategories: budgetByCategory(finances),
        }
      : {};
  const {
    nextClubFee: _promoted,
    nextDepositAmount: _promotedDeposit,
    nextDepositDueDate: _promotedDepositDueDate,
    nextExternalOrgFee: _promotedOrgFee,
    nextBudgetItems: _consumedDraft,
    feeExemptIds: _cleared,
    feeAdjustments: _clearedAdj,
    sponsorships: _rolled,
    reimbursements: _allReimb,
    reconciliations: _clearedRec,
    ...rest
  } = finances;
  return {
    ...rest,
    clubFee:
      finances.nextClubFee != null ? finances.nextClubFee : finances.clubFee,
    depositAmount:
      finances.nextDepositAmount != null
        ? finances.nextDepositAmount
        : finances.depositAmount,
    depositDueDate: finances.nextDepositDueDate || finances.depositDueDate,
    // Staged org fee promotes; without one the standing externalOrgFee (in
    // `rest`) survives the roll exactly as before. The consumed key vanishes
    // → withFinanceKeyDeletes deletes it server-side, like its siblings.
    ...(finances.nextExternalOrgFee != null
      ? { externalOrgFee: finances.nextExternalOrgFee }
      : {}),

    // A non-empty next-season draft is consumed and becomes the new year's
    // working budget; without one the outgoing budget (in `rest`) survives
    // as the new season's reference — exactly the old behavior.
    ...(draftBudget.length > 0 ? { budgetItems: draftBudget } : {}),
    payments: [],
    incomes,
    expenses,
    ...(keptReimbursements.length
      ? { reimbursements: keptReimbursements }
      : {}),
    pastSeasons: [
      ...(finances.pastSeasons || []),
      {
        season: yearLabel,
        collected: s.collected,
        otherIncome: s.otherIncome,
        spent: s.spent,
        closingBalance: balance,
        ...(outstanding.length > 0 ? { outstanding } : {}),
        ...planSnapshot,
      },
    ],
  };
};
