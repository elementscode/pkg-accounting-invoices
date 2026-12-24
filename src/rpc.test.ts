import { ForbiddenError, NotFoundError, test, assert, equal, throws } from "@elements/app";
import { LINES, draft, setUp } from "./fixtures";
import { AccountingInvoicesAction, Line, NewLine, NewPayment, PaymentMethod } from "./models";
import {
  addPayment,
  deleteDraft,
  deleteLine,
  saveInvoiceDetails,
  saveLine,
  sendInvoice,
  voidSentInvoice,
} from "./rpc";
import { findInvoice } from "./services";

/* What a browser can send in place of a line: the three fields the page
   sends, and a source the page never sends. */
function withSource(source: string, sourceId: string): NewLine {
  return { description: "Design review", quantity: 2, unitPriceCents: 15000, source, sourceId };
}

/* The parts of a stored line a browser must not be able to change. */
function sourceOf(line: Line | undefined): unknown {
  return [line?.invoiceId, line?.source, line?.sourceId];
}

test("rpc", () => {
  test("saveLine stores the description, the quantity and the unit price, and no source a browser sends", () => {
    setUp();

    const made = draft([]);
    const saved = saveLine(made.id, withSource("task", "time-billed-on-another-invoice"));

    equal(saved.lines.length, 1);
    equal(sourceOf(saved.lines[0]), [made.id, null, null]);
    equal([saved.lines[0].description, saved.lines[0].quantity, saved.lines[0].unitPriceCents], ["Design review", 2, 15000]);
  });

  test("saveLine with an id changes the three fields and keeps the line's source", () => {
    setUp();

    const made = draft(LINES);
    const billed = made.lines[0];
    const plain = made.lines[1];

    saveLine(made.id, { ...withSource("task", "stolen"), id: billed.id });
    saveLine(made.id, { ...withSource("task", "stolen"), id: plain.id });

    const now = findInvoice(made.id);

    equal(sourceOf(now.lines[0]), [made.id, "task", "task-1"]);
    equal(sourceOf(now.lines[1]), [made.id, null, null]);
    equal(now.lines.map((line) => line.quantity), [2, 2]);
  });

  test("a line a browser added and then deleted reports no source to onLineRemoved", () => {
    const removed: Line[] = [];

    setUp({
      onLineRemoved: (line) => {
        removed.push(line);
      },
    });

    const made = draft([]);
    const saved = saveLine(made.id, withSource("task", "time-billed-on-another-invoice"));

    deleteLine(made.id, saved.lines[0].id);

    equal(removed.map((line) => [line.source, line.sourceId]), [[null, null]]);
  });

  test("saveLine and deleteLine refuse a line of another invoice, and that line is unchanged", () => {
    const removed: Line[] = [];

    setUp({
      onLineRemoved: (line) => {
        removed.push(line);
      },
    });

    const mine = draft(LINES);
    const theirs = draft(LINES);
    const line = theirs.lines[0];

    const changed = throws(() => saveLine(mine.id, { description: "Changed", quantity: 99, unitPriceCents: 1, id: line.id }));
    const deleted = throws(() => deleteLine(mine.id, line.id));

    assert(changed instanceof NotFoundError, `saveLine threw ${changed}`);
    assert(deleted instanceof NotFoundError, `deleteLine threw ${deleted}`);

    const now = findInvoice(theirs.id);

    equal(now.lines.length, 2);
    equal([now.lines[0].description, now.lines[0].quantity], [line.description, line.quantity]);
    equal(removed.length, 0);
  });

  test("an rpc that returns the invoice asks Read first: without Read it refuses and writes nothing", () => {
    setUp();

    const made = draft(LINES);
    const issued = sendInvoice(draft(LINES).id).invoice;
    const emptied = draft(LINES);

    const stored = () => {
      const draftNow = findInvoice(made.id);
      const sentNow = findInvoice(issued.id);

      return [draftNow.status, draftNow.notes, draftNow.lines.length, sentNow.status, sentNow.payments.length];
    };

    const before = stored();

    // A user who may do everything but read the invoices.
    setUp({ authorize: (action) => action !== AccountingInvoicesAction.Read });

    const calls: Record<string, () => unknown> = {
      saveLine: () => saveLine(made.id, { description: "Design", quantity: 1, unitPriceCents: 100 }),
      deleteLine: () => deleteLine(made.id, made.lines[0].id),
      saveInvoiceDetails: () => saveInvoiceDetails(made.id, { notes: "Net 30." }),
      sendInvoice: () => sendInvoice(made.id),
      addPayment: () => addPayment({ invoiceId: issued.id, amountCents: 100, method: PaymentMethod.Check }),
      voidSentInvoice: () => voidSentInvoice(issued.id),
    };

    for (const [name, call] of Object.entries(calls)) {
      const err = throws(call);

      assert(err instanceof ForbiddenError, `${name} threw ${err}`);
    }

    equal(stored(), before);

    // deleteDraft returns nothing, so Manage alone allows it.
    deleteDraft(emptied.id);
    assert(throws(() => findInvoice(emptied.id)) instanceof NotFoundError, "the draft was deleted");
  });

  test("saveInvoiceDetails and addPayment take only their named fields", () => {
    setUp();

    const made = draft(LINES);
    const details = { dueOn: "2027-01-31", notes: "Net 30.", status: "sent", number: 1, clientId: made.id };
    const saved = saveInvoiceDetails(made.id, details);

    equal([saved.dueOn, saved.notes, saved.status, saved.number, saved.clientId], [
      "2027-01-31",
      "Net 30.",
      made.status,
      made.number,
      made.clientId,
    ]);

    const other = draft(LINES);

    sendInvoice(made.id);

    const payment = {
      invoiceId: made.id,
      amountCents: 100,
      method: PaymentMethod.Check,
      note: "Check 4410",
      id: other.id,
      createdAt: "2001-01-01",
    } as NewPayment;

    const paid = addPayment(payment);

    equal(paid.payments.length, 1);
    equal([paid.payments[0].invoiceId, paid.payments[0].amountCents, paid.payments[0].note], [made.id, 100, "Check 4410"]);
    assert(paid.payments[0].id !== other.id, "the payment's id is the database's");
    equal(findInvoice(other.id).payments.length, 0);
  });
});
