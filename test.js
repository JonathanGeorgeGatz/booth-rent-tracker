// 28 checks that go hunting. Run: node test.js [engine_file]   (default ./engine.js)
// The checks never change to make the code pass; when a check fails, the code changes.
const path = process.argv[2] || "./engine.js";
const E = require(path.startsWith(".") || path.startsWith("/") ? path : "./" + path);
const { computeBook, parseCents, parseDate, fmtMoney, addMonthsClamped, fmtDate } = E;

let n = 0, fails = 0;
function check(name, got, want) {
  n++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.log(`FAIL ${String(n).padStart(2)}  ${name}\n      got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`); }
  else console.log(`ok   ${String(n).padStart(2)}  ${name}`);
}
const R = (over = {}) => Object.assign({ id: "T-1", name: "Test Renter", chair: "Chair 9", cadence: "weekly", rate: "150.00", start: "2026-01-05", graceDays: 3, lateFee: "20.00" }, over);
const book = (renters, payments, chairs = 1) => computeBook({ chairs, renters, payments });

// --- money parsing: read exactly or refuse ---
check("reads plain dollars", parseCents("185"), 18500);
check("reads $1,850.25", parseCents("$1,850.25"), 185025);
check("reads one decimal as tens of cents", parseCents("185.5"), 18550);
check("refuses 185.5.0", parseCents("185.5.0"), null);
check("refuses 'about 150'", parseCents("about 150"), null);

// --- calendar: real dates only ---
check("refuses February 30th", parseDate("2026-02-30"), null);
check("refuses November 31st", parseDate("2026-11-31"), null);
check("accepts February 28th", typeof parseDate("2026-02-28"), "number");

// --- month stepping is day-clamped (the one that bites) ---
check("Jan 31 + 1 month lands on Feb 28, never March 3",
  fmtDate(addMonthsClamped(parseDate("2026-01-31"), 1)), "2026-02-28");
check("Jan 31 + 2 months lands back on Mar 31",
  fmtDate(addMonthsClamped(parseDate("2026-01-31"), 2)), "2026-03-31");
{ // a monthly renter who starts on the 31st owes a February period
  const out = book([R({ cadence: "monthly", start: "2026-01-31", rate: "800.00" })],
    [{ id: "P-1", date: "2026-03-01", renter: "T-1", amount: "800.00", method: "check" }]);
  check("monthly renter starting Jan 31 owes Feb rent (2 periods due by Mar 1)",
    out.rows[0].periodsDue, 2);
}

// --- schedules ---
{ const out = book([R({ start: "2026-03-02" })], [{ id: "P-1", date: "2026-10-30", renter: "T-1", amount: "1.00", method: "cash" }]);
  check("weekly: Mar 2 start owes 35 periods by Oct 30", out.rows[0].periodsDue, 35); }

// --- FIFO and partial money ---
{ const out = book([R({ graceDays: 0 })], [{ id: "P-1", date: "2026-01-05", renter: "T-1", amount: "100.00", method: "cash" }]);
  check("a $100 payment on a $150 week leaves $50 owed", out.rows[0].balance, 5000);
  check("partial money stays counted (due = covered + balance)",
    out.rows[0].periodsDue * 15000 === (out.rows[0].paidTotal - out.rows[0].credit) + out.rows[0].balance, true); }

// --- credit and PAID AHEAD ---
{ const out = book([R()], [{ id: "P-1", date: "2026-01-05", renter: "T-1", amount: "300.00", method: "cash" }]);
  check("overpay becomes credit, verdict PAID AHEAD", [out.rows[0].credit, out.rows[0].verdict], [15000, "PAID AHEAD"]); }
{ const out = book([R()], [{ id: "P-1", date: "2026-01-05", renter: "T-1", amount: "200.00", method: "cash" }]);
  check("credit under one period: CURRENT, with the shortfall coming due",
    [out.rows[0].verdict, out.rows[0].comingDue], ["CURRENT", 10000]); }

// --- grace, late, behind ---
{ const out = book([R()], [{ id: "P-1", date: "2026-01-12", renter: "T-1", amount: "150.00", method: "cash" }]);
  // Jan 5 covered by the Jan 12 payment; Jan 12 period unpaid; asOf Jan 12 = inside grace
  check("one unpaid period inside grace reads DUE", out.rows[0].verdict, "DUE"); }
{ const out = book([R()], [
    { id: "P-1", date: "2026-01-05", renter: "T-1", amount: "150.00", method: "cash" },
    { id: "P-2", date: "2026-01-16", renter: "T-1", amount: "1.00", method: "cash" }]);
  // Jan 12 period $149 short, asOf Jan 16 = 4 days past due, grace 3
  check("one unpaid period past grace reads LATE", out.rows[0].verdict, "LATE"); }
{ const out = book([R()], [{ id: "P-1", date: "2026-01-19", renter: "T-1", amount: "1.00", method: "cash" }]);
  check("two or more unpaid periods read BEHIND", out.rows[0].verdict, "BEHIND"); }

// --- late fees come from the agreement, nowhere else ---
{ const out = book([R({ lateFee: "" })], [{ id: "P-1", date: "2026-01-19", renter: "T-1", amount: "1.00", method: "cash" }]);
  check("no fee named in the agreement means no fee charged", out.rows[0].fees, 0); }
{ const out = book([R()], [{ id: "P-1", date: "2026-01-19", renter: "T-1", amount: "1.00", method: "cash" }]);
  check("$20 fee, once per late period (two late = $40)", out.rows[0].fees, 4000); }

// --- ended agreements ---
{ const out = book([R({ end: "2026-01-20" })], [
    { id: "P-1", date: "2026-01-05", renter: "T-1", amount: "150.00", method: "cash" },
    { id: "P-2", date: "2026-01-12", renter: "T-1", amount: "150.00", method: "cash" },
    { id: "P-3", date: "2026-01-19", renter: "T-1", amount: "150.00", method: "cash" }]);
  check("no periods owed after the end date", out.rows[0].periodsDue, 3); }
{ const out = book([R({ end: "2026-01-20" })], [
    { id: "P-1", date: "2026-01-05", renter: "T-1", amount: "150.00", method: "cash" },
    { id: "P-2", date: "2026-01-12", renter: "T-1", amount: "150.00", method: "cash" }]);
  check("a renter who left still owes the unpaid last week", out.rows[0].balance, 15000); }

// --- refusals, by name ---
{ const out = book([R()], [{ id: "P-1", date: "2026-01-05", renter: "NOBODY", amount: "150.00", method: "cash" }]);
  check("payment naming no renter is refused, not guessed", [out.refused.length, out.refused[0].field], [1, "renter"]); }
{ const out = book([R()], [
    { id: "P-1", date: "2026-01-05", renter: "T-1", amount: "150.00", method: "cash" },
    { id: "P-1", date: "2026-01-12", renter: "T-1", amount: "150.00", method: "cash" }]);
  check("duplicate payment id is refused", out.refused.length, 1); }

// --- asOf and the board ---
{ const out = book([R()], [{ id: "P-1", date: "2026-02-14", renter: "T-1", amount: "150.00", method: "cash" }]);
  check("asOf is the newest valid date in the book", out.asOf, "2026-02-14"); }
{ const out = book([
    R({ id: "T-1", name: "A Late", start: "2026-01-14" }),
    R({ id: "T-2", name: "B Behind", start: "2026-01-05" })], [
    { id: "P-3", date: "2026-01-19", renter: "T-2", amount: "1.00", method: "cash" }], 2);
  check("board puts BEHIND above LATE", out.rows.map(r => r.verdict), ["BEHIND", "LATE"]); }

// --- the whole sample book conserves ---
{ const sample = require("./sample.json");
  const out = computeBook(sample);
  check("sample book: every dollar accounted for (self-check)", out.selfCheck, true);
  check("sample book: owed = outstanding rent + late fees",
    out.totals.owedWithFees === out.totals.outstandingRent + out.totals.lateFees, true); }

console.log(`\n${n - fails}/${n} checks passed${fails ? " — " + fails + " FAILED" : ""}`);
process.exit(fails ? 1 : 0);
