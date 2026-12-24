import { ForbiddenError, NotFoundError, Request, Response, test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { BUSINESS, LINES, SECRET, draft, sent, setUp, signIn } from "./fixtures";
import { AccountingInvoicesAction, InvoiceStatus, InvoiceWithLines, PaymentMethod } from "./models";
import invoiceLoad from "./pages/invoice";
import invoicesLoad from "./pages/invoices";
import payLoad from "./pages/pay";
import { findInvoice } from "./services";
import {
  addPayment,
  deleteDraft,
  deleteLine,
  saveInvoiceDetails,
  saveLine,
  sendInvoice,
  voidSentInvoice,
} from "./rpc";

const NO_ID = "00000000-0000-4000-8000-000000000000";

/* A request for an invoice that does not exist, and a response nothing
   reads. A refused function throws before it reads either. */
const REQUEST = { params: { id: NO_ID, token: "not-a-token" }, query: {} } as unknown as Request;

const RESPONSE = {} as unknown as Response;

const LINE = { description: "Design review", quantity: 1, unitPriceCents: 15000 };

const ACTIONS = [
  AccountingInvoicesAction.Read,
  AccountingInvoicesAction.Manage,
  AccountingInvoicesAction.Send,
  AccountingInvoicesAction.RecordPayment,
  AccountingInvoicesAction.Void,
];

/* Every function a browser can reach, under the action it passes to the
   authorize hook. */
const GUARDED: Record<AccountingInvoicesAction, Record<string, () => unknown>> = {
  [AccountingInvoicesAction.Read]: {
    "invoices load": () => invoicesLoad(REQUEST, RESPONSE),
    "invoice load": () => invoiceLoad(REQUEST, RESPONSE),
  },

  [AccountingInvoicesAction.Manage]: {
    saveLine: () => saveLine(NO_ID, LINE),
    deleteLine: () => deleteLine(NO_ID, NO_ID),
    deleteDraft: () => deleteDraft(NO_ID),
    saveInvoiceDetails: () => saveInvoiceDetails(NO_ID, { notes: "Net 30." }),
  },

  [AccountingInvoicesAction.Send]: {
    sendInvoice: () => sendInvoice(NO_ID),
  },

  [AccountingInvoicesAction.RecordPayment]: {
    addPayment: () => addPayment({ invoiceId: NO_ID, amountCents: 100, method: PaymentMethod.Check }),
  },

  [AccountingInvoicesAction.Void]: {
    voidSentInvoice: () => voidSentInvoice(NO_ID),
  },
};

/* Configures the package with a hook that refuses one action and allows the
   other four. */
function refuse(refused: AccountingInvoicesAction): void {
  signIn();

  configure({ tokenSecret: SECRET }, {
    authorize: (action) => {
      if (action === refused) {
        throw new ForbiddenError(`refused ${AccountingInvoicesAction[action]}`);
      }

      return true;
    },
  });
}

/* Checks that a hook which refuses one action refuses every function of
   that action, and no function of another action. A function that is
   allowed goes on to look for the invoice, which does not exist, so it
   throws a NotFoundError and never a ForbiddenError. The invoices list is
   the one that returns. A call made through this table is not awaited by
   the build, so it is awaited here. */
async function refusesOnly(refused: AccountingInvoicesAction): Promise<void> {
  refuse(refused);

  for (const [name, call] of Object.entries(GUARDED[refused])) {
    const err = throws(call);

    assert(err instanceof ForbiddenError, `${name} threw ${err}`);
    equal(err.message, `refused ${AccountingInvoicesAction[refused]}`);
  }

  for (const action of ACTIONS) {
    if (action === refused) {
      continue;
    }

    for (const [name, call] of Object.entries(GUARDED[action])) {
      if (name === "invoices load") {
        await call();

        continue;
      }

      const err = throws(call);

      // An rpc that returns the invoice also asks Read. deleteDraft returns nothing.
      if (refused === AccountingInvoicesAction.Read && name !== "deleteDraft") {
        assert(err instanceof ForbiddenError, `${name} returns the invoice, and threw ${err}`);
        equal(err.message, "refused Read");

        continue;
      }

      assert(err instanceof NotFoundError, `${name} was allowed, and then threw ${err}`);
    }
  }
}

/* The functions of each action, aimed at a real draft and a real sent
   invoice, so a function that was wrongly allowed would write a row. */
function aimed(made: InvoiceWithLines, issued: InvoiceWithLines): Record<AccountingInvoicesAction, (() => unknown)[]> {
  return {
    [AccountingInvoicesAction.Read]: [
      () => invoicesLoad(REQUEST, RESPONSE),
      () => invoiceLoad({ params: { id: made.id }, query: {} } as unknown as Request, RESPONSE),
    ],

    [AccountingInvoicesAction.Manage]: [
      () => saveLine(made.id, LINE),
      () => saveLine(made.id, { ...LINE, id: made.lines[0].id }),
      () => deleteLine(made.id, made.lines[0].id),
      () => saveInvoiceDetails(made.id, { notes: "Net 30." }),
      () => deleteDraft(made.id),
    ],

    [AccountingInvoicesAction.Send]: [
      () => sendInvoice(made.id),
      () => sendInvoice(issued.id),
    ],

    [AccountingInvoicesAction.RecordPayment]: [
      () => addPayment({ invoiceId: issued.id, amountCents: 100, method: PaymentMethod.Check }),
    ],

    [AccountingInvoicesAction.Void]: [
      () => voidSentInvoice(issued.id),
    ],
  };
}

/* What the database holds for the two invoices: status, lines, notes and
   payments. It is the same before and after a refused call. */
function stored(made: InvoiceWithLines, issued: InvoiceWithLines): unknown {
  const draftNow = findInvoice(made.id);
  const sentNow = findInvoice(issued.id);

  return {
    draft: [draftNow.status, draftNow.notes, draftNow.lines.map((line) => [line.id, line.quantity])],
    sent: [sentNow.status, sentNow.payments.length, sentNow.lines.length],
  };
}

test("authorize", () => {
  test("a hook that refuses Read refuses the two load functions and every rpc that returns the invoice", async () => {
    await refusesOnly(AccountingInvoicesAction.Read);
  });

  test("a hook that refuses Manage refuses the four rpcs that change a draft and nothing else", async () => {
    await refusesOnly(AccountingInvoicesAction.Manage);
  });

  test("a hook that refuses Send refuses sendInvoice and nothing else", async () => {
    await refusesOnly(AccountingInvoicesAction.Send);
  });

  test("a hook that refuses RecordPayment refuses addPayment and nothing else", async () => {
    await refusesOnly(AccountingInvoicesAction.RecordPayment);
  });

  test("a hook that refuses Void refuses voidSentInvoice and nothing else", async () => {
    await refusesOnly(AccountingInvoicesAction.Void);
  });

  test("with no hook, every function of every action refuses", () => {
    signIn();
    configure({ tokenSecret: SECRET });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(GUARDED[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
        assert(err.message.includes("pass an authorize function"), `${name} names the missing hook`);
      }
    }
  });

  test("a hook that returns a promise that rejects refuses", () => {
    signIn();

    configure({ tokenSecret: SECRET }, {
      authorize: async () => {
        await Promise.resolve();

        throw new ForbiddenError("refused after a lookup");
      },
    });

    equal(throws(() => invoicesLoad(REQUEST, RESPONSE)).message, "refused after a lookup");
    equal(throws(() => voidSentInvoice(NO_ID)).message, "refused after a lookup");
  });

  test("an async hook that rejects for an action refuses every function of it, and nothing is written", () => {
    let sentTo = 0;

    setUp();

    const made = draft(LINES);
    const issued = sent();
    const before = stored(made, issued);
    const calls = aimed(made, issued);

    for (const refused of ACTIONS) {
      configure({ tokenSecret: SECRET }, {
        authorize: async (action) => {
          await Promise.resolve();

          if (action === refused) {
            throw new ForbiddenError(`refused ${AccountingInvoicesAction[action]}`);
          }

          return true;
        },
        sendInvoice: () => {
          sentTo++;

          return true;
        },
      });

      for (const call of calls[refused]) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `a ${AccountingInvoicesAction[refused]} call threw ${err}`);
        equal(err.message, `refused ${AccountingInvoicesAction[refused]}`);
      }

      equal(stored(made, issued), before, `nothing was written while ${AccountingInvoicesAction[refused]} was refused`);
    }

    equal(sentTo, 0, "the sendInvoice hook was never called");
  });

  test("a hook that returns nothing is refused by every function of every action, and nothing is written", () => {
    setUp();

    const made = draft(LINES);
    const issued = sent();
    const before = stored(made, issued);
    const calls = aimed(made, issued);

    // An app written for the old rule: its hook checks and returns nothing.
    configure({ tokenSecret: SECRET }, { authorize: (() => {}) as unknown as () => boolean });

    for (const action of ACTIONS) {
      for (const call of calls[action]) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `a ${AccountingInvoicesAction[action]} call threw ${err}`);
      }
    }

    equal(stored(made, issued), before);
  });

  test("an async hook that returns true is allowed", () => {
    signIn();

    configure({ tokenSecret: SECRET, business: BUSINESS }, {
      authorize: async () => {
        await Promise.resolve();

        return true;
      },
    });

    const made = draft(LINES);
    const result = sendInvoice(made.id);

    equal(result.invoice.status, InvoiceStatus.Sent);
    equal(invoicesLoad(REQUEST, RESPONSE).title, "Invoices");
  });

  test("an async hook that returns false is refused by every function of every action, and nothing is written", () => {
    setUp();

    const made = draft(LINES);
    const issued = sent();
    const before = stored(made, issued);
    const calls = aimed(made, issued);

    configure({ tokenSecret: SECRET }, {
      authorize: async () => {
        await Promise.resolve();

        return false;
      },
    });

    for (const action of ACTIONS) {
      for (const call of calls[action]) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `a ${AccountingInvoicesAction[action]} call threw ${err}`);
      }
    }

    equal(stored(made, issued), before);
  });

  test("a hook that takes no argument allows every action", () => {
    let asked = 0;

    signIn();

    configure({ tokenSecret: SECRET }, {
      authorize: () => {
        asked++;

        return true;
      },
    });

    invoicesLoad(REQUEST, RESPONSE);
    throws(() => saveLine(NO_ID, LINE));
    throws(() => sendInvoice(NO_ID));
    throws(() => addPayment({ invoiceId: NO_ID, amountCents: 100, method: PaymentMethod.Check }));
    throws(() => voidSentInvoice(NO_ID));

    // The page asks once. Each of the four rpcs asks for its action and for Read.
    equal(asked, 9);
  });

  test("the pay load function never asks the hook: a bad token is not found, with or without a hook", () => {
    let asked = 0;

    configure({ tokenSecret: SECRET });

    assert(throws(() => payLoad(REQUEST, RESPONSE)) instanceof NotFoundError, "with no hook it is not found");

    configure({ tokenSecret: SECRET }, {
      authorize: () => {
        asked++;

        throw new ForbiddenError("refused");
      },
    });

    assert(throws(() => payLoad(REQUEST, RESPONSE)) instanceof NotFoundError, "with a hook that refuses it is not found");
    equal(asked, 0);
  });
});
