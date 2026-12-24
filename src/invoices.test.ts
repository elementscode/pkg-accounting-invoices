import { NotFoundError, ValidationError, test, assert, equal, throws } from "@elements/app";
import { invoiceEmailData } from "./email";
import { BILL_TO, LINES, draft, newClientId, pay, sent, setUp } from "./fixtures";
import {
  AgingBucket,
  InvoiceListFilter,
  InvoiceState,
  InvoiceStatus,
  PaymentMethod,
  addDays,
  agingOf,
  billToOf,
  dayOf,
  invoiceState,
  receivablesOf,
  todayOn,
} from "./models";
import {
  INVOICES_PAGE,
  addLine,
  aging,
  createInvoice,
  findInvoice,
  findInvoiceByNumber,
  invoicedByMonth,
  issueInvoice,
  latestBillToName,
  listInvoices,
  listInvoicesPage,
  owedByClient,
  paymentsBetween,
  receivables,
  recordPayment,
  removeDraft,
  removeLine,
  updateInvoiceDetails,
  updateLine,
  voidInvoice,
} from "./services";

const NO_ID = "00000000-0000-4000-8000-000000000000";

/* Checks that a function refuses with a message a person is shown. */
function refuses(call: () => unknown, words: string): void {
  const err = throws(call);

  assert(err instanceof ValidationError, `expected a ValidationError, got ${err}`);
  assert(err.message.includes(words), `expected "${words}" in: ${err.message}`);
}

function numbers(invoices: { number: number }[]): number[] {
  return invoices.map((invoice) => invoice.number);
}

/* One top-level test, so its groups run one after the other: each sets the
   package's hooks, which every test in the file shares. */
test("invoices", () => {
  test("drafts", () => {
    test("createInvoice makes a draft with its lines in the given order and no issue day", () => {
      setUp();

      const clientId = newClientId();
      const made = createInvoice({ clientId, billTo: BILL_TO, lines: LINES, notes: "Pay by bank transfer." });

      equal(made.status, InvoiceStatus.Draft);
      equal(made.clientId, clientId);
      equal(made.issuedOn, null);
      equal(made.dueOn, null);
      equal(made.sentAt, null);
      equal(made.currency, "USD");
      equal(made.notes, "Pay by bank transfer.");
      equal(billToOf(made), BILL_TO);
      equal(made.lines.map((line) => line.description), ["Design review", "Hosting setup"]);
      equal(made.lines.map((line) => line.position), [1, 2]);
      equal(made.lines.map((line) => line.amountCents), [150000, 25000]);
      equal(made.lines[0].source, "task");
      equal(made.lines[0].sourceId, "task-1");
      equal(made.lines[1].source, null);
      equal(made.totalCents, 175000);
      equal(made.paidCents, 0);
      equal(made.balanceCents, 0, "a draft owes nothing until it is sent");
      equal(made.paidOn, null);
      equal(made.payments, []);
      assert(made.lines.every((line) => line.id.length === 36), "each line has its id");
    });

    test("createInvoice stores an empty part of the bill-to as null and takes a currency and a due day", () => {
      setUp();

      const made = createInvoice({
        clientId: newClientId(),
        billTo: { ...BILL_TO, name: "  Northwind Outfitters ", line2: "", country: "  " },
        lines: [],
        dueOn: "2026-12-31",
        currency: "EUR",
        notes: " ",
      });

      equal(made.billToName, "Northwind Outfitters");
      equal(made.billToLine2, null);
      equal(made.billToCountry, null);
      equal(made.notes, null);
      equal(made.dueOn, "2026-12-31");
      equal(made.currency, "EUR");
      equal(made.lines, []);
      equal(made.totalCents, 0);
    });

    test("createInvoice refuses a bill-to with no name, a bad client id, a bad currency and a bad line", () => {
      setUp();

      const clientId = newClientId();

      refuses(() => createInvoice({ clientId, billTo: { ...BILL_TO, name: " " }, lines: [] }), "addressed to a name");
      refuses(() => createInvoice({ clientId: "northwind", billTo: BILL_TO, lines: [] }), "clientId must be the client's id, a UUID.");
      refuses(() => createInvoice({ clientId, billTo: BILL_TO, lines: [], currency: "usd" }), "three capital letters");
      refuses(() => createInvoice({ clientId, billTo: BILL_TO, lines: [], dueOn: "soon" }), "is not a day");

      refuses(() => createInvoice({
        clientId,
        billTo: BILL_TO,
        lines: [{ description: "Hours", quantity: 0, unitPriceCents: 100 }],
      }), "more than zero");

      equal(listInvoices({ clientId }), []);
    });

    test("the name an invoice is addressed to, which its email greets, is 200 characters at most", () => {
      const names: string[] = ["x".repeat(201)];

      setUp({ billTo: () => ({ ...BILL_TO, name: names[0] }) });

      const clientId = newClientId();

      refuses(() => createInvoice({ clientId, billTo: { ...BILL_TO, name: names[0] }, lines: [] }), "addressed to a name");
      equal(listInvoices({ clientId }), []);

      // The name the billTo hook answers when a draft is issued is held to the same maximum.
      const made = createInvoice({ clientId, billTo: BILL_TO, lines: LINES });

      refuses(() => issueInvoice(made.id), "addressed to a name");
      equal(findInvoice(made.id).status, InvoiceStatus.Draft);

      names[0] = "x".repeat(200);

      equal(createInvoice({ clientId, billTo: { ...BILL_TO, name: names[0] }, lines: [] }).billToName, names[0]);
      equal(issueInvoice(made.id).billToName, names[0]);
      equal(invoiceEmailData(findInvoice(made.id)).name.length, 200);
    });

    test("addLine puts a line at the end of a draft", () => {
      setUp();

      const made = draft();
      const line = addLine(made.id, { description: "Travel", quantity: 2.5, unitPriceCents: 8000 });

      equal(line.position, 3);
      equal(line.quantity, 2.5);
      equal(line.amountCents, 20000);
      equal(line.invoiceId, made.id);
      equal(findInvoice(made.id).totalCents, 195000);
    });

    test("addLine refuses a line with no description, a bad price or half a source", () => {
      setUp();

      const made = draft();

      refuses(() => addLine(made.id, { description: "", quantity: 1, unitPriceCents: 100 }), "description");
      refuses(() => addLine(made.id, { description: "Hours", quantity: 1, unitPriceCents: 10.5 }), "whole number of cents");
      refuses(() => addLine(made.id, { description: "Hours", quantity: 1, unitPriceCents: -1 }), "whole number of cents");
      refuses(() => addLine(made.id, { description: "Hours", quantity: 1, unitPriceCents: 1, source: "task" }), "together");
      equal(findInvoice(made.id).lines.length, 2);
    });

    test("updateLine changes only the parts it is given", () => {
      setUp();

      const made = draft();
      const changed = updateLine(made.lines[0].id, { quantity: 12 });

      equal(changed.quantity, 12);
      equal(changed.description, "Design review");
      equal(changed.amountCents, 180000);
      equal(changed.source, "task");

      const renamed = updateLine(made.lines[0].id, { description: "Design review and notes", unitPriceCents: 10000 });

      equal(renamed.description, "Design review and notes");
      equal(renamed.amountCents, 120000);
      equal(findInvoice(made.id).totalCents, 145000);
    });

    test("removeLine takes a line off a draft", () => {
      setUp();

      const made = draft();

      removeLine(made.lines[0].id);

      equal(findInvoice(made.id).lines.map((line) => line.description), ["Hosting setup"]);
      equal(findInvoice(made.id).totalCents, 25000);
    });

    test("the lines of a sent invoice cannot be added, changed or removed", () => {
      setUp();

      const made = sent();
      const line = { description: "Late addition", quantity: 1, unitPriceCents: 100 };

      refuses(() => addLine(made.id, line), "was issued");
      refuses(() => updateLine(made.lines[0].id, { quantity: 1 }), "was issued");
      refuses(() => removeLine(made.lines[0].id), "was issued");
      equal(findInvoice(made.id).totalCents, 175000);
    });

    test("a line or an invoice that does not exist is not found", () => {
      setUp();

      assert(throws(() => addLine(NO_ID, LINES[0])) instanceof NotFoundError, "addLine");
      assert(throws(() => updateLine(NO_ID, { quantity: 1 })) instanceof NotFoundError, "updateLine");
      assert(throws(() => removeLine("not-an-id")) instanceof NotFoundError, "removeLine");
      assert(throws(() => findInvoice(NO_ID)) instanceof NotFoundError, "findInvoice");
      assert(throws(() => findInvoice("42")) instanceof NotFoundError, "findInvoice with text that is no id");
      assert(throws(() => findInvoiceByNumber(-1)) instanceof NotFoundError, "findInvoiceByNumber");
      assert(throws(() => issueInvoice(NO_ID)) instanceof NotFoundError, "issueInvoice");
      assert(throws(() => voidInvoice(NO_ID)) instanceof NotFoundError, "voidInvoice");
      assert(throws(() => removeDraft(NO_ID)) instanceof NotFoundError, "removeDraft");
    });

    test("updateInvoiceDetails sets and clears the due day and the notes of a draft", () => {
      setUp();

      const made = draft();
      const dated = updateInvoiceDetails(made.id, { dueOn: "2026-12-31" });

      equal(dated.dueOn, "2026-12-31");
      equal(dated.notes, null);

      const noted = updateInvoiceDetails(made.id, { notes: "Pay by bank transfer." });

      equal(noted.dueOn, "2026-12-31");
      equal(noted.notes, "Pay by bank transfer.");

      const cleared = updateInvoiceDetails(made.id, { dueOn: "", notes: "" });

      equal(cleared.dueOn, null);
      equal(cleared.notes, null);
      refuses(() => updateInvoiceDetails(made.id, { dueOn: "tomorrow" }), "is not a day");
      refuses(() => updateInvoiceDetails(sent().id, { notes: "Changed" }), "was issued");
    });

    test("removeDraft deletes a draft with its lines and refuses a sent invoice", () => {
      setUp();

      const clientId = newClientId();
      const made = draft(LINES, clientId);
      const issued = sent("2026-11-02", undefined, clientId);

      removeDraft(made.id);

      equal(numbers(listInvoices({ clientId })), [issued.number]);
      refuses(() => removeDraft(issued.id), "cannot be deleted");
      equal(findInvoice(issued.id).status, InvoiceStatus.Sent);
    });
  });

  test("issuing", () => {
    test("issueInvoice makes a draft a sent invoice due after the terms", () => {
      setUp();

      const issued = issueInvoice(draft().id, "2026-11-02");

      equal(issued.status, InvoiceStatus.Sent);
      equal(issued.issuedOn, "2026-11-02");
      equal(issued.dueOn, "2026-12-02");
      assert(issued.sentAt instanceof Date, "sentAt is set");
      equal(issued.voidedAt, null);
      equal(issued.balanceCents, 175000);
    });

    test("issueInvoice issues today with no day, keeps the draft's due day and follows the termsDays option", () => {
      setUp({}, { termsDays: 14 });

      const today = todayOn();
      const issued = issueInvoice(draft().id);

      equal(issued.issuedOn, today);
      equal(issued.dueOn, addDays(today, 14));

      const dated = createInvoice({ clientId: newClientId(), billTo: BILL_TO, lines: LINES, dueOn: "2026-11-10" });

      equal(issueInvoice(dated.id, "2026-11-02").dueOn, "2026-11-10");
    });

    test("issueInvoice refuses no lines, a total of zero, a due day before the issue day, and a second issue", () => {
      setUp();

      const empty = draft([]);
      const zero = draft([{ description: "Courtesy call", quantity: 1, unitPriceCents: 0 }]);
      const early = createInvoice({ clientId: newClientId(), billTo: BILL_TO, lines: LINES, dueOn: "2026-11-01" });
      const issued = sent();

      refuses(() => issueInvoice(empty.id), "Add a line");
      refuses(() => issueInvoice(zero.id), "total of zero");
      refuses(() => issueInvoice(early.id, "2026-11-02"), "before the issue day");
      refuses(() => issueInvoice(issued.id), "already issued");
      refuses(() => issueInvoice(draft().id, "yesterday"), "is not a day");
      equal(findInvoice(empty.id).status, InvoiceStatus.Draft);
      equal(findInvoice(early.id).status, InvoiceStatus.Draft);
    });

    test("issueInvoice copies the client's current name and address from the billTo hook", () => {
      const asked: string[] = [];

      setUp({
        billTo: (clientId) => {
          asked.push(clientId);

          return { ...BILL_TO, name: "Northwind Outfitters LLC", line1: "9 Canal Street", line2: "", email: null };
        },
      });

      const made = draft();
      const issued = issueInvoice(made.id, "2026-11-02");

      equal(asked, [made.clientId]);
      equal(issued.billToName, "Northwind Outfitters LLC");
      equal(issued.billToLine1, "9 Canal Street");
      equal(issued.billToLine2, null);
      equal(issued.billToEmail, null);
      equal(issued.billToCity, "Burlington");
    });

    test("issueInvoice keeps the draft's bill-to when the billTo hook returns null, or a promise of it", () => {
      setUp({ billTo: () => null });

      equal(issueInvoice(draft().id, "2026-11-02").billToName, "Northwind Outfitters");

      setUp({ billTo: async () => ({ ...BILL_TO, name: "Northwind Holdings" }) });

      equal(issueInvoice(draft().id, "2026-11-02").billToName, "Northwind Holdings");
    });
  });

  test("payments", () => {
    test("recordPayment in part leaves a balance, and in full sets the day the invoice was paid", () => {
      setUp();

      const made = sent();
      const part = recordPayment({
        invoiceId: made.id,
        amountCents: 75000,
        paidOn: "2026-11-20",
        method: PaymentMethod.Check,
        note: "Check 1182",
      });

      equal(part.paidCents, 75000);
      equal(part.balanceCents, 100000);
      equal(part.paidOn, null);
      equal(part.payments.length, 1);
      equal(part.payments[0].method, PaymentMethod.Check);
      equal(part.payments[0].note, "Check 1182");
      equal(part.payments[0].paidOn, "2026-11-20");

      const full = pay(made.id, 100000, "2026-11-28");

      equal(full.paidCents, 175000);
      equal(full.balanceCents, 0);
      equal(full.paidOn, "2026-11-28");
      equal(full.payments.map((payment) => payment.amountCents), [75000, 100000]);
    });

    test("recordPayment dates a payment today when it names no day", () => {
      setUp();

      const paid = recordPayment({ invoiceId: sent().id, amountCents: 100, method: PaymentMethod.Cash });

      equal(paid.payments[0].paidOn, todayOn());
      equal(paid.payments[0].note, null);
    });

    test("recordPayment refuses more than the balance, and the message states the balance", () => {
      setUp();

      const made = sent();

      pay(made.id, 75000);

      const err = throws(() => pay(made.id, 100001));

      assert(err instanceof ValidationError, `got ${err}`);
      assert(err.message.includes("$1,000.01"), err.message);
      assert(err.message.includes("balance of $1,000.00"), err.message);
      equal(findInvoice(made.id).paidCents, 75000);
    });

    test("recordPayment refuses a draft, a void invoice, a bad amount, a bad day and a bad method", () => {
      setUp();

      const made = sent();

      refuses(() => pay(draft().id, 100), "is a draft");
      refuses(() => pay(voidInvoice(sent().id).id, 100), "is void");
      refuses(() => pay(made.id, 0), "more than zero");
      refuses(() => pay(made.id, 10.5), "whole number of cents");
      refuses(() => pay(made.id, 100, "11/20/2026"), "is not a day");

      refuses(() => recordPayment({
        invoiceId: made.id,
        amountCents: 100,
        method: "barter" as PaymentMethod,
      }), "bank transfer");

      equal(findInvoice(made.id).payments, []);
    });

    test("paymentsBetween lists the payments of a range of days, the oldest first", () => {
      setUp();

      const made = sent("2001-03-01");

      pay(made.id, 300, "2001-03-20");
      pay(made.id, 100, "2001-03-05");
      pay(made.id, 200, "2001-03-10");
      pay(made.id, 400, "2001-04-01");

      equal(paymentsBetween("2001-03-05", "2001-03-20").map((payment) => payment.amountCents), [100, 200, 300]);
      equal(paymentsBetween("2001-03-06", "2001-03-19").map((payment) => payment.amountCents), [200]);
      equal(paymentsBetween("2001-05-01", "2001-05-31"), []);
      refuses(() => paymentsBetween("March", "2001-03-20"), "is not a day");
    });
  });

  test("voiding", () => {
    test("voidInvoice makes a sent invoice void, and it then owes nothing", () => {
      setUp();

      const voided = voidInvoice(sent().id);

      equal(voided.status, InvoiceStatus.Void);
      assert(voided.voidedAt instanceof Date, "voidedAt is set");
      equal(voided.totalCents, 175000);
      equal(voided.balanceCents, 0);
      equal(voided.paidOn, null);
      equal(voided.lines.length, 2);
    });

    test("voidInvoice refuses an invoice with payments, and the message says so", () => {
      setUp();

      const made = sent();

      pay(made.id, 100);

      refuses(() => voidInvoice(made.id), "has payments");
      equal(findInvoice(made.id).status, InvoiceStatus.Sent);
    });

    test("voidInvoice refuses a draft and an invoice that is already void", () => {
      setUp();

      const voided = voidInvoice(sent().id);

      refuses(() => voidInvoice(draft().id), "Delete the draft");
      refuses(() => voidInvoice(voided.id), "already void");
    });
  });

  test("reading", () => {
    test("findInvoiceByNumber finds the invoice with its lines and payments", () => {
      setUp();

      const made = sent();

      pay(made.id, 500);

      const found = findInvoiceByNumber(made.number);

      equal(found.id, made.id);
      equal(found.lines.length, 2);
      equal(found.payments.length, 1);
    });

    test("listInvoices lists a client's invoices, the newest number first", () => {
      setUp();

      const clientId = newClientId();
      const first = draft(LINES, clientId);
      const second = sent("2026-11-02", undefined, clientId);

      draft();

      equal(numbers(listInvoices({ clientId })), [second.number, first.number]);
      equal(listInvoices({ clientId: "not-an-id" }), []);
      assert(numbers(listInvoices()).includes(first.number), "with no filter every invoice is listed");
    });

    test("listInvoices filters by each state on a given day", () => {
      setUp();

      const clientId = newClientId();
      const today = "2026-12-23";
      const made = draft(LINES, clientId);
      const open = sent("2026-12-01", "2026-12-31", clientId);
      const partly = sent("2026-12-01", "2026-12-23", clientId);
      const paid = sent("2026-10-01", "2026-10-31", clientId);
      const overdue = sent("2026-11-01", "2026-12-11", clientId);
      const voided = voidInvoice(sent("2026-11-01", "2026-11-30", clientId).id);

      pay(partly.id, 5000, "2026-12-10");
      pay(paid.id, 175000, "2026-11-15");

      function inState(state: InvoiceState): number[] {
        return numbers(listInvoices({ clientId, state, today }));
      }

      equal(inState(InvoiceState.Draft), [made.number]);
      equal(inState(InvoiceState.Open), [open.number]);
      equal(inState(InvoiceState.PartlyPaid), [partly.number]);
      equal(inState(InvoiceState.Paid), [paid.number]);
      equal(inState(InvoiceState.Overdue), [overdue.number]);
      equal(inState(InvoiceState.Void), [voided.number]);

      equal(numbers(listInvoices({ clientId, state: InvoiceState.Overdue, today: "2026-12-24" })), [
        overdue.number,
        partly.number,
      ]);
    });

    test("listInvoices with a state and no day uses the current day", () => {
      setUp();

      const clientId = newClientId();
      const late = sent("2020-01-01", undefined, clientId);
      const notYet = sent(todayOn(), undefined, clientId);

      equal(numbers(listInvoices({ clientId, state: InvoiceState.Overdue })), [late.number]);
      equal(numbers(listInvoices({ clientId, state: InvoiceState.Open })), [notYet.number]);
    });

    test("listInvoices filters by issue day, each end included, and leaves out drafts", () => {
      setUp();

      const clientId = newClientId();
      const october = sent("2026-10-31", undefined, clientId);
      const first = sent("2026-11-01", undefined, clientId);
      const last = sent("2026-11-30", undefined, clientId);

      draft(LINES, clientId);
      sent("2026-12-01", undefined, clientId);

      equal(numbers(listInvoices({ clientId, issuedFrom: "2026-11-01", issuedTo: "2026-11-30" })), [
        last.number,
        first.number,
      ]);

      equal(numbers(listInvoices({ clientId, issuedTo: "2026-10-31" })), [october.number]);
      refuses(() => listInvoices({ issuedFrom: "November" }), "is not a day");
    });
  });

  test("numbers", () => {
    test("owedByClient is what each client owes and what of it is overdue", () => {
      setUp();

      const clientId = newClientId();
      const other = newClientId();
      const today = "2026-12-23";
      const late = sent("2026-10-01", "2026-10-31", clientId);

      sent("2026-12-01", "2026-12-31", clientId);
      sent("2026-12-01", "2026-12-31", other);
      draft(LINES, clientId);
      voidInvoice(sent("2026-12-01", "2026-12-31", clientId).id);
      pay(late.id, 75000, "2026-11-20");
      pay(sent("2026-12-01", "2026-12-31", other).id, 175000, "2026-12-05");

      const owed = owedByClient(today);

      equal(owed.find((each) => each.clientId === clientId), { clientId, owedCents: 275000, overdueCents: 100000 });
      equal(owed.find((each) => each.clientId === other), { clientId: other, owedCents: 175000, overdueCents: 0 });
      equal(owedByClient("2026-10-31").find((each) => each.clientId === clientId)?.overdueCents, 0);

      const amounts = owed.map((each) => each.owedCents);

      equal(amounts, [...amounts].sort((a, b) => b - a));
    });

    test("a client that has paid everything is not listed by owedByClient", () => {
      setUp();

      const clientId = newClientId();

      pay(sent("2026-12-01", "2026-12-31", clientId).id, 175000);

      equal(owedByClient("2026-12-23").find((each) => each.clientId === clientId), undefined);
    });

    test("aging puts each balance in the bucket of its due day", () => {
      setUp();

      const today = "2001-06-15";
      const before = aging(today);
      const partly = sent("2001-05-01", addDays(today, -30));

      sent("2001-05-01", addDays(today, -1));
      sent("2001-03-01", addDays(today, -31));
      sent("2001-03-01", addDays(today, -60));
      sent("2001-01-01", addDays(today, -61));
      pay(partly.id, 75000, "2001-06-01");

      const after = aging(today);

      equal(after.days1to30Cents - before.days1to30Cents, 275000);
      equal(after.days31to60Cents - before.days31to60Cents, 350000);
      equal(after.over60Cents - before.over60Cents, 175000);

      equal(
        after.totalCents,
        after.currentCents + after.days1to30Cents + after.days31to60Cents + after.over60Cents,
      );
    });

    test("aging counts an invoice due today or later as current", () => {
      setUp();

      const clientId = newClientId();
      const today = "2001-06-15";

      sent("2001-06-01", today, clientId);
      sent("2001-06-01", addDays(today, 20), clientId);

      equal(owedByClient(today).find((each) => each.clientId === clientId)?.overdueCents, 0);
      assert(aging(today).currentCents >= 350000, "both invoices are in the current bucket");
    });

    test("receivables count the overdue invoices and their balances", () => {
      setUp();

      const today = "2001-06-15";
      const before = receivables(today);
      const late = sent("2001-04-01", "2001-05-01");

      sent("2001-04-01", "2001-06-14");
      pay(late.id, 25000, "2001-05-20");
      pay(sent("2001-04-01", "2001-05-01").id, 175000, "2001-05-20");
      voidInvoice(sent("2001-04-01", "2001-05-01").id);

      const after = receivables(today);

      equal(after.overdueCents - before.overdueCents, 325000);
      equal(after.overdueInvoices - before.overdueInvoices, 2);
      assert(after.outstandingCents >= after.overdueCents, "what is overdue is part of what is outstanding");
      assert(after.invoices >= after.overdueInvoices, "the overdue invoices are counted among the open ones");
    });

    test("aging and receivables use the current day when given none", () => {
      setUp();

      const today = todayOn();

      equal(aging().over60Cents, aging(today).over60Cents);
      equal(receivables().overdueInvoices, receivables(today).overdueInvoices);
      equal(dayOf(new Date(2026, 11, 3)), "2026-12-03");
    });

    test("invoicedByMonth totals the sent invoices of each month and lists a month with none", () => {
      setUp();

      const paid = sent("2001-03-01");

      sent("2001-03-31");
      sent("2001-05-15");
      draft();
      voidInvoice(sent("2001-03-10").id);
      pay(paid.id, 175000, "2001-03-20");

      equal(invoicedByMonth("2001-03-01", "2001-05-31"), [
        { month: "2001-03", totalCents: 350000, invoices: 2 },
        { month: "2001-04", totalCents: 0, invoices: 0 },
        { month: "2001-05", totalCents: 175000, invoices: 1 },
      ]);
    });

    test("invoicedByMonth counts only the invoices issued inside the range", () => {
      setUp();

      sent("2002-03-01");
      sent("2002-03-20");

      equal(invoicedByMonth("2002-03-10", "2002-03-31"), [{ month: "2002-03", totalCents: 175000, invoices: 1 }]);
      equal(invoicedByMonth("2002-07-04", "2002-07-04"), [{ month: "2002-07", totalCents: 0, invoices: 0 }]);
      refuses(() => invoicedByMonth("2002", "2002-03-31"), "is not a day");
    });

    test("listInvoicesPage puts each invoice under the tab and the aging figure of its state", () => {
      setUp();

      const clientId = newClientId();
      const today = "2026-12-20";
      const made = draft(LINES, clientId);
      const open = sent("2026-12-01", "2026-12-31", clientId);
      const partly = pay(sent("2026-12-02", "2026-12-31", clientId).id, 50000, "2026-12-10");
      const late = sent("2026-11-01", "2026-12-10", clientId);
      const veryLate = sent("2026-09-01", "2026-10-01", clientId);
      const paid = pay(sent("2026-11-05", "2026-12-05", clientId).id, 175000, "2026-11-20");
      const voided = voidInvoice(sent("2026-11-06", undefined, clientId).id);

      const ids = (filter: InvoiceListFilter): string[] => {
        return listInvoicesPage({ clientId, today, ...filter }).invoices.map((each) => each.id);
      };

      equal(ids({}), [voided.id, paid.id, veryLate.id, late.id, partly.id, open.id, made.id]);
      equal(ids({ tab: "draft" }), [made.id]);
      equal(ids({ tab: "open" }), [partly.id, open.id]);
      equal(ids({ tab: "overdue" }), [veryLate.id, late.id]);
      equal(ids({ tab: "paid" }), [paid.id]);
      equal(ids({ tab: "void" }), [voided.id]);
      equal(ids({ aging: "all" }), [veryLate.id, late.id, partly.id, open.id]);
      equal(ids({ aging: AgingBucket.Current }), [partly.id, open.id]);
      equal(ids({ aging: AgingBucket.Days1to30 }), [late.id]);
      equal(ids({ aging: AgingBucket.Days31to60 }), []);
      equal(ids({ aging: AgingBucket.Over60 }), [veryLate.id]);
      equal(ids({ month: "2026-11" }), [voided.id, paid.id, late.id]);
      equal(ids({ month: "2026-13" }), []);
      equal(listInvoicesPage({ clientId: "not-an-id" }).total, 0);

      // Each tab holds what invoiceState says of the same invoices.
      const states = listInvoices({ clientId }).map((each) => invoiceState(each, today));

      equal(states.filter((state) => state === InvoiceState.Overdue).length, ids({ tab: "overdue" }).length);
      equal(states.filter((state) => state === InvoiceState.Paid).length, ids({ tab: "paid" }).length);

      const owed = listInvoicesPage({ clientId, today, aging: "all" });

      equal(owed.total, 4);
      equal(owed.totalCents, 4 * 175000);
      equal(owed.balanceCents, 4 * 175000 - 50000);
    });

    test("the balance of every list is what sent, unpaid invoices owe: no draft and no void invoice is in it", () => {
      setUp();

      const clientId = newClientId();
      const today = "2026-12-20";
      const made = draft(LINES, clientId);

      sent("2026-12-01", "2026-12-31", clientId);
      pay(sent("2026-12-02", "2026-12-31", clientId).id, 50000, "2026-12-10");
      sent("2026-09-01", "2026-10-01", clientId);
      pay(sent("2026-11-05", "2026-12-05", clientId).id, 175000, "2026-11-20");

      const voided = voidInvoice(sent("2026-11-06", undefined, clientId).id);
      const owes = 3 * 175000 - 50000;
      const every = listInvoicesPage({ clientId, today });
      const rows = listInvoices({ clientId });

      // The footer of the All tab, the aging total, the receivables and
      // what the client owes are one figure.
      equal(every.total, 6);
      equal(every.balanceCents, owes);
      equal(listInvoicesPage({ clientId, today, aging: "all" }).balanceCents, owes);
      equal(agingOf(rows, today).totalCents, owes);
      equal(receivablesOf(rows, today).outstandingCents, owes);
      equal(owedByClient(today).find((each) => each.clientId === clientId)?.owedCents, owes);
      equal(rows.reduce((sum, each) => sum + each.balanceCents, 0), owes);

      // A draft and a void invoice have no balance, alone or in a list.
      equal(findInvoice(made.id).balanceCents, 0);
      equal(findInvoice(voided.id).balanceCents, 0);
      equal(listInvoicesPage({ clientId, today, tab: "draft" }).balanceCents, 0);
      equal(listInvoicesPage({ clientId, today, tab: "void" }).balanceCents, 0);
      equal(listInvoicesPage({ clientId, today, tab: "paid" }).balanceCents, 0);

      // The total leaves out the void invoice, which bills nothing.
      equal(every.totalCents, 5 * 175000);
      equal(listInvoicesPage({ clientId, today, tab: "void" }).totalCents, 0);
      equal(listInvoicesPage({ clientId, today, tab: "draft" }).totalCents, 175000);
    });

    test("listInvoicesPage reads one page of 50, and a page past the last is the last", () => {
      setUp();

      const clientId = newClientId();

      for (let n = 0; n < INVOICES_PAGE + 3; n += 1) {
        draft(LINES, clientId);
      }

      const first = listInvoicesPage({ clientId }, 1);
      const second = listInvoicesPage({ clientId }, 2);
      const every = listInvoices({ clientId }).map((each) => each.id);

      equal(first.total, INVOICES_PAGE + 3);
      equal(first.invoices.length, INVOICES_PAGE);
      equal(second.invoices.length, 3);
      equal([...first.invoices, ...second.invoices].map((each) => each.id), every);
      equal(first.totalCents, (INVOICES_PAGE + 3) * 175000);
      equal(listInvoicesPage({ clientId }, 9).page, 2);
      equal(latestBillToName(clientId), "Northwind Outfitters");
      equal(latestBillToName(newClientId()), null);
    });
  });
});
