import { describe, expect, it } from "vitest";
import { calculateLedger, getCalculatedMealRate, splitExpense, splitMeal } from "./calculations";

const members = [
  { id: "rumi", name: "Rumi" },
  { id: "sami", name: "Sami" },
  { id: "nabil", name: "Nabil" },
  { id: "tuhin", name: "Tuhin" },
];

describe("meal splitting", () => {
  it("splits two 70 taka boxes among four eaters", () => {
    expect(
      splitMeal({
        boxCount: 2,
        rate: 70,
        eaters: ["rumi", "sami", "nabil", "tuhin"],
      }),
    ).toEqual({ rumi: 35, sami: 35, nabil: 35, tuhin: 35 });
  });

  it("charges one full meal to one eater", () => {
    expect(splitMeal({ boxCount: 1, rate: 70, eaters: ["rumi"] })).toEqual({ rumi: 70 });
  });

  it("splits by portion weights when overrides exist", () => {
    expect(
      splitMeal({
        boxCount: 2,
        rate: 70,
        eaters: ["rumi", "sami", "nabil"],
        portions: { rumi: 1, sami: 0.5, nabil: 1.5 },
      }),
    ).toEqual({ rumi: 46.67, sami: 23.33, nabil: 70 });
  });
});

describe("expense and ledger calculation", () => {
  it("splits bazaar expense and credits payer", () => {
    expect(
      splitExpense({
        amount: 300,
        payerId: "rumi",
        participants: ["rumi", "sami", "nabil"],
      }),
    ).toEqual({ rumi: 100, sami: 100, nabil: 100 });
  });

  it("combines deposits, meals, and expenses into net balances", () => {
    const ledger = calculateLedger({
      members,
      mealEntries: [
        {
          status: "approved",
          boxCount: 2,
          rate: 70,
          eaters: ["rumi", "sami", "nabil", "tuhin"],
        },
      ],
      expenses: [
        {
          status: "approved",
          amount: 300,
          payerId: "rumi",
          participants: ["rumi", "sami", "nabil"],
        },
      ],
    });

    expect(ledger.rumi.balance).toBe(-135);
    expect(ledger.sami.balance).toBe(-135);
    expect(ledger.nabil.balance).toBe(-135);
    expect(ledger.tuhin.balance).toBe(-35);
  });

  it("uses each approved meal entry rate when the month is static", () => {
    const ledger = calculateLedger({
      members,
      settings: { mealRateMode: "static", mealRate: 70 },
      mealEntries: [
        {
          status: "approved",
          boxCount: 2,
          rate: 70,
          eaters: ["rumi", "sami"],
        },
        {
          status: "approved",
          boxCount: 2,
          rate: 90,
          eaters: ["rumi", "sami"],
        },
      ],
    });

    expect(ledger.rumi.mealCost).toBe(160);
    expect(ledger.sami.mealCost).toBe(160);
  });

  it("calculates meal rate from approved meal expenses and ordered meals", () => {
    const ledger = calculateLedger({
      members,
      settings: { mealRateMode: "calculated", mealRate: 70 },
      mealEntries: [
        {
          status: "approved",
          boxCount: 2,
          eaters: ["rumi", "sami"],
        },
        {
          status: "approved",
          boxCount: 2,
          eaters: ["sami", "nabil"],
        },
      ],
      expenses: [
        {
          status: "approved",
          category: "bazaar",
          amount: 320,
          payerId: "mess_cash",
          participants: [],
        },
      ],
    });

    expect(ledger.rumi.mealCost).toBe(80);
    expect(ledger.sami.mealCost).toBe(160);
    expect(ledger.nabil.mealCost).toBe(80);
    expect(ledger.rumi.expenseCost).toBe(0);
  });

  it("counts merchant meal payments as calculated meal cost", () => {
    const ledger = calculateLedger({
      members,
      settings: { mealRateMode: "calculated", mealRate: 70 },
      mealEntries: [
        {
          status: "approved",
          boxCount: 4,
          eaters: ["rumi", "sami"],
        },
      ],
      expenses: [
        {
          status: "approved",
          category: "meal",
          amount: 400,
          payerId: "mess_cash",
          participants: [],
        },
      ],
    });

    expect(ledger.rumi.mealCost).toBe(200);
    expect(ledger.sami.mealCost).toBe(200);
  });

  it("credits approved advances deposits to member balances", () => {
    const ledger = calculateLedger({
      members,
      deposits: [
        {
          status: "approved",
          memberId: "rumi",
          amount: 5000,
        },
        {
          status: "pending",
          memberId: "sami",
          amount: 3000,
        },
      ],
      mealEntries: [
        {
          status: "approved",
          boxCount: 2,
          rate: 100,
          eaters: ["rumi"],
        },
      ],
    });

    expect(ledger.rumi.deposits).toBe(5000);
    expect(ledger.sami.deposits).toBe(0);
    expect(ledger.rumi.balance).toBe(4800);
  });

  it("supports groceries paid from Mess Cash fund", () => {
    const ledger = calculateLedger({
      members,
      settings: { mealRateMode: "calculated", mealRate: 80 },
      deposits: [
        {
          status: "approved",
          memberId: "rumi",
          amount: 2000,
        },
        {
          status: "approved",
          memberId: "sami",
          amount: 2000,
        },
      ],
      mealEntries: [
        {
          status: "approved",
          boxCount: 40,
          rate: 80,
          eaters: ["rumi", "sami"],
        },
      ],
      expenses: [
        {
          status: "approved",
          category: "bazaar",
          amount: 3200,
          payerId: "mess_cash",
          participants: ["rumi", "sami"],
        },
      ],
    });

    expect(ledger.rumi.balance).toBe(400);
    expect(ledger.sami.balance).toBe(400);
  });
});

import { cleanMealCount } from "./calculations";

describe("meal count rounding", () => {
  it("treats thirds rounding dust as the whole or half number", () => {
    expect(cleanMealCount(3.01)).toBe(3);
    expect(cleanMealCount(2.99)).toBe(3);
    expect(cleanMealCount(1.98)).toBe(2);
    expect(cleanMealCount(2.51)).toBe(2.5);
  });

  it("keeps real fractional counts", () => {
    expect(cleanMealCount(2.25)).toBe(2.25);
    expect(cleanMealCount(0)).toBe(0);
  });

  it("charges ordered × rate however the shares round", () => {
    const shares = splitMeal({ boxCount: cleanMealCount(3.01), rate: 80, eaters: ["a", "b", "c"], portions: { a: 0.67, b: 0.67, c: 1.67 } });
    const total = Object.values(shares).reduce((sum, value) => sum + value, 0);
    expect(Math.round(total)).toBe(240);
  });
});

import { expensesForLedger } from "./calculations";

describe("shared mess expenses", () => {
  const people = [
    { id: "rumi", name: "Rumi" },
    { id: "sami", name: "Sami" },
    { id: "nabil", name: "Nabil" },
  ];
  const coil = { status: "approved", category: "shared", title: "Mosquito coil", amount: 100, payerId: "rumi", splitMethod: "equal", participants: ["rumi", "sami", "nabil"] };

  it("splits equally and the shares add up exactly", () => {
    const shares = splitExpense(coil);
    expect(Object.values(shares).reduce((sum, value) => sum + value, 0)).toBeCloseTo(100, 2);
  });

  it("never changes meal balances, however it was paid", () => {
    for (const payerId of ["rumi", "mess_cash", "expense_fund"]) {
      const ledger = calculateLedger({ members: people, expenses: [{ ...coil, payerId }] });
      expect(ledger.rumi.balance).toBe(0);
      expect(ledger.sami.balance).toBe(0);
    }
  });

  it("is left out of the meal ledger in both kinds of month", () => {
    const merchant = { status: "approved", category: "meal", amount: 500, payerId: "mess_cash", participants: [] };
    const utility = { status: "approved", category: "utility", amount: 300, payerId: "mess_cash", participants: ["rumi"] };
    expect(expensesForLedger([coil, merchant], false)).toEqual([]);
    expect(expensesForLedger([coil, merchant, utility], true)).toEqual([merchant, utility]);
  });

  it("does not change the meal rate", () => {
    const meals = [{ status: "approved", boxCount: 10, rate: 80, eaters: ["rumi"] }];
    const settings = { mealRateMode: "calculated", mealRate: 70 };
    const bazaar = { status: "approved", category: "bazaar", amount: 800 };
    expect(getCalculatedMealRate({ mealEntries: meals, expenses: [bazaar, coil], settings })).toBe(80);
  });

  it("ignores pending shared costs", () => {
    const ledger = calculateLedger({ members: people, expenses: [{ ...coil, status: "pending" }] });
    expect(ledger.sami.balance).toBe(0);
  });
});

import { splitSharedBetween } from "./calculations";

describe("shared costs split between everyone in the month", () => {
  it("uses the month's members, not the saved list", () => {
    const [shared, bazaar] = splitSharedBetween(
      [
        { id: "a", category: "shared", amount: 90, participants: ["rumi"] },
        { id: "b", category: "bazaar", amount: 50, participants: [] },
      ],
      ["rumi", "sami", "nabil"],
    );
    expect(shared.participants).toEqual(["rumi", "sami", "nabil"]);
    expect(bazaar.participants).toEqual([]);
  });
});

import { expenseFundBalance } from "./calculations";

describe("expense fund from basa vara", () => {
  const members = [{ id: "rumi", name: "Rumi" }, { id: "sami", name: "Sami" }];
  const expenses = [
    { id: "f1", category: "fund", amount: 1500, status: "approved" },
    { id: "e1", category: "shared", amount: 200, payerId: "expense_fund", participants: ["rumi", "sami"], status: "approved" },
    { id: "e2", category: "shared", amount: 100, payerId: "rumi", participants: ["rumi", "sami"], status: "approved" },
    { id: "f2", category: "fund", amount: 500, status: "pending" },
  ];

  it("tracks the fund balance from approved top-ups and fund-paid costs", () => {
    expect(expenseFundBalance(expenses)).toBe(1300);
  });

  it("never touches meal balances", () => {
    for (const calculated of [false, true]) {
      const ledger = calculateLedger({ members, expenses: expensesForLedger(expenses, calculated), settings: { mealRateMode: calculated ? "calculated" : "static" } });
      expect(ledger.rumi.balance).toBe(0);
      expect(ledger.sami.balance).toBe(0);
    }
    expect(calculateLedger({ members, expenses }).sami.balance).toBe(0);
  });
});

import { sharedCostNets } from "./calculations";

describe("expense summary per person", () => {
  const ids = ["rumi", "sami", "tamim", "nabil"];
  const base = { category: "shared", participants: ids, status: "approved" };

  it("a pocket-paid cost isn't split: only the payer is owed, until the fund repays", () => {
    const nets = sharedCostNets([{ ...base, id: "a", amount: 50, payerId: "rumi" }], ids);
    expect(nets.rumi).toEqual({ paid: 50, fromFund: 0, waiting: 50, share: 0, net: 50 });
    expect(nets.sami.net).toBe(0);
  });

  it("repaid from the fund settles the payer", () => {
    const nets = sharedCostNets([{ ...base, id: "a", amount: 50, payerId: "expense_fund", repaidTo: "rumi" }], ids);
    expect(nets.rumi).toEqual({ paid: 50, fromFund: 50, waiting: 0, share: 0, net: 0 });
  });

  it("split between everyone only when chosen", () => {
    const nets = sharedCostNets([{ ...base, id: "a", amount: 400, payerId: "rumi", splitShared: true }], ids);
    expect(nets.rumi.net).toBe(300);
    expect(nets.sami.net).toBe(-100);
    expect(nets.nabil.net).toBe(-100);
  });

  it("ignores pending and costs paid straight from the fund", () => {
    const nets = sharedCostNets(
      [
        { ...base, id: "a", amount: 80, payerId: "tamim", status: "pending" },
        { ...base, id: "b", amount: 999, payerId: "expense_fund" },
      ],
      ids,
    );
    expect(Object.values(nets).every((item) => item.net === 0)).toBe(true);
  });
});

import { buildCycleSnapshot } from "./calculations";

describe("month report leaves other expenses and the fund out", () => {
  it("keeps merchant payments only", () => {
    const ids = ["rumi", "sami"];
    const snapshot = buildCycleSnapshot({
      members: ids.map((id) => ({ id, name: id })),
      expenses: [
        { id: "f", category: "fund", amount: 1500, status: "approved" },
        { id: "a", category: "shared", amount: 200, payerId: "expense_fund", participants: ids, status: "approved" },
        { id: "b", category: "shared", amount: 100, payerId: "rumi", participants: ids, status: "approved" },
        { id: "m", category: "meal", amount: 4000, payerId: "mess_cash", participants: [], status: "approved" },
      ],
    });
    expect(snapshot.expenses.map((item) => item.id)).toEqual(["m"]);
    expect(snapshot.totals.expenses).toBe(4000);
    expect(snapshot.totals.expenseFund).toBeUndefined();
    expect(snapshot.ledger.sami.balance).toBe(0);
  });
});
