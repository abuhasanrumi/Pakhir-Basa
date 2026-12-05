export const taka = (amount) => Math.round((Number(amount) || 0) * 100) / 100;

export function getMealRateMode(settings = {}) {
  const mode = settings.mealRateMode || settings.mealRateMethod || "static";
  return mode === "dynamic" ? "calculated" : mode;
}

export function getCalculatedMealRate({ mealEntries = [], expenses = [], settings = {} }) {
  const defaultRate = Number(settings.mealRate) || 70;
  const totalMeals = mealEntries
    .filter((entry) => entry.status === "approved")
    .reduce((sum, entry) => sum + Number(entry.boxCount || 0), 0);
  const mealExpenses = expenses
    .filter((expense) => expense.status === "approved" && ["bazaar", "meal"].includes(expense.category))
    .reduce((sum, expense) => sum + Number(expense.amount || 0), 0);

  return totalMeals > 0 && mealExpenses > 0 ? taka(mealExpenses / totalMeals) : defaultRate;
}

export function getMealEntryRate(entry = {}, settings = {}, context = {}) {
  const fallbackRate = Number(settings.mealRate) || 70;
  if (getMealRateMode(settings) === "calculated") {
    return getCalculatedMealRate({ ...context, settings });
  }
  return Number(entry.rate) || fallbackRate;
}

// Splitting meals into thirds leaves rounding dust (0.67 + 0.67 + 1.67 = 3.01).
// A meal count within 0.05 of a whole or half number is that number.
export function cleanMealCount(value) {
  const number = Number(value) || 0;
  const nearestHalf = Math.round(number * 2) / 2;
  return Math.abs(number - nearestHalf) <= 0.05 ? nearestHalf : taka(number);
}

export function splitMeal(entry, rateOverride) {
  const eaters = entry.eaters || [];
  const activeRate = rateOverride !== undefined && rateOverride !== null ? Number(rateOverride) : (Number(entry.rate) || 70);
  const total = taka((Number(entry.boxCount) || 0) * activeRate);
  if (!eaters.length || total <= 0) return {};

  const portions = entry.portions || {};
  const hasPortions = eaters.some((memberId) => Number(portions[memberId]) > 0);
  const weights = Object.fromEntries(
    eaters.map((memberId) => [memberId, hasPortions ? Number(portions[memberId]) || 0 : 1]),
  );
  const totalWeight = Object.values(weights).reduce((sum, value) => sum + value, 0);
  if (totalWeight <= 0) return {};

  return eaters.reduce((shares, memberId) => {
    shares[memberId] = taka((total * weights[memberId]) / totalWeight);
    return shares;
  }, {});
}

export function splitExpense(expense) {
  const participants = expense.participants || [];
  const amount = taka(expense.amount);
  if (!participants.length || amount <= 0) return {};

  if (expense.splitMethod === "custom" && expense.customShares) {
    return participants.reduce((shares, memberId) => {
      shares[memberId] = taka(expense.customShares[memberId]);
      return shares;
    }, {});
  }

  // Equal split; the last person takes the rounding remainder so shares add up exactly.
  const base = taka(amount / participants.length);
  return participants.reduce((shares, memberId, index) => {
    shares[memberId] = index === participants.length - 1 ? taka(amount - base * (participants.length - 1)) : base;
    return shares;
  }, {});
}

// Shared mess costs (mosquito coil, gas, cleaning…) that are split between people.
// They never touch the meal rate, and count in both fixed-rate and bazaar months.
export const SHARED_EXPENSE = "shared";

export function isSharedExpense(expense) {
  return expense?.category === SHARED_EXPENSE;
}

// Shared costs are always split equally between everyone in the month,
// so someone added to the month later shares the earlier costs too.
export function splitSharedBetween(expenses = [], memberIds = []) {
  if (!memberIds.length) return expenses;
  return expenses.map((expense) =>
    isSharedExpense(expense) ? { ...expense, splitMethod: "equal", participants: memberIds, customShares: {} } : expense,
  );
}

// The expense fund: extra money from basa vara (house rent) kept for mess costs.
// Top-ups go in as category "fund"; expenses paid from it use payerId "expense_fund".
// Everyone already paid into it through rent, so nobody is charged again for those.
export const EXPENSE_FUND = "expense_fund";
export const FUND_TOP_UP = "fund";

export function isFundTopUp(expense) {
  return expense?.category === FUND_TOP_UP;
}

export function isPaidFromFund(expense) {
  return isSharedExpense(expense) && expense.payerId === EXPENSE_FUND;
}

export function expenseFundBalance(expenses = []) {
  return expenses
    .filter((expense) => expense.status === "approved")
    .reduce((sum, expense) => {
      if (isFundTopUp(expense)) return taka(sum + Number(expense.amount || 0));
      if (isPaidFromFund(expense)) return taka(sum - Number(expense.amount || 0));
      return sum;
    }, 0);
}

// An other expense someone paid from their own pocket is not split. It waits for the expense
// fund to repay them; only if the fund can't, an admin splits it between everyone (splitShared).
export function isSplitShared(expense) {
  return isSharedExpense(expense) && expense.splitShared === true;
}

export function isWaitingForFund(expense) {
  return isSharedExpense(expense) && expense.status === "approved" && Boolean(expense.payerId) && expense.payerId !== EXPENSE_FUND && expense.payerId !== "mess_cash" && !isSplitShared(expense);
}

// Per person for other expenses: what they paid from their pocket, what the fund gave back,
// their share of any split costs, and what's left. Positive = still owed to them.
export function sharedCostNets(expenses = [], memberIds = []) {
  const blank = () => ({ paid: 0, fromFund: 0, waiting: 0, share: 0 });
  const nets = Object.fromEntries(memberIds.map((id) => [id, blank()]));
  const row = (id) => {
    if (!nets[id]) nets[id] = blank();
    return nets[id];
  };
  expenses
    .filter((expense) => expense.status === "approved" && isSharedExpense(expense))
    .forEach((expense) => {
      const amount = taka(expense.amount);
      if (isPaidFromFund(expense)) {
        // Repaid from the fund: the payer paid and got it all back.
        if (expense.repaidTo) {
          row(expense.repaidTo).paid = taka(row(expense.repaidTo).paid + amount);
          row(expense.repaidTo).fromFund = taka(row(expense.repaidTo).fromFund + amount);
        }
        return;
      }
      if (!expense.payerId || expense.payerId === "mess_cash") return;
      row(expense.payerId).paid = taka(row(expense.payerId).paid + amount);
      if (isSplitShared(expense)) {
        Object.entries(splitExpense(expense)).forEach(([id, share]) => {
          row(id).share = taka(row(id).share + share);
        });
      } else {
        row(expense.payerId).waiting = taka(row(expense.payerId).waiting + amount);
      }
    });
  return Object.fromEntries(
    Object.entries(nets).map(([id, item]) => [id, { ...item, net: taka(item.paid - item.fromFund - item.share) }]),
  );
}

// Other expenses (coil, gas…) and the expense fund are kept apart from the meal month:
// they never change meal balances and aren't part of a month's report.
export function isOtherExpense(expense) {
  return isSharedExpense(expense) || isFundTopUp(expense);
}

// The expenses that affect people's meal balances this month. In fixed-rate months that's none
// (merchant payments come out of mess cash); in bazaar months it's bazaar/utility costs.
export function expensesForLedger(expenses = [], isCalculatedMonth = false) {
  return isCalculatedMonth ? expenses.filter((expense) => !isOtherExpense(expense)) : [];
}

export function calculateLedger({ 
  members = [], 
  mealEntries = [], 
  expenses = [], 
  deposits = [], 
  settings = {} 
}) {
  const ledger = members.reduce((acc, member) => {
    acc[member.id] = {
      memberId: member.id,
      name: member.name,
      deposits: 0,     /* Total advance deposits/contributions handed in */
      mealCount: 0,    /* Total meal boxes assigned to this member */
      owed: 0,         /* Total owed (Meals + Expense Share) */
      mealCost: 0,     /* Subtotal meal costs incurred */
      expenseCost: 0,  /* Subtotal utility/other shared expense costs */
      paidForMess: 0,  /* Shared costs this person paid from their own pocket */
      balance: 0,
    };
    return acc;
  }, {});
  const memberIds = new Set(members.map((member) => member.id));

  const ensure = (memberId) => {
    if (!memberIds.has(memberId)) return null;
    if (!ledger[memberId]) {
      ledger[memberId] = {
        memberId,
        name: memberId,
        deposits: 0,
        mealCount: 0,
        owed: 0,
        mealCost: 0,
        expenseCost: 0,
        paidForMess: 0,
        balance: 0,
      };
    }
    return ledger[memberId];
  };

  // 1. Sum up approved deposits/advances
  deposits
    .filter((d) => d.status === "approved")
    .forEach((d) => {
      const amount = taka(d.amount);
      const row = ensure(d.memberId);
      if (!row) return;
      row.deposits = taka(row.deposits + amount);
    });

  // 2. Process Meal Entries
  const calculatedRate = getCalculatedMealRate({ mealEntries, expenses, settings });
  mealEntries
    .filter((entry) => entry.status === "approved")
    .forEach((entry) => {
      const rateToUse = getMealRateMode(settings) === "calculated" ? calculatedRate : getMealEntryRate(entry, settings);
      const shares = splitMeal(entry, rateToUse);
      const eaters = entry.eaters || [];
      const portions = entry.portions || {};
      const hasPortions = eaters.some((memberId) => Number(portions[memberId]) > 0);
      const weights = Object.fromEntries(eaters.map((memberId) => [memberId, hasPortions ? Number(portions[memberId]) || 0 : 1]));
      const totalWeight = Object.values(weights).reduce((sum, value) => sum + value, 0);
      Object.entries(shares).forEach(([memberId, amount]) => {
        const row = ensure(memberId);
        if (!row) return;
        const mealCount = totalWeight > 0 ? (Number(entry.boxCount || 0) * (weights[memberId] || 0)) / totalWeight : 0;
        row.mealCount = taka(row.mealCount + mealCount);
        row.mealCost = taka(row.mealCost + amount);
        row.owed = taka(row.owed + amount);
      });
    });

  // 3. Process Expenses
  expenses
    .filter((expense) => expense.status === "approved")
    .forEach((expense) => {
      const isMealRateExpense = getMealRateMode(settings) === "calculated" && ["bazaar", "meal"].includes(expense.category);
      
      if (isMealRateExpense) return;
      // Other expenses and the expense fund are settled on their own page, not in meal balances.
      if (isOtherExpense(expense)) return;

      // Debit all participants for their share of the expense
      const shares = splitExpense(expense);
      Object.entries(shares).forEach(([memberId, share]) => {
        const row = ensure(memberId);
        if (!row) return;
        row.expenseCost = taka(row.expenseCost + share);
        row.owed = taka(row.owed + share);
      });
    });

  // 4. Finalize Net Balances
  // Balance = deposits + shared costs they paid - meal share - other expense share.
  Object.values(ledger).forEach((row) => {
    row.balance = taka(row.deposits + row.paidForMess - row.owed);
  });

  return ledger;
}

export function buildCycleSnapshot({ 
  members = [], 
  mealEntries = [], 
  expenses = [], 
  deposits = [], 
  settings = {} 
}) {
  const ledger = calculateLedger({ members, mealEntries, expenses: expenses.filter((expense) => !isOtherExpense(expense)), deposits, settings });
  
  const approvedMeals = mealEntries.filter((m) => m.status === "approved");
  // Other expenses and the expense fund are separate from the month, so they aren't in its report.
  const approvedExpenses = expenses.filter((expense) => expense.status === "approved" && !isOtherExpense(expense));
  const approvedDeposits = deposits.filter((deposit) => deposit.status === "approved");
  const calculatedRate = getCalculatedMealRate({ mealEntries, expenses, settings });
  const mealTotal = approvedMeals.reduce((sum, entry) => {
    const rateToUse = getMealRateMode(settings) === "calculated" ? calculatedRate : getMealEntryRate(entry, settings);
    return sum + Number(entry.boxCount || 0) * rateToUse;
  }, 0);

  return {
    totals: {
      meals: taka(mealTotal),
      expenses: taka(
        approvedExpenses.reduce((sum, expense) => sum + Number(expense.amount || 0), 0),
      ),
      deposits: taka(approvedDeposits.reduce((sum, deposit) => sum + Number(deposit.amount || 0), 0)),
      mealRateMode: getMealRateMode(settings),
      calculatedMealRate: calculatedRate,
      defaultMealRate: Number(settings?.mealRate) || 70,
    },
    meals: approvedMeals,
    expenses: approvedExpenses,
    deposits: approvedDeposits,
    ledger,
  };
}
