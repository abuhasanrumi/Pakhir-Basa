import { Check } from "lucide-react";
import { useState } from "react";
import { trackEvent, trackFormError } from "../analytics";
import { addRecord, updateRecord } from "../firebase";
import { logActivity } from "../lib/activity";
import { formatDisplayDate, formatTk, today } from "../lib/format";
import { DateInput } from "./DateInput.jsx";

export const MONEY_KINDS = {
  deposit: { title: "Add deposit", editTitle: "Edit deposit", collection: "deposits", chips: [500, 1000, 2000, 3000] },
  merchant: { title: "Paid to merchant", editTitle: "Edit merchant payment", collection: "expenses", chips: [500, 1000, 2000] },
  bazaar: { title: "Add bazaar", editTitle: "Edit bazaar", collection: "expenses", chips: [200, 500, 1000] },
  shared: { title: "Add expense", editTitle: "Edit expense", collection: "expenses", chips: [50, 100, 200, 500] },
  fund: { title: "Add expense fund", editTitle: "Edit expense fund", collection: "expenses", chips: [500, 1000, 1500, 2000] },
};

const FUND_SOURCES = ["Basa vara extra"];

const SHARED_SUGGESTIONS = ["Mosquito coil", "Gas", "Cleaning", "Toiletries", "Electricity", "Internet"];

const DEPOSIT_METHODS = ["Cash", "bKash", "Nagad", "Bank"];
const BAZAAR_CATEGORIES = [
  { id: "bazaar", label: "Bazaar" },
  { id: "utility", label: "Utility" },
  { id: "other", label: "Other" },
];

export function moneyKindOf(entry) {
  if (!entry) return null;
  if (entry.memberId !== undefined && entry.title === undefined) return "deposit";
  if (entry.category === "meal") return "merchant";
  if (entry.category === "shared") return "shared";
  if (entry.category === "fund") return "fund";
  return "bazaar";
}

// Amount-first form for deposits, merchant payments, bazaar and shared expenses. Pass `entry` to edit.
export function MoneyForm({ activeMembers, currentCycle, dueToMerchant = 0, entry, fundBalance = null, initial = null, isAdmin, kind, member, onDone, setMessage }) {
  const config = MONEY_KINDS[kind];
  // `initial` pre-fills a new entry (e.g. from what someone said to the assistant).
  const start = entry || initial || {};
  const [amount, setAmount] = useState(start.amount ? String(start.amount) : "");
  const [date, setDate] = useState(start.date || today());
  const [memberId, setMemberId] = useState(start.memberId || member.id);
  const [method, setMethod] = useState(start.method || "Cash");
  const [note, setNote] = useState(start.note || (kind === "bazaar" || kind === "shared" || kind === "fund" ? start.title || (kind === "fund" ? FUND_SOURCES[0] : "") : ""));
  const [payerId, setPayerId] = useState(start.payerId || member.id);
  const [category, setCategory] = useState(start.category && start.category !== "meal" ? start.category : "bazaar");
  const [error, setError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const numericAmount = Number(amount);
  const people = isAdmin ? activeMembers : activeMembers.filter((person) => person.id === member.id);
  const personName = activeMembers.find((person) => person.id === memberId)?.name || member.name;
  const nameOf = (id) => (id === "mess_cash" ? "mess cash" : id === "expense_fund" ? "the expense fund" : activeMembers.find((person) => person.id === id)?.name || "someone");
  const payers = isAdmin ? activeMembers : activeMembers.filter((person) => person.id === member.id);
  // Shared costs are always split between everyone in this month.
  const participants = activeMembers.map((person) => person.id);
  const perPerson = participants.length && numericAmount > 0 ? numericAmount / participants.length : 0;

  async function submit(event) {
    event.preventDefault();
    if (!(numericAmount > 0)) {
      setError("Enter an amount.");
      trackFormError(kind, "missing_amount");
      return;
    }
    if (kind === "deposit" && !memberId) {
      setError("Choose who paid.");
      trackFormError(kind, "missing_member");
      return;
    }

    let payload;
    if (kind === "deposit") {
      payload = { date, memberId, amount: numericAmount, method, note: note.trim() };
    } else if (kind === "shared") {
      payload = {
        date,
        title: note.trim() || "Shared expense",
        category: "shared",
        amount: numericAmount,
        note: "",
        payerId,
        // Keep "repaid from fund" only while the fund is still the payer.
        repaidTo: payerId === "expense_fund" ? entry?.repaidTo || "" : "",
        splitMethod: "equal",
        participants,
        customShares: {},
      };
    } else if (kind === "fund") {
      payload = {
        date,
        title: note.trim() || FUND_SOURCES[0],
        category: "fund",
        amount: numericAmount,
        note: "",
        payerId: "",
        splitMethod: "none",
        participants: [],
        customShares: {},
      };
    } else {
      payload = {
        date,
        title: kind === "merchant" ? "Paid to merchant" : note.trim() || "Bazaar",
        category: kind === "merchant" ? "meal" : category,
        amount: numericAmount,
        note: kind === "merchant" ? note.trim() : "",
        payerId: "mess_cash",
        splitMethod: "mess_fund",
        participants: [],
        customShares: {},
      };
    }

    try {
      setIsSaving(true);
      if (entry) {
        await updateRecord(config.collection, entry.id, payload);
        setMessage("Saved.");
        trackEvent(`${kind}_edited`, { amount: numericAmount });
      } else {
        await addRecord(config.collection, {
          ...payload,
          messId: currentCycle.messId,
          cycleId: currentCycle.id,
          status: isAdmin ? "approved" : "pending",
          createdBy: member.id,
          createdByName: member.name,
        });
        const label =
          kind === "deposit"
            ? `Deposit of ${formatTk(numericAmount)} added for ${personName}`
            : kind === "merchant"
              ? `Merchant payment of ${formatTk(numericAmount)} added`
              : kind === "fund"
                ? `${formatTk(numericAmount)} added to the expense fund`
                : kind === "shared"
                ? `${note.trim() || "Shared expense"} of ${formatTk(numericAmount)} added${payerId === "expense_fund" ? " from the expense fund" : ", split between everyone"}`
                : `Bazaar of ${formatTk(numericAmount)} added`;
        setMessage(isAdmin ? `${label}.` : `${label}. An admin will review it.`);
        trackEvent(kind === "deposit" ? "deposit_created" : kind === "merchant" ? "merchant_payment_created" : kind === "shared" ? "shared_expense_created" : kind === "fund" ? "expense_fund_added" : "expense_created", {
          status: isAdmin ? "approved" : "pending",
          amount: numericAmount,
          method: kind === "deposit" ? method : undefined,
        });
      }
      const what =
        kind === "deposit"
          ? `deposit from ${personName}`
          : kind === "merchant"
            ? "merchant payment"
            : kind === "fund"
              ? `expense fund money (${note.trim() || FUND_SOURCES[0]})`
              : kind === "shared"
              ? `shared expense (${note.trim() || "Shared expense"}, paid by ${nameOf(payerId)}, ${payerId === "expense_fund" ? "" : ", split between everyone"})`
              : `bazaar (${note.trim() || "Bazaar"})`;
      logActivity({
        cycleId: currentCycle.id,
        kind: "money",
        member,
        messId: currentCycle.messId,
        summary: entry
          ? `Edited ${what}: ${formatTk(entry.amount)} → ${formatTk(numericAmount)} on ${formatDisplayDate(date)}`
          : `Added ${what}: ${formatTk(numericAmount)} on ${formatDisplayDate(date)}${isAdmin ? "" : " (pending)"}`,
      });
      onDone?.();
    } catch (saveError) {
      console.error("Money save failed", saveError);
      setError(saveError.code === "permission-denied" ? "You can’t change this one." : saveError.message);
    } finally {
      setIsSaving(false);
    }
  }

  const saveLabel = numericAmount > 0
    ? kind === "deposit"
      ? `${entry ? "Save" : "Add"} ${formatTk(numericAmount)} from ${personName}`
      : `${entry ? "Save" : "Add"} ${formatTk(numericAmount)}`
    : entry ? "Save changes" : "Add";

  return (
    <form className="money-form" onSubmit={submit}>
      <label className="amount-field">
        <span>Amount</span>
        <div className="amount-field__input">
          <b>৳</b>
          <input
            autoFocus={!entry}
            enterKeyHint="done"
            inputMode="decimal"
            min="0"
            placeholder="0"
            step="any"
            type="number"
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value);
              setError("");
            }}
          />
        </div>
      </label>

      <div className="chip-row" aria-label="Quick amounts">
        {kind === "merchant" && dueToMerchant > 0 ? (
          <button className={numericAmount === dueToMerchant ? "chip active" : "chip chip--accent"} type="button" onClick={() => setAmount(String(dueToMerchant))}>
            Full due {formatTk(dueToMerchant)}
          </button>
        ) : null}
        {config.chips.map((value) => (
          <button className={numericAmount === value ? "chip active" : "chip"} key={value} type="button" onClick={() => setAmount(String(value))}>
            {formatTk(value)}
          </button>
        ))}
      </div>

      {kind === "deposit" ? (
        <>
          <div className="field-block">
            <span className="field-label">From</span>
            <div className="chip-row chip-row--wrap" role="radiogroup" aria-label="Who paid">
              {people.map((person) => (
                <button aria-checked={memberId === person.id} className={memberId === person.id ? "chip person-chip active" : "chip person-chip"} key={person.id} role="radio" type="button" onClick={() => setMemberId(person.id)}>
                  <span aria-hidden="true">{person.name?.[0]?.toUpperCase()}</span>
                  {person.id === member.id ? `${person.name} (you)` : person.name}
                </button>
              ))}
            </div>
          </div>
          <div className="field-block">
            <span className="field-label">Paid by</span>
            <div className="chip-row chip-row--wrap" role="radiogroup" aria-label="Payment method">
              {DEPOSIT_METHODS.map((value) => (
                <button aria-checked={method === value} className={method === value ? "chip active" : "chip"} key={value} role="radio" type="button" onClick={() => setMethod(value)}>
                  {value}
                </button>
              ))}
            </div>
          </div>
        </>
      ) : null}

      {kind === "bazaar" ? (
        <div className="field-block">
          <span className="field-label">Type</span>
          <div className="chip-row chip-row--wrap" role="radiogroup" aria-label="Expense type">
            {BAZAAR_CATEGORIES.map((item) => (
              <button aria-checked={category === item.id} className={category === item.id ? "chip active" : "chip"} key={item.id} role="radio" type="button" onClick={() => setCategory(item.id)}>
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {kind === "shared" ? (
        <>
          <div className="field-block">
            <span className="field-label">What for</span>
            <input className="shared-what" placeholder="Mosquito coil, gas, cleaning…" value={note} onChange={(event) => setNote(event.target.value)} />
            <div className="chip-row shared-suggestions" aria-label="Suggestions">
              {SHARED_SUGGESTIONS.map((value) => (
                <button className={note === value ? "chip active" : "chip"} key={value} type="button" onClick={() => setNote(value)}>
                  {value}
                </button>
              ))}
            </div>
          </div>
          <div className="field-block">
            <span className="field-label">Paid by</span>
            <div className="chip-row chip-row--wrap" role="radiogroup" aria-label="Who paid">
              {payers.map((person) => (
                <button aria-checked={payerId === person.id} className={payerId === person.id ? "chip person-chip active" : "chip person-chip"} key={person.id} role="radio" type="button" onClick={() => setPayerId(person.id)}>
                  <span aria-hidden="true">{person.name?.[0]?.toUpperCase()}</span>
                  {person.id === member.id ? `${person.name} (you)` : person.name}
                </button>
              ))}
              <button aria-checked={payerId === "expense_fund"} className={payerId === "expense_fund" ? "chip active" : "chip"} role="radio" type="button" onClick={() => setPayerId("expense_fund")}>
                Expense fund{fundBalance !== null ? ` (${formatTk(fundBalance)})` : ""}
              </button>
              {payerId === "mess_cash" ? (
                <button aria-checked className="chip active" role="radio" type="button">
                  Mess cash
                </button>
              ) : null}
            </div>
          </div>
          {payerId === "expense_fund" ? (
            <p className="split-summary">
              Paid from the basa vara fund. Nobody is charged again.
              {fundBalance !== null && numericAmount > 0 ? ` Fund after this: ${formatTk(fundBalance - numericAmount + (entry?.payerId === "expense_fund" ? Number(entry.amount || 0) : 0))}` : ""}
            </p>
          ) : (
          <p className="split-summary">
            {perPerson
              ? `${formatTk(numericAmount)} ÷ ${participants.length} people = ${formatTk(perPerson)} each`
              : `Split equally between all ${participants.length} people this month`}
            {payerId !== "mess_cash" && numericAmount > 0 ? ` · ${nameOf(payerId)} gets ${formatTk(numericAmount)} back in their balance` : ""}
          </p>
          )}
        </>
      ) : null}

      {kind === "fund" ? (
        <div className="field-block">
          <span className="field-label">From</span>
          <div className="chip-row chip-row--wrap" role="radiogroup" aria-label="Where it came from">
            {FUND_SOURCES.map((value) => (
              <button aria-checked={note === value} className={note === value ? "chip active" : "chip"} key={value} role="radio" type="button" onClick={() => setNote(value)}>
                {value}
              </button>
            ))}
            <button aria-checked={!FUND_SOURCES.includes(note)} className={!FUND_SOURCES.includes(note) ? "chip active" : "chip"} role="radio" type="button" onClick={() => setNote("")}>
              Other
            </button>
          </div>
          {!FUND_SOURCES.includes(note) ? (
            <input autoFocus className="fund-source-input" placeholder="Where did it come from?" value={note} onChange={(event) => setNote(event.target.value)} />
          ) : null}
        </div>
      ) : null}

      <div className={kind === "shared" || kind === "fund" ? "money-form__row money-form__row--single" : "money-form__row"}>
        <label className="money-form__date">
          <span className="field-label">Date</span>
          <DateInput label="Date" showToday value={date} onChange={setDate} />
        </label>
        {kind !== "shared" && kind !== "fund" ? (
        <label className="money-form__note">
          <span className="field-label">{kind === "bazaar" ? "What was bought" : "Note (optional)"}</span>
          <input placeholder={kind === "bazaar" ? "Fish, rice, vegetables…" : kind === "deposit" ? "Advance for November" : "Receipt no., merchant name…"} value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        ) : null}
      </div>

      {kind === "merchant" ? <p className="money-form__hint">Paid from mess cash. It lowers mess cash and what the mess still owes the merchant.</p> : null}
      {kind === "shared" ? <p className="money-form__hint">Separate from meals and meal balances. If a person paid, it’s split equally on the Other expenses page, or repay them from the expense fund.</p> : null}
      {kind === "fund" ? <p className="money-form__hint">Extra money from basa vara for mess costs. It is kept apart from meal mess cash and doesn’t change anyone’s balance.</p> : null}
      {!isAdmin && !entry ? <p className="money-form__hint">An admin will approve this before it counts.</p> : null}
      {error ? <div className="meal-form-error">{error}</div> : null}

      <button className="primary money-form__submit" disabled={isSaving} type="submit">
        <Check size={18} /> {isSaving ? "Saving…" : saveLabel}
      </button>
    </form>
  );
}
