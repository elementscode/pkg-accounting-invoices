import { ForbiddenError, NotFoundError, Request, Response, test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { SECRET } from "./fixtures";
import { AccountingInvoicesAction, PaymentMethod } from "./models";
import invoiceLoad from "./pages/invoice";
import invoicesLoad from "./pages/invoices";
import payLoad from "./pages/pay";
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
  configure({ tokenSecret: SECRET }, {
    authorize: (action) => {
      if (action === refused) {
        throw new ForbiddenError(`refused ${AccountingInvoicesAction[action]}`);
      }
    },
  });
}

/* Checks that a hook which refuses one action refuses every function of
   that action, and no function of another action. A function that is
   allowed goes on to look for the invoice, which does not exist, so it
   throws a NotFoundError and never a ForbiddenError. The invoices list is
   the one that returns. */
function refusesOnly(refused: AccountingInvoicesAction): void {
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
        call();

        continue;
      }

      const err = throws(call);

      assert(err instanceof NotFoundError, `${name} was allowed, and then threw ${err}`);
    }
  }
}

test("authorize", () => {
  test("a hook that refuses Read refuses the invoices and invoice load functions and nothing else", () => {
    refusesOnly(AccountingInvoicesAction.Read);
  });

  test("a hook that refuses Manage refuses the four rpcs that change a draft and nothing else", () => {
    refusesOnly(AccountingInvoicesAction.Manage);
  });

  test("a hook that refuses Send refuses sendInvoice and nothing else", () => {
    refusesOnly(AccountingInvoicesAction.Send);
  });

  test("a hook that refuses RecordPayment refuses addPayment and nothing else", () => {
    refusesOnly(AccountingInvoicesAction.RecordPayment);
  });

  test("a hook that refuses Void refuses voidSentInvoice and nothing else", () => {
    refusesOnly(AccountingInvoicesAction.Void);
  });

  test("with no hook, every function of every action refuses", () => {
    configure({ tokenSecret: SECRET });

    for (const action of ACTIONS) {
      for (const [name, call] of Object.entries(GUARDED[action])) {
        const err = throws(call);

        assert(err instanceof ForbiddenError, `${name} threw ${err}`);
      }
    }
  });

  test("a hook that returns a promise that rejects refuses", () => {
    configure({ tokenSecret: SECRET }, {
      authorize: async () => {
        await Promise.resolve();

        throw new ForbiddenError("refused after a lookup");
      },
    });

    equal(throws(() => invoicesLoad(REQUEST, RESPONSE)).message, "refused after a lookup");
    equal(throws(() => voidSentInvoice(NO_ID)).message, "refused after a lookup");
  });

  test("a hook that takes no argument allows every action", () => {
    let asked = 0;

    configure({ tokenSecret: SECRET }, {
      authorize: () => {
        asked++;
      },
    });

    invoicesLoad(REQUEST, RESPONSE);
    throws(() => saveLine(NO_ID, LINE));
    throws(() => sendInvoice(NO_ID));
    throws(() => addPayment({ invoiceId: NO_ID, amountCents: 100, method: PaymentMethod.Check }));
    throws(() => voidSentInvoice(NO_ID));

    equal(asked, ACTIONS.length);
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
