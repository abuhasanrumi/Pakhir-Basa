import { Check, Clock, History, Hourglass, Pencil, PiggyBank, Plus, Receipt, Search, Split, Trash2, Undo2, Wallet } from "lucide-react";
import { useMemo, useState } from "react";
import { trackEvent } from "../analytics";
import { ConfirmModal } from "../components/ConfirmModal.jsx";
import { MONEY_KINDS, MoneyForm, moneyKindOf } from "../components/MoneyForm.jsx";
import { Sheet } from "../components/Sheet.jsx";
import { deleteRecord, updateRecord } from "../firebase";
import { logActivity } from "../lib/activity";
import { EXPENSE_FUND, isFundTopUp, isPaidFromFund, isSharedExpense, isSplitShared, isWaitingForFund, sharedCostNets, taka } from "../lib/calculations";
import { addDays, formatDisplayDate, formatTk, today } from "../lib/format";

function dayLabel(date) {
  if (date === today()) return "Today";
  if (date === addDays(today(), -1)) return "Yesterday";
  return formatDisplayDate(date);
}

function createdSeconds(item) {
  return Number(item.createdAt?.seconds || 0);
}

// Mess expenses (coil, gas, cleaning…) and the expense fund (extra money from basa vara), from every month.
// Pocket-paid costs are split equally between everyone in the month; fund-paid ones are not.
export function Expenses({ activeMembers, currentCycle, expenses, fundBalance = 0, fundEntries = [], isAdmin, member, setMessage }) {
  const [sheet, setSheet] = useState(null); // { mode: "add" | "view" | "edit", kind, item }
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [showFundHistory, setShowFundHistory] = useState(false);
  const [settleTarget, setSettleTarget] = useState(null); // { personId, mode: "repay" | "split" }
  const [isSettling, setIsSettling] = useState(false);
  const [query, setQuery] = useState("");
  const nameOf = (id) => (id === "mess_cash" ? "Mess cash" : id === EXPENSE_FUND ? "Expense fund" : activeMembers.find((person) => person.id === id)?.name || "Former member");
  const headCount = activeMembers.length;

  const items = useMemo(
    () =>
      expenses
        .filter((item) => isSharedExpense(item) || isFundTopUp(item))
        .filter((item) => isAdmin || item.status === "approved" || item.createdBy === member.id)
        .sort((left, right) => String(right.date).localeCompare(String(left.date)) || createdSeconds(right) - createdSeconds(left)),
    [expenses, isAdmin, member.id],
  );

  const approved = items.filter((item) => item.status === "approved" && isSharedExpense(item));
  const pending = items.filter((item) => item.status === "pending");
  const total = taka(approved.reduce((sum, item) => sum + Number(item.amount || 0), 0));
  const waiting = approved.filter(isWaitingForFund);
  const waitingTotal = taka(waiting.reduce((sum, item) => sum + Number(item.amount || 0), 0));
  const fundAdded = taka(expenses.filter((item) => item.status === "approved" && isFundTopUp(item) && item.cycleId === currentCycle.id).reduce((sum, item) => sum + Number(item.amount || 0), 0));
  const splitCount = (item) => item.participants?.length || headCount;
  const shareOf = (item) => (isSplitShared(item) && splitCount(item) ? Number(item.amount || 0) / splitCount(item) : 0);
  // What each person paid from their own pocket, what the fund gave back, any split share, and what's left.
  const memberKey = activeMembers.map((person) => person.id).join(",");
  const nets = useMemo(() => sharedCostNets(expenses, memberKey ? memberKey.split(",") : []), [expenses, memberKey]);
  // Only people something happened to: a cost you paid shows just you until it's repaid or split.
  const summaryRows = activeMembers
    .map((person) => ({ id: person.id, name: person.name, ...(nets[person.id] || { paid: 0, fromFund: 0, waiting: 0, share: 0, net: 0 }) }))
    .filter((row) => row.paid || row.share);
  const myNet = nets[member.id]?.net || 0;

  const search = query.trim().toLowerCase();
  const listed = items.filter((item) => item.status === "approved" || !isAdmin).filter((item) => !search || `${item.title} ${nameOf(item.payerId)}`.toLowerCase().includes(search));
  const groups = listed.reduce((acc, item) => {
    const last = acc[acc.length - 1];
    if (last && last.date === item.date) last.items.push(item);
    else acc.push({ date: item.date, items: [item] });
    return acc;
  }, []);

  // Admins can change anything. Members can edit their own entries any time (an approved one goes
  // back to pending), except costs already repaid or split, which are settled.
  function canEdit(item) {
    if (isAdmin) return true;
    if (item.createdBy !== member.id) return false;
    return item.status === "pending" || (!item.repaidTo && !isSplitShared(item));
  }

  function canDelete(item) {
    if (isAdmin) return true;
    return item.createdBy === member.id && item.status === "pending";
  }

  // Someone paid from their own pocket; the expense fund pays them back. Only when the fund
  // can't cover it does the admin split it between everyone instead.
  const repayable = waiting;

  async function splitBetweenEveryone(item) {
    await updateRecord("expenses", item.id, { splitShared: true, splitOn: today() });
    trackEvent("expense_split_between_everyone", { amount: Number(item.amount || 0) });
    logActivity({ cycleId: currentCycle.id, kind: "money", member, messId: currentCycle.messId, summary: `Split ${item.title || "an expense"} ${formatTk(item.amount)} paid by ${nameOf(item.payerId)} between everyone (fund was short)` });
    setMessage(`${item.title || "Expense"} split between everyone. ${nameOf(item.payerId)} gets it back from them.`);
    setSheet(null);
  }

  async function undoSplit(item) {
    await updateRecord("expenses", item.id, { splitShared: false, splitOn: "" });
    logActivity({ cycleId: currentCycle.id, kind: "money", member, messId: currentCycle.messId, summary: `Undid the split for ${item.title || "an expense"}` });
    setMessage("Split undone. It’s waiting for the fund again.");
    setSheet(null);
  }

  async function repayFromFund(item) {
    await updateRecord("expenses", item.id, { payerId: EXPENSE_FUND, repaidTo: item.payerId, repaidOn: today() });
    trackEvent("expense_repaid_from_fund", { amount: Number(item.amount || 0) });
    logActivity({ cycleId: currentCycle.id, kind: "money", member, messId: currentCycle.messId, summary: `Repaid ${nameOf(item.payerId)} ${formatTk(item.amount)} from the expense fund for ${item.title || "an expense"}` });
    setMessage(`${nameOf(item.payerId)} got ${formatTk(item.amount)} back from the expense fund.`);
    setSheet(null);
  }

  async function undoRepay(item) {
    await updateRecord("expenses", item.id, { payerId: item.repaidTo, repaidTo: "", repaidOn: "" });
    logActivity({ cycleId: currentCycle.id, kind: "money", member, messId: currentCycle.messId, summary: `Undid fund repayment to ${nameOf(item.repaidTo)} for ${item.title || "an expense"}` });
    setMessage("Repayment undone.");
    setSheet(null);
  }

  // Settle everything one person is still waiting for, in one go: repay from the fund, or split
  // between everyone when the fund can't cover it.
  const waitingFor = (personId) => repayable.filter((item) => item.payerId === personId);

  async function settlePerson({ personId, mode }) {
    const list = waitingFor(personId);
    if (!list.length || isSettling) return;
    const total = taka(list.reduce((sum, item) => sum + Number(item.amount || 0), 0));
    const titles = list.map((item) => item.title || "expense").join(", ");
    setIsSettling(true);
    try {
      await Promise.all(
        list.map((item) =>
          mode === "repay"
            ? updateRecord("expenses", item.id, { payerId: EXPENSE_FUND, repaidTo: personId, repaidOn: today() })
            : updateRecord("expenses", item.id, { splitShared: true, splitOn: today() }),
        ),
      );
      trackEvent(mode === "repay" ? "expense_repaid_from_fund" : "expense_split_between_everyone", { amount: total, count: list.length });
      logActivity({
        cycleId: currentCycle.id,
        kind: "money",
        member,
        messId: currentCycle.messId,
        summary: mode === "repay" ? `Repaid ${nameOf(personId)} ${formatTk(total)} from the expense fund for ${titles}` : `Split ${nameOf(personId)}’s ${formatTk(total)} (${titles}) between everyone (fund was short)`,
      });
      setMessage(mode === "repay" ? `${nameOf(personId)} got ${formatTk(total)} back from the expense fund.` : `${nameOf(personId)}’s ${formatTk(total)} is split between everyone.`);
      setSettleTarget(null);
    } finally {
      setIsSettling(false);
    }
  }

  // Every repay and split, newest first, so a mistake can be found and undone.
  const settleHistory = approved
    .filter((item) => item.repaidTo || isSplitShared(item))
    .map((item) => ({ item, on: item.repaidTo ? item.repaidOn || item.date : item.splitOn || item.date }))
    .sort((left, right) => String(right.on).localeCompare(String(left.on)) || createdSeconds(right.item) - createdSeconds(left.item));

  async function approve(item) {
    await updateRecord("expenses", item.id, { status: "approved" });
    trackEvent("shared_expense_approved", { amount: Number(item.amount || 0) });
    logActivity({ cycleId: currentCycle.id, kind: "money", member, messId: currentCycle.messId, summary: `Approved expense ${item.title || ""} ${formatTk(item.amount)} (${formatDisplayDate(item.date)})` });
    setMessage("Approved.");
    setSheet(null);
  }

  function renderRow(item, { withApprove = false } = {}) {
    const isFund = isFundTopUp(item);
    return (
      <div className={isFund ? "expense-row expense-row--fund" : "expense-row"} key={item.id}>
        <button className="expense-row__main" type="button" onClick={() => setSheet({ mode: "view", item })}>
          <span className="expense-row__icon">{isFund ? <PiggyBank size={18} /> : <Receipt size={18} />}</span>
          <span className="expense-row__text">
            <strong>{isFund ? item.title || "Basa vara extra" : item.title || "Expense"}</strong>
            <small>
              {isFund
                ? "Added to expense fund"
                : isPaidFromFund(item)
                  ? item.repaidTo
                    ? `${nameOf(item.repaidTo)} paid · repaid from fund`
                    : "Paid from expense fund"
                  : isSplitShared(item)
                    ? `${nameOf(item.payerId)} paid · split ${formatTk(shareOf(item))} each`
                    : `${nameOf(item.payerId)} paid · waiting for fund`}
              {item.status === "pending" ? (
                <em>
                  <Clock size={11} /> pending
                </em>
              ) : null}
            </small>
          </span>
          <b className={isFund ? "expense-row__amount is-credit" : "expense-row__amount"}>
            {isFund ? "+" : ""}
            {formatTk(item.amount)}
          </b>
        </button>
        {withApprove ? (
          <button aria-label="Approve" className="approve-text-button" type="button" onClick={() => approve(item)}>
            <Check size={16} /> Approve
          </button>
        ) : null}
        {!withApprove && (canEdit(item) || canDelete(item)) ? (
          <span className="expense-row__actions">
            {canEdit(item) ? (
              <button aria-label={`Edit ${item.title || "expense"}`} className="expense-row__icon-btn" type="button" onClick={() => setSheet({ mode: "edit", kind: moneyKindOf(item), item })}>
                <Pencil size={16} />
              </button>
            ) : null}
            {canDelete(item) ? (
              <button aria-label={`Delete ${item.title || "expense"}`} className="expense-row__icon-btn is-danger" type="button" onClick={() => setDeleteTarget(item)}>
                <Trash2 size={16} />
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
    );
  }

  const open = sheet?.item;

  return (
    <div className="expenses-screen">
      <section className="money-hero expenses-hero">
        <div className="money-hero__cash">
          <span>Expense fund</span>
          <strong className={fundBalance < 0 ? "is-debit" : ""}>{formatTk(fundBalance)}</strong>
          <small>{fundAdded ? `Carries over every month · ${formatTk(fundAdded)} added this month` : "Carries over every month"}</small>
          <button className="fund-history-link" type="button" onClick={() => setShowFundHistory(true)}>
            <History size={14} /> Fund history
          </button>
        </div>
        <div className="money-hero__stats">
          <div>
            <Receipt size={16} />
            <span>Spent</span>
            <strong>{formatTk(total)}</strong>
          </div>
          <div className={waitingTotal > fundBalance ? "is-warn" : ""}>
            <Hourglass size={16} />
            <span>To repay</span>
            <strong>{formatTk(waitingTotal)}</strong>
          </div>
          <div className={myNet > 0 ? "is-credit" : myNet < 0 ? "is-debit" : ""}>
            <Wallet size={16} />
            <span>Your balance</span>
            <strong>
              {myNet > 0 ? "+" : myNet < 0 ? "−" : ""}
              {formatTk(Math.abs(myNet))}
            </strong>
          </div>
        </div>
        <div className="money-hero__actions">
          <button className="primary" type="button" onClick={() => setSheet({ mode: "add", kind: "shared" })}>
            <Plus size={18} /> Add expense
          </button>
          <button className="secondary" type="button" onClick={() => setSheet({ mode: "add", kind: "fund" })}>
            <PiggyBank size={18} /> Add expense fund
          </button>
        </div>
      </section>

      {isAdmin && pending.length ? (
        <section className="panel approvals">
          <h3>
            Waiting for approval <b>{pending.length}</b>
          </h3>
          {pending.map((item) => renderRow(item, { withApprove: true }))}
        </section>
      ) : null}

      <section className="panel member-summary">
        <div className="section-heading member-summary__heading">
          <div>
            <span className="eyebrow">Who’s owed</span>
            <h2>Expense summary</h2>
            <p>Costs people paid from their pocket wait for the expense fund to repay them. Only if the fund is short are they split between everyone.</p>
          </div>
          <div className="summary-note">
            <span>{formatTk(waitingTotal)} to repay</span>
            <span>{formatTk(fundBalance)} in fund</span>
          </div>
        </div>

        {summaryRows.length ? (
          <>
            <ul className="balance-list" aria-label="Expense balance for each person">
              {summaryRows.map((row) => (
                <li className="balance-row settle-person" key={row.id}>
                  <span className="balance-row__avatar" aria-hidden="true">{row.name?.[0]?.toUpperCase() || "?"}</span>
                  <div className="balance-row__who">
                    <strong>{row.name}</strong>
                    <span>
                      paid {formatTk(row.paid)}
                      {row.fromFund ? ` · repaid ${formatTk(row.fromFund)}` : ""}
                      {row.share ? ` · share ${formatTk(row.share)}` : ""}
                    </span>
                  </div>
                  <div className={row.net > 0 ? "balance-row__amount is-credit" : row.net < 0 ? "balance-row__amount is-due" : "balance-row__amount"}>
                    <strong>{formatTk(Math.abs(row.net))}</strong>
                    <span>{row.net > 0 ? "gets back" : row.net < 0 ? "to pay" : "settled"}</span>
                  </div>
                  {isAdmin && row.waiting > 0 ? <SettleButton fundBalance={fundBalance} row={row} onPick={setSettleTarget} /> : null}
                </li>
              ))}
            </ul>

            <div className="table-wrap">
              <table className="summary-table">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Paid</th>
                    <th>Repaid</th>
                    <th>Waiting</th>
                    <th>Split share</th>
                    <th>Balance</th>
                    {isAdmin ? <th aria-label="Action" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {summaryRows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <div className="member-cell">
                          <strong>{row.name}</strong>
                          <span>{row.waiting > 0 ? "Waiting for fund" : row.net > 0 ? "Gets back" : row.net < 0 ? "Needs to pay" : "Settled"}</span>
                        </div>
                      </td>
                      <td>{formatTk(row.paid)}</td>
                      <td>{formatTk(row.fromFund)}</td>
                      <td>{formatTk(row.waiting)}</td>
                      <td>{formatTk(row.share)}</td>
                      <td className={row.net >= 0 ? "positive" : "negative"}>{formatTk(row.net)}</td>
                      {isAdmin ? <td>{row.waiting > 0 ? <SettleButton fundBalance={fundBalance} row={row} onPick={setSettleTarget} /> : null}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="settle-up__done">Nobody is owed anything for other expenses.</p>
        )}

        <div className="repay-history">
          <h3>
            <History size={16} /> Repay history
          </h3>
          {settleHistory.length ? (
            settleHistory.map(({ item, on }) => (
              <div className="repay-history__row" key={item.id}>
                <span className={item.repaidTo ? "repay-history__icon is-repay" : "repay-history__icon"}>{item.repaidTo ? <PiggyBank size={16} /> : <Split size={16} />}</span>
                <span className="repay-history__text">
                  <strong>
                    {item.repaidTo
                      ? `${nameOf(item.repaidTo)} got ${formatTk(item.amount)} back from the fund`
                      : `${nameOf(item.payerId)}’s ${formatTk(item.amount)} split between everyone`}
                  </strong>
                  <small>
                    {formatDisplayDate(on)} · for {item.title || "an expense"}
                    {item.repaidTo ? "" : ` · ${formatTk(shareOf(item))} each`}
                  </small>
                </span>
                {isAdmin ? (
                  <button className="secondary repay-history__undo" type="button" onClick={() => (item.repaidTo ? undoRepay(item) : undoSplit(item))}>
                    <Undo2 size={15} /> Undo
                  </button>
                ) : null}
              </div>
            ))
          ) : (
            <p className="repay-history__empty">No repayments yet.</p>
          )}
        </div>
      </section>

      {settleTarget ? (
        <Sheet title={settleTarget.mode === "repay" ? `Repay ${nameOf(settleTarget.personId)}` : `Split ${nameOf(settleTarget.personId)}’s costs`} onClose={() => setSettleTarget(null)}>
          {(() => {
            const list = waitingFor(settleTarget.personId);
            const total = taka(list.reduce((sum, item) => sum + Number(item.amount || 0), 0));
            return (
              <div className="entry-detail">
                <div className="entry-detail__amount">{formatTk(total)}</div>
                <dl>
                  {list.map((item) => (
                    <div key={item.id}>
                      <dt>
                        {item.title || "Expense"} · {formatDisplayDate(item.date)}
                      </dt>
                      <dd>{formatTk(item.amount)}</dd>
                    </div>
                  ))}
                  <div>
                    <dt>Expense fund</dt>
                    <dd>
                      {settleTarget.mode === "repay" ? `${formatTk(fundBalance)} → ${formatTk(taka(fundBalance - total))}` : `${formatTk(fundBalance)} (not enough)`}
                    </dd>
                  </div>
                  {settleTarget.mode === "split" ? (
                    <div>
                      <dt>Each person pays</dt>
                      <dd>
                        {formatTk(headCount ? total / headCount : 0)} × {headCount}
                      </dd>
                    </div>
                  ) : null}
                </dl>
                <div className="entry-detail__actions">
                  <button className="primary" disabled={isSettling} type="button" onClick={() => settlePerson(settleTarget)}>
                    {settleTarget.mode === "repay" ? <PiggyBank size={18} /> : <Split size={18} />}
                    {isSettling ? " Saving…" : settleTarget.mode === "repay" ? ` Give ${nameOf(settleTarget.personId)} ${formatTk(total)} from the fund` : " Split between everyone"}
                  </button>
                  <button className="secondary" type="button" onClick={() => setSettleTarget(null)}>
                    Cancel
                  </button>
                </div>
                <p className="money-form__hint">It shows in Repay history, where you can undo it.</p>
              </div>
            );
          })()}
        </Sheet>
      ) : null}

      <section className="panel expenses-list">
        {items.length > 5 ? (
          <label className="expenses-search">
            <Search size={16} />
            <input placeholder="Search expenses" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
        ) : null}
        {groups.length ? (
          groups.map((group) => (
            <div className="feed-group" key={group.date}>
              <h4>{dayLabel(group.date)}</h4>
              {group.items.map((item) => renderRow(item))}
            </div>
          ))
        ) : (
          <div className="expenses-empty">
            <Receipt size={28} />
            <p>{search ? "No expenses match that." : "No expenses yet. Add things like mosquito coil, gas or cleaning, and put the extra basa vara money in the expense fund."}</p>
          </div>
        )}
      </section>

      {sheet?.mode === "view" && open ? (
        <Sheet title={isFundTopUp(open) ? "Added to expense fund" : open.title || "Expense"} onClose={() => setSheet(null)}>
          <div className="entry-detail">
            <div className={isFundTopUp(open) ? "entry-detail__amount is-credit" : "entry-detail__amount"}>
              {isFundTopUp(open) ? "+" : ""}
              {formatTk(open.amount)}
            </div>
            <dl>
              <div>
                <dt>Date</dt>
                <dd>{formatDisplayDate(open.date)}</dd>
              </div>
              {isFundTopUp(open) ? (
                <div>
                  <dt>From</dt>
                  <dd>{open.title || "Basa vara extra"}</dd>
                </div>
              ) : (
                <>
                  <div>
                    <dt>Paid by</dt>
                    <dd>{open.repaidTo ? nameOf(open.repaidTo) : nameOf(open.payerId)}</dd>
                  </div>
                  {open.repaidTo ? (
                    <div>
                      <dt>Repaid</dt>
                      <dd>From expense fund{open.repaidOn ? ` · ${formatDisplayDate(open.repaidOn)}` : ""}</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>Each person pays</dt>
                    <dd>
                      {isPaidFromFund(open)
                        ? "Nothing, the fund paid"
                        : isSplitShared(open)
                          ? `${formatTk(shareOf(open))} × ${splitCount(open)} (split)`
                          : `Nothing. Waiting for the fund to repay ${nameOf(open.payerId)}`}
                    </dd>
                  </div>
                </>
              )}
              <div>
                <dt>Status</dt>
                <dd className={open.status === "pending" ? "is-warn" : "is-credit"}>{open.status}</dd>
              </div>
              <div>
                <dt>Added by</dt>
                <dd>{open.createdByName || "Admin"}</dd>
              </div>
            </dl>
            <div className="entry-detail__actions">
              {isAdmin && repayable.some((item) => item.id === open.id) ? (
                fundBalance >= Number(open.amount || 0) ? (
                  <button className="primary" type="button" onClick={() => repayFromFund(open)}>
                    <PiggyBank size={18} /> Repay {nameOf(open.payerId)} from fund
                  </button>
                ) : (
                  <button className="primary" type="button" onClick={() => splitBetweenEveryone(open)}>
                    <Split size={18} /> Fund is short: split between everyone
                  </button>
                )
              ) : null}
              {isAdmin && isSplitShared(open) ? (
                <button className="secondary" type="button" onClick={() => undoSplit(open)}>
                  <Undo2 size={18} /> Undo split
                </button>
              ) : null}
              {isAdmin && open.repaidTo ? (
                <button className="secondary" type="button" onClick={() => undoRepay(open)}>
                  <Undo2 size={18} /> Undo repay
                </button>
              ) : null}
              {isAdmin && open.status === "pending" ? (
                <button className="primary" type="button" onClick={() => approve(open)}>
                  <Check size={18} /> Approve
                </button>
              ) : null}
              {canEdit(open) ? (
                <button className="secondary" type="button" onClick={() => setSheet({ mode: "edit", kind: moneyKindOf(open), item: open })}>
                  <Pencil size={18} /> Edit
                </button>
              ) : null}
              {canDelete(open) ? (
                <button className="danger-outline" type="button" onClick={() => setDeleteTarget(open)}>
                  <Trash2 size={18} /> Delete
                </button>
              ) : null}
            </div>
            {!canEdit(open) ? (
              <p className="money-form__hint">{open.repaidTo || isSplitShared(open) ? "This is settled, so only an admin can change it." : "Only an admin can change this."}</p>
            ) : null}
          </div>
        </Sheet>
      ) : null}

      {sheet?.mode === "add" || sheet?.mode === "edit" ? (
        <Sheet title={sheet.mode === "edit" ? MONEY_KINDS[sheet.kind].editTitle : MONEY_KINDS[sheet.kind].title} onClose={() => setSheet(null)}>
          <MoneyForm
            activeMembers={activeMembers}
            currentCycle={currentCycle}
            entry={sheet.mode === "edit" ? open : undefined}
            fundBalance={fundBalance}
            isAdmin={isAdmin}
            kind={sheet.kind}
            member={member}
            setMessage={setMessage}
            onDone={() => setSheet(null)}
          />
        </Sheet>
      ) : null}

      {showFundHistory ? <FundHistory entries={fundEntries} nameOf={nameOf} onClose={() => setShowFundHistory(false)} /> : null}

      <ConfirmModal
        confirmLabel="Delete"
        message={deleteTarget ? `${isFundTopUp(deleteTarget) ? "Fund money" : deleteTarget.title || "Expense"} · ${formatTk(deleteTarget.amount)} on ${formatDisplayDate(deleteTarget.date)} will be removed for good.` : ""}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          await deleteRecord("expenses", deleteTarget.id);
          trackEvent("shared_expense_deleted", { status: deleteTarget.status, amount: Number(deleteTarget.amount || 0) });
          logActivity({ cycleId: currentCycle.id, kind: "money", member, messId: currentCycle.messId, summary: `Deleted expense ${deleteTarget.title || ""} ${formatTk(deleteTarget.amount)} (${formatDisplayDate(deleteTarget.date)})` });
          setDeleteTarget(null);
          setSheet(null);
          setMessage("Deleted.");
        }}
        open={Boolean(deleteTarget)}
        title="Delete this expense?"
      />
    </div>
  );
}

// Every movement of the expense fund across all months, newest first, with the balance after each.
function FundHistory({ entries, nameOf, onClose }) {
  // A repaid expense left the fund on the day it was repaid, not the day it was bought.
  const movedOn = (item) => item.repaidOn || item.date || "";
  const rows = useMemo(() => {
    const sorted = [...entries].sort(
      (left, right) => String(movedOn(left)).localeCompare(String(movedOn(right))) || createdSeconds(left) - createdSeconds(right),
    );
    let balance = 0;
    const withBalance = sorted.map((item) => {
      const amount = Number(item.amount || 0);
      const change = isFundTopUp(item) ? amount : -amount;
      if (item.status === "approved") balance = taka(balance + change);
      return { item, change, balance };
    });
    return withBalance.reverse();
  }, [entries]);

  const months = rows.reduce((acc, row) => {
    const key = String(movedOn(row.item)).slice(0, 7);
    const last = acc[acc.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else acc.push({ key, rows: [row] });
    return acc;
  }, []);
  const totalIn = taka(rows.filter((row) => row.item.status === "approved" && row.change > 0).reduce((sum, row) => sum + row.change, 0));
  const totalOut = taka(rows.filter((row) => row.item.status === "approved" && row.change < 0).reduce((sum, row) => sum - row.change, 0));

  return (
    <Sheet title="Expense fund history" onClose={onClose}>
      <div className="fund-history">
        <div className="fund-history__totals">
          <div>
            <span>Added</span>
            <strong className="is-credit">+{formatTk(totalIn)}</strong>
          </div>
          <div>
            <span>Spent</span>
            <strong>−{formatTk(totalOut)}</strong>
          </div>
          <div>
            <span>Left</span>
            <strong>{formatTk(taka(totalIn - totalOut))}</strong>
          </div>
        </div>

        {months.length ? (
          months.map((month) => (
            <div className="fund-history__month" key={month.key}>
              <h4>{month.key ? new Date(`${month.key}-01T00:00:00`).toLocaleString("en", { month: "long", year: "numeric" }) : "No date"}</h4>
              {month.rows.map(({ item, change, balance }) => {
                const isIn = change > 0;
                const title = isIn ? item.title || "Basa vara extra" : item.title || "Expense";
                const detail = isIn
                  ? `Added to fund${item.createdByName ? ` by ${item.createdByName}` : ""}`
                  : item.repaidTo
                    ? `${nameOf(item.repaidTo)} paid on ${formatDisplayDate(item.date)}, repaid from fund`
                    : `Paid from fund${item.createdByName ? ` · added by ${item.createdByName}` : ""}`;
                return (
                  <div className={isIn ? "fund-history__row is-in" : "fund-history__row"} key={item.id}>
                    <span className="fund-history__icon">{isIn ? <PiggyBank size={16} /> : <Receipt size={16} />}</span>
                    <span className="fund-history__text">
                      <strong>{title}</strong>
                      <small>
                        {formatDisplayDate(movedOn(item))} · {detail}
                        {item.status === "pending" ? (
                          <em>
                            <Clock size={11} /> pending
                          </em>
                        ) : null}
                      </small>
                    </span>
                    <span className="fund-history__amount">
                      <b className={isIn ? "is-credit" : ""}>
                        {isIn ? "+" : "−"}
                        {formatTk(Math.abs(change))}
                      </b>
                      <small>{item.status === "approved" ? `${formatTk(balance)} left` : "not counted yet"}</small>
                    </span>
                  </div>
                );
              })}
            </div>
          ))
        ) : (
          <p className="empty">No fund money yet. Tap Add expense fund when the extra basa vara money comes in.</p>
        )}
      </div>
    </Sheet>
  );
}

// Repay from the fund when it has enough, otherwise offer to split between everyone.
function SettleButton({ fundBalance, onPick, row }) {
  const canRepay = fundBalance >= row.waiting;
  return (
    <button
      className={canRepay ? "secondary settle-person__button" : "secondary settle-person__button is-short"}
      title={canRepay ? "" : "The expense fund doesn’t have enough"}
      type="button"
      onClick={() => onPick({ personId: row.id, mode: canRepay ? "repay" : "split" })}
    >
      {canRepay ? <PiggyBank size={15} /> : <Split size={15} />} {canRepay ? `Repay ${formatTk(row.waiting)}` : `Split ${formatTk(row.waiting)}`}
    </button>
  );
}
