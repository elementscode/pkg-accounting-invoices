import { AuthError, ForbiddenError, Request, Response, session, test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { BUSINESS, LINES, SECRET, draft } from "./fixtures";
import { AccountingInvoicesAction, PaymentMethod } from "./models";
import invoicesLoad from "./pages/invoices";
import { addPayment, saveLine, sendInvoice } from "./rpc";

/*
 * The README's `authorize` example, written here as the README prints it,
 * so the build type checks it and the tests below run it. `auth` stands in
 * for `@elements/auth`, which this package does not import: its
 * requireRoles does what that package's does, from a list of users the test
 * writes.
 */

const ROLES = new Map<string, string[]>();

const auth = {
  /* Throws AuthError for nobody, and ForbiddenError unless the signed-in user has every role. */
  requireRoles(roles: string[]): void {
    if (!session.isLoggedIn()) {
      throw new AuthError();
    }

    const held = ROLES.get(session.userId()) ?? [];

    if (!roles.every((role) => held.includes(role))) {
      throw new ForbiddenError();
    }
  },
};

function authorize(action: AccountingInvoicesAction): boolean {
  switch (action) {
    case AccountingInvoicesAction.Read:
      auth.requireRoles(["staff"]);

      return true;

    case AccountingInvoicesAction.Manage:
    case AccountingInvoicesAction.Send:
    case AccountingInvoicesAction.RecordPayment:
    case AccountingInvoicesAction.Void:
      auth.requireRoles(["staff", "finance"]);

      return true;

    default:
      return false;
  }
}

const ACTIONS = [
  AccountingInvoicesAction.Read,
  AccountingInvoicesAction.Manage,
  AccountingInvoicesAction.Send,
  AccountingInvoicesAction.RecordPayment,
  AccountingInvoicesAction.Void,
];

const REQUEST = { params: {}, query: {} } as unknown as Request;

const RESPONSE = {} as unknown as Response;

/* Signs in a new user who holds the roles. */
function signInWith(roles: string[]): void {
  const id = crypto.randomUUID();

  ROLES.set(id, roles);
  session.login(id);
}

test("the readme's authorize example", () => {
  test("it refuses nobody for every action, and the package's pages and rpcs with it", () => {
    for (const action of ACTIONS) {
      assert(throws(() => authorize(action)) instanceof AuthError, AccountingInvoicesAction[action]);
    }

    equal(authorize(99 as AccountingInvoicesAction), false, "an action it does not know");

    configure({ tokenSecret: SECRET, business: BUSINESS }, { authorize });

    assert(throws(() => invoicesLoad(REQUEST, RESPONSE)) instanceof AuthError, "the invoices page");
  });

  test("it refuses a signed-in user with no role for every action", () => {
    signInWith([]);
    configure({ tokenSecret: SECRET, business: BUSINESS }, { authorize });

    for (const action of ACTIONS) {
      assert(throws(() => authorize(action)) instanceof ForbiddenError, AccountingInvoicesAction[action]);
    }

    assert(throws(() => invoicesLoad(REQUEST, RESPONSE)) instanceof ForbiddenError, "the invoices page");
  });

  test("it allows staff to read and nothing else", () => {
    signInWith(["staff"]);
    configure({ tokenSecret: SECRET, business: BUSINESS }, { authorize });

    const made = draft(LINES);

    equal(invoicesLoad(REQUEST, RESPONSE).title, "Invoices");

    const refused = throws(() => saveLine(made.id, { description: "Design", quantity: 1, unitPriceCents: 100 }));

    assert(refused instanceof ForbiddenError, `saveLine threw ${refused}`);
    assert(throws(() => sendInvoice(made.id)) instanceof ForbiddenError, "sendInvoice");
  });

  test("it allows staff with the finance role every action", () => {
    signInWith(["staff", "finance"]);
    configure({ tokenSecret: SECRET, business: BUSINESS }, { authorize });

    for (const action of ACTIONS) {
      equal(authorize(action), true, AccountingInvoicesAction[action]);
    }

    const made = draft(LINES);

    equal(saveLine(made.id, { description: "Design", quantity: 1, unitPriceCents: 100 }).lines.length, 3);
    equal(sendInvoice(made.id).invoice.status, "sent");
    equal(addPayment({ invoiceId: made.id, amountCents: 100, method: PaymentMethod.Check }).payments.length, 1);
  });
});
