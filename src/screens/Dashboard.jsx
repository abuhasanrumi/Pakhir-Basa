import { collection, doc, serverTimestamp, writeBatch } from "firebase/firestore";
import { CalendarCheck, ChevronRight, Lock, Pencil, CircleDollarSign, ClipboardCheck, HandCoins, Moon, Plus, ShoppingBasket, Soup, Store, Sun, Wallet } from "lucide-react";
import { useMemo, useState } from "react";
import { trackEvent } from "../analytics";
import { DateInput } from "../components/DateInput.jsx";
import { Metric } from "../components/Metric.jsx";
import { Sheet } from "../components/Sheet.jsx";
import { db } from "../firebase";
import { buildCycleSnapshot, getMealEntryRate, getMealRateMode, splitMeal, taka } from "../lib/calculations";
import { addDays, formatDisplayDate, formatTk, today } from "../lib/format";
import { cutoffsOf, dayPlan, formatCutoff, headcount, isLocked, planFor } from "../lib/mealPlans";
import { buildMemberMealStats, groupMealsByDate } from "../lib/meals";
import { savePlan } from "./MealPlan.jsx";

export function Dashboard({ activeMembers, currentCycle, dailyMeals = [], expenses, isAdmin, isCalculatedMonth, ledger, mealEntries, member, members, onAdd, onOpenView, openMealSession, pendingCount, plans = [], setActiveView, setCurrentCycle, setMobileSidebarOpen, setSelectedHistoryCycleId, setMessage, totals, deposits, messCash, settings }) {
  const [confirmClose, setConfirmClose] = useState(false);
  const [closeDate, setCloseDate] = useState(today());
  const [closePhrase, setClosePhrase] = useState("");
  const [isClosing, setIsClosing] = useState(false);
  const [selectedDate, setSelectedDate] = useState(today());
  const approvedMeals = mealEntries.filter((entry) => entry.status === "approved");
  const memberMealStats = useMemo(() => buildMemberMealStats({ members: activeMembers, mealEntries: approvedMeals, settings, activeRate: totals.mealRate }), [activeMembers, approvedMeals, settings, totals.mealRate]);
  const mealsByDate = useMemo(() => groupMealsByDate(approvedMeals), [approvedMeals]);
  const myLedger = member ? ledger[member.id] : null;
  const myMealStats = member ? memberMealStats[member.id] : null;
  const myBalance = Number(myLedger?.balance || 0);
  const mealMerchantPaid = taka(
    expenses
      .filter((expense) => expense.status === "approved" && expense.category === "meal" && expense.payerId === "mess_cash")
      .reduce((sum, expense) => sum + Number(expense.amount || 0), 0),
  );
  const mealPaymentGap = taka(Number(totals.meals || 0) - mealMerchantPaid);
  const mealCostToPay = Math.max(0, mealPaymentGap);
  const mealPaymentDetail =
    mealPaymentGap < 0
      ? `Total ${formatTk(totals.meals)} · already paid ${formatTk(mealMerchantPaid)} · ${formatTk(Math.abs(mealPaymentGap))} extra`
      : `Total ${formatTk(totals.meals)} · already paid ${formatTk(mealMerchantPaid)}`;

  // Firestore rejects undefined values; old entries can be missing optional fields.
  function withoutUndefined(value) {
    if (Array.isArray(value)) return value.map(withoutUndefined);
    if (value && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, withoutUndefined(item)]));
    }
    return value;
  }

  // Default last day: the end of the month this cycle started in, or today if that hasn't come yet.
  function defaultCloseDate() {
    const start = currentCycle?.startDate || today();
    const first = new Date(`${start.slice(0, 7)}-01T00:00:00`);
    const monthEnd = addDays(`${start.slice(0, 7)}-01`, new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate() - 1);
    return monthEnd < today() ? monthEnd : today();
  }

  // Everything dated after the last day moves to the next month instead of being closed.
  const laterMeals = dailyMeals.filter((day) => day.date > closeDate);
  const laterMoney = [...expenses, ...deposits].filter((item) => item.date > closeDate);
  const nextStart = addDays(closeDate, 1);
  const nextName = new Date(`${nextStart}T00:00:00`).toLocaleString("en", { month: "long", year: "numeric" });
  const startsNextMonth = closeDate < today() || laterMeals.length > 0 || laterMoney.length > 0;
  const closeDateError = !closeDate
    ? "Pick the last day."
    : currentCycle?.startDate && closeDate < currentCycle.startDate
      ? `The month started on ${formatDisplayDate(currentCycle.startDate)}.`
      : closeDate > today()
        ? "The last day can’t be in the future."
        : "";

  async function closeCycle() {
    if (closeDateError || isClosing) return;
    setIsClosing(true);
    try {
      const keep = (item) => !item.date || item.date <= closeDate;
      const snapshot = buildCycleSnapshot({
        members: activeMembers,
        mealEntries: mealEntries.filter(keep),
        // Keep every expense in the closed month's record; merchant payments have no split, so
        // they never change anyone's balance.
        expenses: expenses.filter(keep),
        deposits: deposits.filter(keep),
        settings,
      });

      const batch = writeBatch(db);
      batch.update(doc(db, "cycles", currentCycle.id), {
        status: "closed",
        endDate: closeDate,
        closedAt: serverTimestamp(),
        snapshot: withoutUndefined(snapshot),
        updatedAt: serverTimestamp(),
      });

      let nextCycle = null;
      if (startsNextMonth) {
        const nextRef = doc(collection(db, "cycles"));
        nextCycle = {
          messId: currentCycle.messId,
          name: nextName,
          status: "open",
          startDate: nextStart,
          mealRateMode: currentCycle.mealRateMode || getMealRateMode(settings),
          mealRate: Number(currentCycle.mealRate ?? settings.mealRate) || 70,
          memberIds: currentCycle.memberIds || activeMembers.map((person) => person.id),
          createdBy: member.id,
        };
        batch.set(nextRef, { ...nextCycle, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        nextCycle = { id: nextRef.id, ...nextCycle };
        laterMeals.forEach((day) => batch.update(doc(db, "dailyMeals", day.id), { cycleId: nextRef.id, updatedAt: serverTimestamp() }));
        expenses.filter((item) => !keep(item)).forEach((item) => batch.update(doc(db, "expenses", item.id), { cycleId: nextRef.id, updatedAt: serverTimestamp() }));
        deposits.filter((item) => !keep(item)).forEach((item) => batch.update(doc(db, "deposits", item.id), { cycleId: nextRef.id, updatedAt: serverTimestamp() }));
      }
      await batch.commit();

      setConfirmClose(false);
      setMobileSidebarOpen(false);
      if (nextCycle) {
        setCurrentCycle(nextCycle);
        setActiveView("dashboard");
        setMessage(`${currentCycle.name || "Month"} closed on ${formatDisplayDate(closeDate)}. ${nextName} started on ${formatDisplayDate(nextStart)}${laterMeals.length || laterMoney.length ? " with the meals and money after that day" : ""}.`);
      } else {
        setActiveView("history");
        setSelectedHistoryCycleId(currentCycle.id);
        setCurrentCycle(null);
        setMessage("Month closed. You can start the next one whenever you’re ready.");
      }
      trackEvent("cycle_closed", {
        meal_rate_mode: getMealRateMode(settings),
        member_count: activeMembers.length,
        meal_count: totals.boxes,
        pending_count: pendingCount,
        moved_days: laterMeals.length,
        moved_money: laterMoney.length,
        started_next: Boolean(nextCycle),
      });
    } catch (error) {
      console.error("Close month failed", error);
      setMessage(error.code === "permission-denied" ? "Only an admin can close the month." : `Couldn’t close the month: ${error.message}`);
    } finally {
      setIsClosing(false);
    }
  }

  return (
    <div className="stack">
      {member ? (
        <section className="personal-metrics" aria-label="Your meal and balance summary">
          <article className="personal-metric">
            <CalendarCheck size={22} />
            <div>
              <span>My meals</span>
              <strong>{Number(myMealStats?.meals || 0).toFixed(1)} meals</strong>
              <small>This month so far</small>
            </div>
          </article>
          <article className={myBalance < 0 ? "personal-metric due" : "personal-metric credit"}>
            <Wallet size={22} />
            <div>
              <span>My balance</span>
              <strong>{formatTk(Math.abs(myBalance))}</strong>
              <small>{myBalance < 0 ? "You need to pay" : "You have balance"}</small>
            </div>
          </article>
        </section>
      ) : null}

      <TodayCard currentCycle={currentCycle} mealEntries={mealEntries} member={member} members={activeMembers} onOpenSession={openMealSession} plans={plans} setMessage={setMessage} settings={settings} />

      {isAdmin && pendingCount > 0 ? (
        <button
          className="pending-banner"
          type="button"
          onClick={() => onOpenView(deposits.some((item) => item.status === "pending") || expenses.some((item) => item.status === "pending") ? "money" : "meals")}
        >
          <ClipboardCheck size={20} />
          <div>
            <strong>{pendingCount} waiting for your approval</strong>
            <span>Tap to review meals, deposits or payments.</span>
          </div>
          <ChevronRight size={18} />
        </button>
      ) : null}

      <div className="dashboard-section-title">
        <span>Mess summary</span>
      </div>

      <section className="metrics">
        <Metric
          label="Mess Cash"
          value={formatTk(messCash)}
          detail="Money currently in hand"
          icon={Wallet}
        />
        {isCalculatedMonth ? (
          <Metric
            label="Bazaar"
            value={formatTk(totals.bazaar)}
            detail="Food and grocery spending"
            icon={Soup}
          />
        ) : null}
        <Metric
          label="Total Mess Meals"
          value={`${totals.boxes} meals`}
          detail="Total ordered meals"
          icon={CalendarCheck}
        />
        <Metric
          label="Meal Rate"
          value={formatTk(totals.mealRate)}
          detail={getMealRateMode(settings) === "calculated" ? "Bazaar cost divided by meals" : "Rate used for saved meals"}
          icon={CircleDollarSign}
        />
        <Metric
          label="Meal Cost To Pay"
          value={formatTk(mealCostToPay)}
          detail={mealPaymentDetail}
          icon={CircleDollarSign}
        />
      </section>

      <section className="toolbar-band quick-actions" aria-label="Quick actions">
        <button className="primary" onClick={() => onAdd("deposit")}>
          <HandCoins size={18} /> Add deposit
        </button>
        {isCalculatedMonth ? (
          <button className="secondary" onClick={() => onAdd("bazaar")}>
            <ShoppingBasket size={18} /> Add bazaar
          </button>
        ) : null}
        <button className="secondary" onClick={() => onAdd("merchant")}>
          <Store size={18} /> Pay merchant
        </button>
        <button className="secondary" onClick={() => onOpenView("money")}>
          <Wallet size={18} /> Meal fund
        </button>
      </section>

      <MemberSummaryTable isCalculatedMonth={isCalculatedMonth || Object.values(ledger).some((row) => row.expenseCost > 0 || row.paidForMess > 0)} ledger={ledger} members={members} mealStats={memberMealStats} />
      <MealCalendar activeMembers={activeMembers} mealsByDate={mealsByDate} onOpenSession={isAdmin ? openMealSession : null} selectedDate={selectedDate} setSelectedDate={setSelectedDate} settings={settings} activeRate={totals.mealRate} />
      {isAdmin ? (
        <section className="admin-danger-zone">
          <div>
            <span className="eyebrow">Careful action</span>
            <h2>Close this month</h2>
            <p>This locks the month and saves the final balances for everyone.</p>
          </div>
          <button className="danger close-cycle-button" onClick={() => {
            setCloseDate(defaultCloseDate());
            setClosePhrase("");
            setConfirmClose(true);
            trackEvent("close_cycle_modal_opened", { meal_rate_mode: getMealRateMode(settings), pending_count: pendingCount });
          }}>
            Close month
          </button>
        </section>
      ) : null}
      {confirmClose ? (
        <Sheet title="Close this month" onClose={() => setConfirmClose(false)}>
          <div className="close-month">
            <label className="money-form__date">
              <span className="field-label">Last day of {currentCycle?.name || "this month"}</span>
              <DateInput label="Last day" showToday value={closeDate} onChange={setCloseDate} />
            </label>

            {closeDateError ? (
              <div className="meal-form-error">{closeDateError}</div>
            ) : (
              <ul className="close-month__summary">
                <li>
                  <Lock size={16} />
                  <span>
                    Meals, deposits and expenses up to <b>{formatDisplayDate(closeDate)}</b> are locked into {currentCycle?.name || "this month"}’s final report.
                  </span>
                </li>
                {startsNextMonth ? (
                  <li>
                    <CalendarCheck size={16} />
                    <span>
                      <b>{nextName}</b> starts on {formatDisplayDate(nextStart)} with the same people and meal rate
                      {laterMeals.length || laterMoney.length
                        ? `. ${[laterMeals.length ? `${laterMeals.length} meal ${laterMeals.length === 1 ? "day" : "days"}` : "", laterMoney.length ? `${laterMoney.length} money ${laterMoney.length === 1 ? "entry" : "entries"}` : ""].filter(Boolean).join(" and ")} after that day move there as they are.`
                        : "."}
                    </span>
                  </li>
                ) : (
                  <li>
                    <CalendarCheck size={16} />
                    <span>You can start the next month whenever you’re ready.</span>
                  </li>
                )}
              </ul>
            )}

            <label className="confirm-modal__phrase">
              <span>
                Type <strong>close month</strong> to continue
              </span>
              <input value={closePhrase} onChange={(event) => setClosePhrase(event.target.value)} />
            </label>

            <button className="danger money-form__submit" disabled={Boolean(closeDateError) || closePhrase.trim().toLowerCase() !== "close month" || isClosing} type="button" onClick={closeCycle}>
              <Lock size={18} /> {isClosing ? "Closing…" : `Close on ${formatDisplayDate(closeDate)}`}
            </button>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}

export function MemberSummaryTable({ isCalculatedMonth, ledger, mealStats, members }) {
  const rows = members.filter((member) => member.active).map((member) => ledger[member.id]).filter(Boolean);
  const summary = rows.reduce(
    (acc, row) => {
      acc.totalDeposits += Number(row.deposits || 0);
      acc.totalMealShare += Number(row.mealCost || 0);
      acc.totalExpenseShare += Number(row.expenseCost || 0);
      acc.netBalance += Number(row.balance || 0);
      if (row.balance >= 0) acc.inCredit += 1;
      else acc.inDebt += 1;
      return acc;
    },
    { totalDeposits: 0, totalMealShare: 0, totalExpenseShare: 0, netBalance: 0, inCredit: 0, inDebt: 0 },
  );

  const totalMeals = rows.reduce((acc, row) => acc + Number(mealStats[row.memberId]?.meals || 0), 0);
  return (
    <section className="panel member-summary">
      <div className="section-heading member-summary__heading">
        <div>
          <span className="eyebrow">Everyone’s balance</span>
          <h2>Member summary</h2>
          <p>Meals, deposits, costs, and balance for each person.</p>
        </div>
        <div className="summary-note">
          <span>{rows.length} people</span>
          <span>{totalMeals.toFixed(1)} total meals</span>
        </div>
      </div>

      <ul className="balance-list" aria-label="Balance for each person">
        {rows.map((row) => (
          <li className="balance-row" key={row.memberId}>
            <span className="balance-row__avatar" aria-hidden="true">{row.name?.[0]?.toUpperCase() || "?"}</span>
            <div className="balance-row__who">
              <strong>{row.name}</strong>
              <span>
                {Number(mealStats[row.memberId]?.meals || 0).toFixed(1)} meals · paid {formatTk(Number(row.deposits || 0) + Number(row.paidForMess || 0))}
              </span>
            </div>
            <div className={row.balance >= 0 ? "balance-row__amount is-credit" : "balance-row__amount is-due"}>
              <strong>{formatTk(Math.abs(row.balance))}</strong>
              <span>{row.balance >= 0 ? "has balance" : "to pay"}</span>
            </div>
          </li>
        ))}
      </ul>

      <div className="table-wrap">
        <table className="summary-table">
          <thead>
            <tr>
              <th>Member</th>
              <th>Meal count</th>
              <th>Deposits</th>
              <th>Meal share</th>
              {isCalculatedMonth ? <th>Shared costs</th> : null}
              <th>Balance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.memberId}>
                <td>
                  <div className="member-cell">
                    <strong>{row.name}</strong>
                    <span>{row.balance >= 0 ? "Has balance" : "Needs to pay"}</span>
                  </div>
                </td>
                <td>{Number(mealStats[row.memberId]?.meals || 0).toFixed(1)}</td>
                <td>
                  {formatTk(row.deposits || 0)}
                  {row.paidForMess > 0 ? <small className="cell-note">+ {formatTk(row.paidForMess)} paid for mess</small> : null}
                </td>
                <td>{formatTk(row.mealCost)}</td>
                {isCalculatedMonth ? <td>{formatTk(row.expenseCost)}</td> : null}
                <td className={row.balance >= 0 ? "positive" : "negative"}>{formatTk(row.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function MealCalendar({ activeMembers, activeRate, mealsByDate, onOpenSession, selectedDate, setSelectedDate, settings }) {
  const [detailDate, setDetailDate] = useState(null);
  const monthStart = new Date(`${selectedDate.slice(0, 7)}-01T00:00:00`);
  const daysInMonth = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
  const leadingDays = monthStart.getDay();
  const cells = [
    ...Array.from({ length: leadingDays }, (_, index) => ({ blank: true, key: `blank-${index}` })),
    ...Array.from({ length: daysInMonth }, (_, index) => {
      const day = String(index + 1).padStart(2, "0");
      const date = `${selectedDate.slice(0, 7)}-${day}`;
      return { date, day, entries: mealsByDate[date] || [] };
    }),
  ];
  const detailEntries = detailDate ? mealsByDate[detailDate] || [] : [];

  function openDateDetails(date) {
    setSelectedDate(date);
    setDetailDate(date);
    trackEvent("meal_calendar_date_opened", {
      has_meals: Boolean(mealsByDate[date]?.length),
      entry_count: mealsByDate[date]?.length || 0,
    });
  }

  return (
    <section className="panel meal-calendar-panel">
      <div className="section-heading">
        <h2>Meal calendar</h2>
        <p>Tap a date to see what happened that day.</p>
      </div>
      <div className="calendar-toolbar">
        <DateInput label="Selected date" value={selectedDate} onChange={setSelectedDate} />
      </div>
      <div className="calendar-grid">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
          <strong key={day}>{day}</strong>
        ))}
        {cells.map((cell) =>
          cell.blank ? (
            <span className="calendar-day blank" key={cell.key} />
          ) : (
            <CalendarDayButton key={cell.date} cell={cell} isSelected={cell.date === selectedDate} onClick={() => openDateDetails(cell.date)} />
          ),
        )}
      </div>
      {detailDate ? (
        <DayDetailsSheet
          activeMembers={activeMembers}
          activeRate={activeRate}
          date={detailDate}
          entries={detailEntries}
          onClose={() => setDetailDate(null)}
          onOpenSession={
            onOpenSession
              ? (session) => {
                  setDetailDate(null);
                  onOpenSession(session, detailDate, null, { edit: true });
                }
              : null
          }
          settings={settings}
        />
      ) : null}
    </section>
  );
}

export function CalendarDayButton({ cell, isSelected, onClick }) {
  const orderedMeals = taka(cell.entries.reduce((sum, entry) => sum + Number(entry.boxCount || 0), 0));
  return (
    <button
      aria-label={`${Number(cell.day)}: ${orderedMeals ? `${orderedMeals} meal${orderedMeals === 1 ? "" : "s"}` : "no meals"}`}
      className={`calendar-day${isSelected ? " selected" : ""}${orderedMeals ? " has-meals" : ""}${cell.date === today() ? " is-today" : ""}`}
      type="button"
      onClick={onClick}
    >
      <span>{Number(cell.day)}</span>
      {orderedMeals ? <b className="calendar-day__count">{Math.round(orderedMeals * 10) / 10}</b> : null}
    </button>
  );
}

function sessionSummary(entries, session) {
  const entry = entries.find((item) => item.session === session);
  if (!entry) return { label: "Not added", detail: "", state: "empty" };
  const count = taka(Number(entry.boxCount || 0));
  const people = entry.eaters?.length || 0;
  return {
    label: `${count} meal${count === 1 ? "" : "s"}`,
    detail: `${people} ${people === 1 ? "person" : "people"}${entry.status === "pending" ? " · pending" : ""}`,
    state: entry.status === "pending" ? "pending" : "done",
  };
}

// At-a-glance status for today's lunch and dinner, with a shortcut to the meal sheet.
function TodayCard({ currentCycle, mealEntries, member, members, onOpenSession, plans, setMessage, settings }) {
  const date = today();
  const todaysEntries = mealEntries.filter((entry) => entry.date === date);
  const lunch = sessionSummary(todaysEntries, "lunch");
  const dinner = sessionSummary(todaysEntries, "dinner");
  const planned = { lunch: headcount(plans, members, date, "lunch"), dinner: headcount(plans, members, date, "dinner") };
  const myPlan = dayPlan(planFor(plans, member.id), date);
  const isInMonth = members.some((person) => person.id === member.id);

  async function toggleMine(session) {
    if (isLocked(date, session, settings)) {
      setMessage(`Today’s ${session} is locked after ${formatCutoff(cutoffsOf(settings)[session])}. Ask an admin to change it.`);
      return;
    }
    try {
      await savePlan({
        currentCycle,
        date,
        editor: member,
        isAdmin: false,
        person: member,
        values: { lunch: myPlan.lunch, dinner: myPlan.dinner, lunchGuests: myPlan.lunchGuests, dinnerGuests: myPlan.dinnerGuests, [session]: myPlan[session] > 0 ? 0 : 1 },
      });
    } catch (error) {
      setMessage(error.message);
    }
  }

  const heading = new Date(`${date}T00:00:00`).toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" });

  return (
    <section className="tc" aria-label="Today's meals">
      <header className="tc__head">
        <span className="tc__eyebrow">Today</span>
        <h2>{heading}</h2>
      </header>
      <div className="tc__sessions">
        {[
          ["lunch", "Lunch", Sun, lunch],
          ["dinner", "Dinner", Moon, dinner],
        ].map(([key, label, Icon, info]) => {
          const plannedTotal = planned[key].total;
          return (
            <button className={`tc-tile tc-tile--${info.state}`} key={key} type="button" onClick={() => onOpenSession(key, "", null, { edit: info.state === "empty" ? true : false })}>
              <span className="tc-tile__icon">
                <Icon size={18} />
              </span>
              <span className="tc-tile__body">
                <span className="tc-tile__label">{label}</span>
                {info.state === "empty" ? (
                  <span className="tc-tile__status">{plannedTotal ? `${plannedTotal} planned` : "Not added yet"}</span>
                ) : (
                  <span className="tc-tile__status">
                    <strong>{info.label}</strong> · {info.detail}
                  </span>
                )}
              </span>
              {info.state === "empty" ? (
                <span className="tc-tile__add">
                  <Plus size={14} /> Add
                </span>
              ) : (
                <ChevronRight className="tc-tile__go" size={18} />
              )}
            </button>
          );
        })}
      </div>
      {isInMonth ? (
        <div className="tc__mine">
          <span className="tc__mine-label">You</span>
          {["lunch", "dinner"].map((session) => {
            const on = myPlan[session] > 0;
            const locked = isLocked(date, session, settings);
            const guests = myPlan[`${session}Guests`];
            return (
              <button aria-pressed={on} className={`plan-pill${on ? " on" : ""}${locked ? " locked" : ""}`} disabled={locked} key={session} title={locked ? `Locked after ${formatCutoff(cutoffsOf(settings)[session])}` : undefined} type="button" onClick={() => toggleMine(session)}>
                {locked ? <Lock size={13} /> : session === "lunch" ? <Sun size={14} /> : <Moon size={14} />}
                <span>{session === "lunch" ? "Lunch" : "Dinner"} {on ? "on" : "off"}</span>
                {guests ? <b>+{guests}</b> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

// What was eaten on one date: totals, then each meal with who ate and what they owe.
function DayDetailsSheet({ activeMembers, activeRate, date, entries, onClose, onOpenSession, settings }) {
  const nameOf = (memberId) => activeMembers.find((person) => person.id === memberId)?.name || "Former member";
  const sessions = ["lunch", "dinner"].map((session) => {
    const entry = entries.find((item) => item.session === session) || null;
    if (!entry) return { session, entry: null, rows: [], total: 0, rate: 0 };
    const rate = getMealRateMode(settings) === "calculated" ? activeRate : getMealEntryRate(entry, settings);
    const shares = splitMeal(entry, rate);
    const rows = Object.entries(shares)
      .map(([memberId, amount]) => ({ memberId, name: nameOf(memberId), portion: Number(entry.portions?.[memberId] || 0), amount }))
      .sort((left, right) => left.name.localeCompare(right.name));
    return { session, entry, rows, rate, total: taka(rows.reduce((sum, row) => sum + Number(row.amount || 0), 0)) };
  });
  const totalMeals = taka(entries.reduce((sum, entry) => sum + Number(entry.boxCount || 0), 0));
  const totalCost = taka(sessions.reduce((sum, item) => sum + item.total, 0));
  const title = new Date(`${date}T00:00:00`).toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short" });

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="day-details">
        <div className="day-details__stats">
          <div>
            <span>Meals</span>
            <strong>{totalMeals}</strong>
          </div>
          <div>
            <span>Cost</span>
            <strong>{formatTk(totalCost)}</strong>
          </div>
          <div>
            <span>Rate</span>
            <strong>{formatTk(sessions.find((item) => item.entry)?.rate || activeRate)}</strong>
          </div>
        </div>

        {sessions.map(({ entry, rate, rows, session, total }) => {
          const Icon = session === "lunch" ? Sun : Moon;
          const label = session === "lunch" ? "Lunch" : "Dinner";
          return (
            <section className="day-details__session" key={session}>
              <header>
                <span className="day-details__icon">
                  <Icon size={17} />
                </span>
                <span className="day-details__title">
                  <strong>{label}</strong>
                  <small>
                    {entry
                      ? `${taka(Number(entry.boxCount || 0))} meal${Number(entry.boxCount) === 1 ? "" : "s"} · ${formatTk(rate)} each`
                      : "Not added"}
                  </small>
                </span>
                {entry ? <strong className="day-details__total">{formatTk(total)}</strong> : null}
              </header>
              {rows.length ? (
                <ul>
                  {rows.map((row) => (
                    <li key={row.memberId}>
                      <span>{row.name}</span>
                      <small>{row.portion ? `${row.portion} meal${row.portion === 1 ? "" : "s"}` : ""}</small>
                      <strong>{formatTk(row.amount)}</strong>
                    </li>
                  ))}
                </ul>
              ) : null}
              <footer>
                <small>{entry ? `Added by ${entry.submittedByName || entry.createdByName || "admin"}${entry.status === "pending" ? " · pending" : ""}` : ""}</small>
                {onOpenSession ? (
                  <button className="chip" type="button" onClick={() => onOpenSession(session)}>
                    {entry ? <Pencil size={14} /> : <Plus size={14} />} {entry ? `Edit ${session}` : `Add ${session}`}
                  </button>
                ) : null}
              </footer>
            </section>
          );
        })}
      </div>
    </Sheet>
  );
}
