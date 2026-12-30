/* Booth Rent Book engine - FIRST VERSION (kept for the build-along pack: one of its own checks fails).
   Rules (the contract, written before the code):
   - Money is integer cents. Anything the parser can't read exactly is REFUSED by name, never guessed.
   - Every date must survive a round trip through a real calendar (no February 30th, no 11/31).
   - A weekly agreement comes due every seven days from its start date.
   - A monthly agreement comes due on the start date's day each month, clamped to the month's end
     (a renter who starts on the 31st owes rent on Feb 28 in a common year, never on March 3).
   - A payment pays the renter's OLDEST unpaid period first; partial money stays counted;
     money beyond every due period is credit toward the next period.
   - A period is owed once its due date is on or before asOf. asOf = the newest valid date in the book.
   - Late = a due period not fully covered, with asOf past dueDate + that renter's own grace days.
   - A late fee is charged only when THAT renter's agreement names one: flat, once per late period.
   - One verdict per renter, worst first: BEHIND (2+ unpaid periods) > LATE (1 unpaid past grace)
     > DUE (owed or coming due inside grace/next 7 days, not yet covered) > PAID AHEAD (credit covers
     the next period) > CURRENT.
*/
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RentEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DAY = 86400000;

  function pad(n) { return (n < 10 ? "0" : "") + n; }

  // Real-calendar date check: the string must round-trip exactly.
  function parseDate(s) {
    if (typeof s !== "string") return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return dt.getTime();
  }
  function fmtDate(t) {
    var d = new Date(t);
    return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
  }

  // Money: integer cents, or refuse. Accepts "185", "185.00", "$1,850.25", "185.5" (=185.50).
  function parseCents(v) {
    if (typeof v === "number") {
      if (!isFinite(v) || Math.floor(v) !== v) return null; // numbers must already be integer cents
      return v;
    }
    if (typeof v !== "string") return null;
    var s = v.trim().replace(/^\$/, "").replace(/,/g, "");
    var m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
    if (!m) return null;
    var cents = +m[1] * 100;
    if (m[2]) cents += m[2].length === 1 ? +m[2] * 10 : +m[2];
    return cents;
  }

  function daysInMonth(y, mo) { return new Date(Date.UTC(y, mo + 1, 0)).getUTCDate(); }

  // Month stepping, first version: hand the month arithmetic to Date and trust it.
  // (Date.UTC(y, mo + k, 31) rolls January 31 + 1 month into March 3 - a month overflows
  // instead of clamping, so a renter who starts on the 31st never owes February at all.)
  function addMonthsClamped(startT, k) {
    var d = new Date(startT);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, d.getUTCDate());
  }

  // Due dates for one renter, up to (and including) `until`.
  function dueDates(renter, until) {
    var out = [], t, k = 0;
    var endT = renter._end != null ? renter._end : Infinity;
    if (renter.cadence === "weekly") {
      for (t = renter._start; t <= until && t <= endT; t += 7 * DAY) out.push(t);
    } else {
      for (k = 0; ; k++) {
        t = addMonthsClamped(renter._start, k);
        if (t > until || t > endT) break;
        out.push(t);
      }
    }
    return out;
  }

  function computeBook(data) {
    var refused = [];
    var renters = [];
    var seen = {};
    (data.renters || []).forEach(function (r, i) {
      var where = "renters row " + (i + 1) + (r && r.name ? " (" + r.name + ")" : "");
      var start = parseDate(r.start);
      if (start == null) { refused.push({ where: where, field: "start", value: String(r.start), reason: "not a real calendar date" }); return; }
      var end = null;
      if (r.end != null && r.end !== "") {
        end = parseDate(r.end);
        if (end == null) { refused.push({ where: where, field: "end", value: String(r.end), reason: "not a real calendar date" }); return; }
      }
      var rate = parseCents(r.rate);
      if (rate == null || rate <= 0) { refused.push({ where: where, field: "rate", value: String(r.rate), reason: "not money the page can read" }); return; }
      var fee = r.lateFee == null || r.lateFee === "" ? 0 : parseCents(r.lateFee);
      if (fee == null || fee < 0) { refused.push({ where: where, field: "lateFee", value: String(r.lateFee), reason: "not money the page can read" }); return; }
      var grace = r.graceDays == null || r.graceDays === "" ? 0 : +r.graceDays;
      if (!isFinite(grace) || grace < 0 || Math.floor(grace) !== grace) { refused.push({ where: where, field: "graceDays", value: String(r.graceDays), reason: "not a whole number of days" }); return; }
      if (r.cadence !== "weekly" && r.cadence !== "monthly") { refused.push({ where: where, field: "cadence", value: String(r.cadence), reason: "must be weekly or monthly" }); return; }
      if (seen[r.id]) { refused.push({ where: where, field: "id", value: String(r.id), reason: "duplicate renter id" }); return; }
      seen[r.id] = true;
      renters.push({ id: r.id, name: r.name, chair: r.chair, cadence: r.cadence, _start: start, _end: end, rate: rate, lateFee: fee, graceDays: grace });
    });

    var payments = [];
    var pseen = {};
    (data.payments || []).forEach(function (p, i) {
      var where = "payments row " + (i + 1) + (p && p.id ? " (" + p.id + ")" : "");
      var t = parseDate(p.date);
      if (t == null) { refused.push({ where: where, field: "date", value: String(p.date), reason: "not a real calendar date" }); return; }
      var amt = parseCents(p.amount);
      if (amt == null || amt <= 0) { refused.push({ where: where, field: "amount", value: String(p.amount), reason: "not money the page can read" }); return; }
      if (!renters.some(function (r) { return r.id === p.renter; })) { refused.push({ where: where, field: "renter", value: String(p.renter), reason: "no renter with this id" }); return; }
      if (pseen[p.id]) { refused.push({ where: where, field: "id", value: String(p.id), reason: "duplicate payment id" }); return; }
      pseen[p.id] = true;
      payments.push({ id: p.id, _t: t, renter: p.renter, amount: amt, method: p.method || "", note: p.note || "" });
    });

    // asOf = newest valid date anywhere in the book.
    var asOf = -Infinity;
    payments.forEach(function (p) { if (p._t > asOf) asOf = p._t; });
    renters.forEach(function (r) {
      if (r._start > asOf) asOf = r._start;
      if (r._end != null && r._end > asOf) asOf = r._end;
    });
    if (asOf === -Infinity) asOf = null;

    var rows = [];
    var totals = { outstandingRent: 0, lateFees: 0, owedWithFees: 0, collectedThisMonth: 0, credit: 0, comingDueWeek: 0 };
    var monthKey = asOf == null ? null : fmtDate(asOf).slice(0, 7);

    renters.forEach(function (r) {
      var due = asOf == null ? [] : dueDates(r, asOf);
      var mine = payments.filter(function (p) { return p.renter === r.id; })
        .sort(function (a, b) { return a._t - b._t || (a.id < b.id ? -1 : 1); });
      var paidTotal = mine.reduce(function (s, p) { return s + p.amount; }, 0);

      // FIFO cover
      var pool = paidTotal;
      var periods = due.map(function (t) {
        var covered = Math.min(pool, r.rate); pool -= covered;
        return { due: t, owed: r.rate - covered, covered: covered };
      });
      var credit = pool; // money past every due period
      var unpaid = periods.filter(function (p) { return p.owed > 0; });
      var balance = unpaid.reduce(function (s, p) { return s + p.owed; }, 0);

      // late periods: unpaid and past grace at asOf
      var late = unpaid.filter(function (p) { return asOf > p.due + r.graceDays * DAY; });
      var fees = late.length * r.lateFee;

      var verdict, detail = "";
      var nextDue = null;
      if (asOf != null && r._end == null) {
        var nd = r.cadence === "weekly" ? due.length ? due[due.length - 1] + 7 * DAY : r._start
          : addMonthsClamped(r._start, due.length);
        nextDue = nd;
      }
      // "Coming due" is information, never an accusation: a renter with nothing owed is CURRENT.
      var comingDue = nextDue != null && nextDue <= asOf + 7 * DAY && credit < r.rate ? r.rate - credit : 0;
      if (unpaid.length >= 2) { verdict = "BEHIND"; detail = unpaid.length + " periods unpaid"; }
      else if (late.length === 1) { verdict = "LATE"; detail = Math.floor((asOf - late[0].due) / DAY) + " days past due"; }
      else if (unpaid.length === 1) { verdict = "DUE"; detail = "due " + fmtDate(unpaid[0].due) + ", inside grace"; }
      else if (nextDue != null && credit >= r.rate) { verdict = "PAID AHEAD"; detail = "credit covers " + fmtDate(nextDue); }
      else { verdict = "CURRENT"; detail = "paid through " + (due.length ? fmtDate(due[due.length - 1]) : "start"); }
      if (r._end != null && unpaid.length === 0) { verdict = "CURRENT"; detail = "agreement ended " + fmtDate(r._end) + ", settled"; }

      var daysQuiet = mine.length ? Math.floor((asOf - mine[mine.length - 1]._t) / DAY) : (asOf != null ? Math.floor((asOf - r._start) / DAY) : 0);
      var collectedThisMonth = mine.reduce(function (s, p) { return s + (fmtDate(p._t).slice(0, 7) === monthKey ? p.amount : 0); }, 0);

      totals.outstandingRent += balance;
      totals.lateFees += fees;
      totals.collectedThisMonth += collectedThisMonth;
      totals.credit += credit;
      totals.comingDueWeek += comingDue;

      rows.push({
        id: r.id, name: r.name, chair: r.chair, cadence: r.cadence, rate: r.rate,
        start: fmtDate(r._start), end: r._end != null ? fmtDate(r._end) : null,
        graceDays: r.graceDays, lateFee: r.lateFee,
        periodsDue: due.length, paidTotal: paidTotal, balance: balance, credit: credit,
        unpaid: unpaid.map(function (p) { return { due: fmtDate(p.due), owed: p.owed }; }),
        latePeriods: late.length, fees: fees, owedWithFees: balance + fees,
        verdict: verdict, detail: detail, daysQuiet: daysQuiet,
        nextDue: nextDue != null ? fmtDate(nextDue) : null, comingDue: comingDue,
        lastPayment: mine.length ? fmtDate(mine[mine.length - 1]._t) : null,
        collectedThisMonth: collectedThisMonth,
        ended: r._end != null
      });
    });

    totals.owedWithFees = totals.outstandingRent + totals.lateFees;

    var ORDER = { BEHIND: 0, LATE: 1, DUE: 2, CURRENT: 3, "PAID AHEAD": 4 };
    rows.sort(function (a, b) {
      return ORDER[a.verdict] - ORDER[b.verdict] || b.owedWithFees - a.owedWithFees || (a.name < b.name ? -1 : 1);
    });

    // self-check: conservation per renter — paid = covered + credit, due = covered + balance
    var selfCheck = rows.every(function (row) {
      var covered = row.paidTotal - row.credit;
      var dueTotal = row.periodsDue * row.rate;
      return covered >= 0 && dueTotal === covered + row.balance;
    });

    return {
      asOf: asOf == null ? null : fmtDate(asOf),
      rows: rows, refused: refused, totals: totals, selfCheck: selfCheck,
      chairs: data.chairs || null,
      chairsFilled: rows.filter(function (r) { return !r.ended; }).length
    };
  }

  function fmtMoney(c) {
    var neg = c < 0 ? "-" : ""; c = Math.abs(c);
    return neg + "$" + Math.floor(c / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + pad(c % 100);
  }

  return { computeBook: computeBook, parseCents: parseCents, parseDate: parseDate, fmtMoney: fmtMoney, addMonthsClamped: addMonthsClamped, fmtDate: fmtDate };
});
