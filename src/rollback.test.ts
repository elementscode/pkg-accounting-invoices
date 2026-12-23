/**
 * These tests commit for real, because they prove a rollback: inside a
 * test's own transaction, `db.tx()` joins it and a caught throw rolls
 * nothing back. Each test removes the invoices it committed.
 *
 * @test tx=false
 */
import { test, assert, equal, throws, db } from "@elements/app";
import { BILL_TO, LINES, draft, newClientId, sent, setUp } from "./fixtures";
import { InvoiceStatus, PaymentMethod } from "./models";
import { sendInvoice } from "./rpc";
import {
  createInvoice,
  findInvoice,
  issueInvoice,
  listInvoices,
  recordPayment,
  removeDraft,
  removeLine,
  voidInvoice,
} from "./services";

/* A hook's own write: a draft for a client only this hook uses. When the
   hook's transaction rolls back, the client has no invoice. */
function hookWrites(markerClientId: string): void {
  createInvoice({ clientId: markerClientId, billTo: BILL_TO, lines: [] });
}

/* Deletes every invoice of the clients, whatever its status. The database
   refuses to delete an issued invoice, so the trigger that refuses is off
   for this one transaction, which holds a lock on the table until it ends. */
function cleanUp(clientIds: string[]): void {
  db.tx(() => {
    db.query`alter table accountingInvoices.invoices disable trigger invoicesGuard`;

    db.query`
      delete from accountingInvoices.payments
      where invoiceId in (
        select id
        from accountingInvoices.invoices
        where clientId = any(${clientIds}::uuid[])
      )
    `;

    db.query`
      delete from accountingInvoices.invoices
      where clientId = any(${clientIds}::uuid[])
    `;

    db.query`alter table accountingInvoices.invoices enable trigger invoicesGuard`;
  });
}

/* Runs a test's body with a client of its own and a client for the hook's
   write, and removes what either committed, also when the body fails. */
async function withClients(
  body: (clientId: string, markerClientId: string) => void | Promise<void>,
): Promise<void> {
  const clientId = newClientId();
  const markerClientId = newClientId();

  try {
    await body(clientId, markerClientId);
  }
  finally {
    cleanUp([clientId, markerClientId]);
  }
}

test("a throwing hook rolls the write back", () => {
  test("a throw in onIssued leaves the invoice a draft, with the bill-to it had", async () => {
    await withClients((clientId, markerClientId) => {
      setUp({
        billTo: () => ({ ...BILL_TO, name: "Northwind Outfitters LLC" }),
        onIssued: () => {
          hookWrites(markerClientId);

          throw new Error("the ledger refused the entry");
        },
      });

      const made = draft(LINES, clientId);
      const err = throws(() => issueInvoice(made.id, "2026-11-02"));
      const after = findInvoice(made.id);

      equal(err.message, "the ledger refused the entry");
      equal(after.status, InvoiceStatus.Draft);
      equal(after.issuedOn, null);
      equal(after.sentAt, null);
      equal(after.billToName, "Northwind Outfitters");
      equal(listInvoices({ clientId: markerClientId }), []);
    });
  });

  test("a throw in onPaid stores no payment", async () => {
    await withClients((clientId, markerClientId) => {
      setUp();

      const made = sent("2026-11-02", undefined, clientId);

      setUp({
        onPaid: () => {
          hookWrites(markerClientId);

          throw new Error("the bank account is closed");
        },
      });

      const err = throws(() => recordPayment({
        invoiceId: made.id,
        amountCents: 75000,
        method: PaymentMethod.Check,
      }));

      const after = findInvoice(made.id);

      equal(err.message, "the bank account is closed");
      equal(after.payments, []);
      equal(after.balanceCents, 175000);
      equal(listInvoices({ clientId: markerClientId }), []);
    });
  });

  test("a throw in onVoided leaves the invoice sent", async () => {
    await withClients((clientId, markerClientId) => {
      setUp();

      const made = sent("2026-11-02", undefined, clientId);

      setUp({
        onVoided: () => {
          hookWrites(markerClientId);

          throw new Error("the entry is in a closed period");
        },
      });

      const err = throws(() => voidInvoice(made.id));
      const after = findInvoice(made.id);

      equal(err.message, "the entry is in a closed period");
      equal(after.status, InvoiceStatus.Sent);
      equal(after.voidedAt, null);
      equal(listInvoices({ clientId: markerClientId }), []);
    });
  });

  test("a throw in onLineRemoved keeps the line, and keeps a draft that was being deleted", async () => {
    await withClients((clientId, markerClientId) => {
      setUp({
        onLineRemoved: () => {
          hookWrites(markerClientId);

          throw new Error("the time entry is locked");
        },
      });

      const made = draft(LINES, clientId);

      equal(throws(() => removeLine(made.lines[0].id)).message, "the time entry is locked");
      equal(findInvoice(made.id).lines.length, 2);

      equal(throws(() => removeDraft(made.id)).message, "the time entry is locked");
      equal(findInvoice(made.id).lines.length, 2);
      equal(listInvoices({ clientId: markerClientId }), []);
    });
  });

  test("an async onIssued that rejects leaves the invoice a draft", async () => {
    await withClients((clientId, markerClientId) => {
      setUp({
        billTo: async () => ({ ...BILL_TO, name: "Northwind Outfitters LLC" }),
        onIssued: async () => {
          await Promise.resolve();
          hookWrites(markerClientId);

          throw new Error("the ledger refused the entry");
        },
      });

      const made = draft(LINES, clientId);
      const err = throws(() => issueInvoice(made.id, "2026-11-02"));
      const after = findInvoice(made.id);

      equal(err.message, "the ledger refused the entry");
      equal(after.status, InvoiceStatus.Draft);
      equal(after.issuedOn, null);
      equal(after.billToName, "Northwind Outfitters");
      equal(listInvoices({ clientId: markerClientId }), []);
    });
  });

  test("an async onPaid that rejects stores no payment", async () => {
    await withClients((clientId, markerClientId) => {
      setUp();

      const made = sent("2026-11-02", undefined, clientId);

      setUp({
        onPaid: async () => {
          await Promise.resolve();
          hookWrites(markerClientId);

          throw new Error("the bank account is closed");
        },
      });

      const err = throws(() => recordPayment({
        invoiceId: made.id,
        amountCents: 175000,
        method: PaymentMethod.BankTransfer,
      }));

      const after = findInvoice(made.id);

      equal(err.message, "the bank account is closed");
      equal(after.payments, []);
      equal(after.balanceCents, 175000);
      equal(after.paidOn, null);
      equal(listInvoices({ clientId: markerClientId }), []);
    });
  });

  test("an async onVoided that rejects leaves the invoice sent", async () => {
    await withClients((clientId, markerClientId) => {
      setUp();

      const made = sent("2026-11-02", undefined, clientId);

      setUp({
        onVoided: async () => {
          await Promise.resolve();
          hookWrites(markerClientId);

          throw new Error("the entry is in a closed period");
        },
      });

      const err = throws(() => voidInvoice(made.id));
      const after = findInvoice(made.id);

      equal(err.message, "the entry is in a closed period");
      equal(after.status, InvoiceStatus.Sent);
      equal(after.voidedAt, null);
      equal(listInvoices({ clientId: markerClientId }), []);
    });
  });

  test("an async onLineRemoved that rejects keeps the line", async () => {
    await withClients((clientId) => {
      setUp({
        onLineRemoved: async () => {
          await Promise.resolve();

          throw new Error("the time entry is locked");
        },
      });

      const made = draft(LINES, clientId);

      equal(throws(() => removeLine(made.lines[0].id)).message, "the time entry is locked");
      equal(findInvoice(made.id).lines.length, 2);
    });
  });

  test("a hook that returns commits its own write with the package's", async () => {
    await withClients((clientId, markerClientId) => {
      setUp({
        onIssued: () => {
          hookWrites(markerClientId);
        },
      });

      const issued = issueInvoice(draft(LINES, clientId).id, "2026-11-02");

      equal(findInvoice(issued.id).status, InvoiceStatus.Sent);
      equal(listInvoices({ clientId: markerClientId }).length, 1);
    });
  });

  test("a throw in the sendInvoice hook comes after the issue has committed, so the invoice stays sent", async () => {
    await withClients((clientId) => {
      setUp({
        sendInvoice: () => {
          throw new Error("the mail server is down");
        },
      });

      const made = draft(LINES, clientId);
      const err = throws(() => sendInvoice(made.id));

      assert(err.message.includes("the mail server is down"), err.message);
      equal(findInvoice(made.id).status, InvoiceStatus.Sent);
    });
  });
});
