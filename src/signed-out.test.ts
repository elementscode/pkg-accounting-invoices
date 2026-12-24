import { AuthError, NotFoundError, Request, Response, session, test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { BUSINESS, LINES, SECRET, draft, newClientId, sent, setUp } from "./fixtures";
import { InvoiceWithLines, PaymentMethod } from "./models";
import invoiceLoad from "./pages/invoice";
import invoicesLoad from "./pages/invoices";
import payLoad from "./pages/pay";
import { Pay } from "./pages/pay/template";
import * as rpc from "./rpc";
import { findInvoice, recordPayment } from "./services";
import { invoiceToken } from "./tokens";

const RESPONSE = {} as unknown as Response;

const LINE = { description: "Design review", quantity: 1, unitPriceCents: 15000 };

function request(params: Record<string, string>): Request {
  return { params, query: {}, headers: {} } as unknown as Request;
}

/* Every `@rpc` function of the package by its name, aimed at a real draft
   and a real sent invoice, so one that was wrongly allowed would write. */
function rpcCalls(made: InvoiceWithLines, issued: InvoiceWithLines): Record<string, (() => unknown)[]> {
  return {
    saveLine: [
      () => rpc.saveLine(made.id, LINE),
      () => rpc.saveLine(made.id, { ...LINE, id: made.lines[0].id }),
    ],
    deleteLine: [() => rpc.deleteLine(made.id, made.lines[0].id)],
    deleteDraft: [() => rpc.deleteDraft(made.id)],
    saveInvoiceDetails: [() => rpc.saveInvoiceDetails(made.id, { notes: "Net 30." })],
    sendInvoice: [() => rpc.sendInvoice(made.id), () => rpc.sendInvoice(issued.id)],
    addPayment: [() => rpc.addPayment({ invoiceId: issued.id, amountCents: 100, method: PaymentMethod.Check })],
    voidSentInvoice: [() => rpc.voidSentInvoice(issued.id)],
  };
}

/* The load function of every page folder that needs a user, by the folder's name. */
function pageCalls(made: InvoiceWithLines): Record<string, () => unknown> {
  return {
    invoices: () => invoicesLoad(request({}), RESPONSE),
    invoice: () => invoiceLoad(request({ id: made.id }), RESPONSE),
  };
}

/* The page folders a person opens without signing in. */
const PUBLIC_PAGES = ["pay"];

/* What the database holds for the two invoices. */
function stored(made: InvoiceWithLines, issued: InvoiceWithLines): unknown {
  const draftNow = findInvoice(made.id);
  const sentNow = findInvoice(issued.id);

  return {
    draft: [draftNow.status, draftNow.notes, draftNow.lines.map((line) => [line.id, line.quantity])],
    sent: [sentNow.status, sentNow.payments.length, sentNow.lines.length],
  };
}

test("nobody signed in", () => {
  test("the table of this test names every @rpc function and every page of the package", () => {
    const made = draft(LINES);
    const issued = sent();

    equal(Object.keys(rpcCalls(made, issued)).sort(), Object.keys(rpc).filter((name) => !name.endsWith("Async")).sort());
    equal([...Object.keys(pageCalls(made)), ...PUBLIC_PAGES].sort(), ["invoice", "invoices", "pay"]);
  });

  test("with a hook that allows everything, every rpc and page load refuses, asks no hook and writes nothing", () => {
    let asked = 0;
    let sentTo = 0;

    setUp();

    const made = draft(LINES);
    const issued = sent();
    const before = stored(made, issued);

    session.logout();

    configure({ tokenSecret: SECRET, business: BUSINESS }, {
      authorize: () => {
        asked++;

        return true;
      },
      sendInvoice: () => {
        sentTo++;

        return true;
      },
    });

    const calls: [string, () => unknown][] = [];

    for (const [name, each] of Object.entries(rpcCalls(made, issued))) {
      for (const call of each) {
        calls.push([name, call]);
      }
    }

    for (const [name, call] of Object.entries(pageCalls(made))) {
      calls.push([`the ${name} page`, call]);
    }

    for (const [name, call] of calls) {
      const err = throws(call);

      assert(err instanceof AuthError, `${name} threw ${err}`);
      equal((err as Error & { statusCode?: number }).statusCode, 401, `${name} is a 401`);
    }

    equal(asked, 0, "the hook was never asked");
    equal(sentTo, 0, "the sendInvoice hook was never called");
    equal(stored(made, issued), before);
  });

  test("the public page opens its one invoice by the signed token, and nothing by any other", () => {
    let asked = 0;

    setUp();

    const issued = sent();
    const token = invoiceToken(issued.id);

    session.logout();

    configure({ tokenSecret: SECRET, business: BUSINESS }, {
      authorize: () => {
        asked++;

        return true;
      },
    });

    equal(payLoad(request({ token }), RESPONSE).invoice.number, issued.number);
    assert(throws(() => payLoad(request({ token: issued.id }), RESPONSE)) instanceof NotFoundError, "the id alone");
    assert(throws(() => payLoad(request({ token: `${issued.id}.` }), RESPONSE)) instanceof NotFoundError, "no signature");
    assert(throws(() => payLoad(request({}), RESPONSE)) instanceof NotFoundError, "no token");
    equal(asked, 0);
  });

  test("the public page is given the fields its sheet prints, and no staff note, client id or line source", () => {
    setUp();

    const clientId = newClientId();
    const issued = sent("2026-11-02", undefined, clientId);

    recordPayment({
      invoiceId: issued.id,
      amountCents: 5000,
      paidOn: "2026-11-20",
      method: PaymentMethod.Check,
      note: "Staff only: client disputes the rest",
    });

    const stored = findInvoice(issued.id);
    const data = payLoad(request({ token: invoiceToken(issued.id) }), RESPONSE);
    const sentToBrowser = JSON.stringify(data);

    for (const secret of ["Staff only", clientId, "task-1", stored.lines[0].id, stored.payments[0].id]) {
      assert(!sentToBrowser.includes(secret), `the page's data has ${secret}`);
    }

    equal(Object.keys(data.invoice).sort(), [
      "balanceCents",
      "billToCity",
      "billToCountry",
      "billToEmail",
      "billToLine1",
      "billToLine2",
      "billToName",
      "billToPostalCode",
      "billToRegion",
      "currency",
      "dueOn",
      "issuedOn",
      "lines",
      "notes",
      "number",
      "paidCents",
      "paidOn",
      "payments",
      "status",
      "totalCents",
    ]);
    equal(Object.keys(data.invoice.lines[0]).sort(), ["amountCents", "description", "position", "quantity", "unitPriceCents"]);
    equal(Object.keys(data.invoice.payments[0]).sort(), ["amountCents", "method", "paidOn"]);

    // The page still draws the whole sheet from it.
    const page = new Pay({ data }).toHtml();

    assert(page.includes("Design review"), "a line");
    assert(page.includes("Payment, Nov 20, 2026, check"), "the payment");
    assert(page.includes("$1,700.00"), "the balance");
    assert(!page.includes("Staff only"), "no staff note");
  });
});
