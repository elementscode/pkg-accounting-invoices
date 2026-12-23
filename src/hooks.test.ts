import { test, assert, equal, throws, db } from "@elements/app";
import { LINES, draft, pay, sent, setUp } from "./fixtures";
import { Invoice, InvoiceStatus, InvoiceWithLines, Line, Payment } from "./models";
import { deleteDraft, sendInvoice } from "./rpc";
import { issueInvoice, removeDraft, removeLine, voidInvoice } from "./services";
import { invoiceUrl } from "./tokens";

/* The status the database holds for an invoice, read inside a hook to show
   that the hook runs after the package's write and in its transaction. */
function storedStatus(id: string): InvoiceStatus | undefined {
  return db.query<{ status: InvoiceStatus }>`
    select status
    from accountingInvoices.invoices
    where id = ${id}
  `.first()?.status;
}

function storedPayments(invoiceId: string): number {
  return db.query<{ n: number }>`
    select count(*)::int as n
    from accountingInvoices.payments
    where invoiceId = ${invoiceId}
  `.firstOrThrow().n;
}

test("hooks", () => {
  test("onIssued is given the sent invoice with its lines, after the invoice is stored as sent", () => {
    const seen: InvoiceWithLines[] = [];
    const stored: (InvoiceStatus | undefined)[] = [];

    setUp({
      onIssued: (invoice) => {
        seen.push(invoice);
        stored.push(storedStatus(invoice.id));
      },
    });

    const made = draft();

    equal(seen, []);

    const issued = issueInvoice(made.id, "2026-11-02");

    equal(seen.length, 1);
    equal(seen[0], issued);
    equal(seen[0].status, InvoiceStatus.Sent);
    equal(seen[0].issuedOn, "2026-11-02");
    equal(seen[0].totalCents, 175000);
    equal(seen[0].lines.map((line) => line.sourceId), ["task-1", null]);
    equal(stored, [InvoiceStatus.Sent]);
  });

  test("onPaid is given each payment and the invoice that already counts it", () => {
    const seen: { payment: Payment; invoice: InvoiceWithLines; stored: number }[] = [];

    setUp({
      onPaid: (payment, invoice) => {
        seen.push({ payment, invoice, stored: storedPayments(invoice.id) });
      },
    });

    const made = sent();

    pay(made.id, 75000, "2026-11-20");

    const paid = pay(made.id, 100000, "2026-11-28");

    equal(seen.length, 2);
    equal(seen[0].payment.amountCents, 75000);
    equal(seen[0].payment.paidOn, "2026-11-20");
    equal(seen[0].payment.invoiceId, made.id);
    equal(seen[0].invoice.balanceCents, 100000);
    equal(seen[0].invoice.paidOn, null);
    equal(seen[0].stored, 1);
    equal(seen[1].payment.amountCents, 100000);
    equal(seen[1].invoice, paid);
    equal(seen[1].invoice.balanceCents, 0);
    equal(seen[1].invoice.paidOn, "2026-11-28");
    equal(seen[1].stored, 2);
  });

  test("onVoided is given the void invoice, after the invoice is stored as void", () => {
    const seen: InvoiceWithLines[] = [];
    const stored: (InvoiceStatus | undefined)[] = [];

    setUp({
      onVoided: (invoice) => {
        seen.push(invoice);
        stored.push(storedStatus(invoice.id));
      },
    });

    const voided = voidInvoice(sent().id);

    equal(seen, [voided]);
    equal(seen[0].status, InvoiceStatus.Void);
    equal(seen[0].lines.length, 2);
    equal(stored, [InvoiceStatus.Void]);
  });

  test("onLineRemoved is given a line removed from a draft, and the draft", () => {
    const seen: { line: Line; invoice: Invoice }[] = [];

    setUp({
      onLineRemoved: (line, invoice) => {
        seen.push({ line, invoice });
      },
    });

    const made = draft();

    removeLine(made.lines[0].id);

    equal(seen.length, 1);
    equal(seen[0].line, made.lines[0]);
    equal(seen[0].line.source, "task");
    equal(seen[0].line.sourceId, "task-1");
    equal(seen[0].invoice.id, made.id);
    equal(seen[0].invoice.status, InvoiceStatus.Draft);
  });

  test("onLineRemoved is given each line of a deleted draft, after the draft is gone", () => {
    const seen: string[] = [];
    const stored: (InvoiceStatus | undefined)[] = [];

    setUp({
      onLineRemoved: (line, invoice) => {
        seen.push(line.description);
        stored.push(storedStatus(invoice.id));
      },
    });

    removeDraft(draft().id);
    equal(seen, ["Design review", "Hosting setup"]);
    equal(stored, [undefined, undefined]);

    deleteDraft(draft(LINES.slice(0, 1)).id);
    equal(seen, ["Design review", "Hosting setup", "Design review"]);
  });

  test("a hook that returns a promise is waited for", () => {
    const seen: string[] = [];

    setUp({
      onIssued: async (invoice) => {
        await Promise.resolve();
        seen.push(invoice.id);
      },
    });

    const made = draft();

    issueInvoice(made.id);

    equal(seen, [made.id]);
  });

  test("with no hooks, each write still goes through", () => {
    setUp();

    const made = sent();

    equal(pay(made.id, 175000).balanceCents, 0);
    equal(voidInvoice(sent().id).status, InvoiceStatus.Void);
    removeDraft(draft().id);
  });

  test("sendInvoice issues a draft, then gives the sendInvoice hook the invoice and its public link", () => {
    const seen: { invoice: InvoiceWithLines; url: string }[] = [];
    const order: string[] = [];

    setUp({
      onIssued: () => {
        order.push("issued");
      },
      sendInvoice: (invoice, url) => {
        order.push("sent");
        seen.push({ invoice, url });
      },
    });

    const made = draft();
    const result = sendInvoice(made.id);

    equal(result.emailed, true);
    equal(result.invoice.status, InvoiceStatus.Sent);
    equal(result.url, invoiceUrl(made.id));
    equal(seen.length, 1);
    equal(seen[0].invoice, result.invoice);
    equal(seen[0].url, result.url);
    equal(order, ["issued", "sent"]);
  });

  test("sendInvoice on a sent invoice only sends it again", () => {
    const order: string[] = [];

    setUp({
      onIssued: () => {
        order.push("issued");
      },
      sendInvoice: () => {
        order.push("sent");
      },
    });

    const made = sent("2026-11-02");

    equal(order, ["issued"]);

    const again = sendInvoice(made.id);

    equal(order, ["issued", "sent"]);
    equal(again.invoice.issuedOn, "2026-11-02");
    equal(again.emailed, true);
  });

  test("sendInvoice with no hook issues the draft and returns the link to copy", () => {
    setUp();

    const made = draft();
    const result = sendInvoice(made.id);

    equal(result.emailed, false);
    equal(result.invoice.status, InvoiceStatus.Sent);
    equal(result.url, invoiceUrl(made.id));
  });

  test("sendInvoice refuses a void invoice, and a draft with no lines stays a draft", () => {
    const sentTo: string[] = [];

    setUp({
      sendInvoice: (invoice) => {
        sentTo.push(invoice.id);
      },
    });

    const empty = draft([]);

    assert(throws(() => sendInvoice(voidInvoice(sent().id).id)).message.includes("is void"), "void");
    assert(throws(() => sendInvoice(empty.id)).message.includes("Add a line"), "no lines");
    equal(storedStatus(empty.id), InvoiceStatus.Draft);
    equal(sentTo, []);
  });

  test("sendInvoice with no tokenSecret is refused before the draft is issued", () => {
    setUp({}, { tokenSecret: "" });

    const made = draft();

    assert(throws(() => sendInvoice(made.id)).message.includes("tokenSecret"), "names the option");
    equal(storedStatus(made.id), InvoiceStatus.Draft);
  });
});
