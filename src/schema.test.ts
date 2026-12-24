import { Sql, test, assert, equal, throws, db, sql } from "@elements/app";
import { draft, newClientId, pay, sent, setUp } from "./fixtures";
import { InvoiceStatus, PAYMENT_METHODS, PaymentMethod } from "./models";
import { findInvoice, recordPayment, voidInvoice } from "./services";

/* Checks that the database refuses a write, with words of the constraint's
   name or the trigger's message in the error. */
function refused(write: () => unknown, words: string): void {
  const err = throws(write);

  assert(err.message.includes(words), `expected "${words}" in: ${err.message}`);
}

/* Makes a draft a sent invoice with plain SQL, as issueInvoice does. */
function send(id: string): void {
  db.query`
    update accountingInvoices.invoices
    set
      status = 'sent',
      issuedOn = '2026-11-02',
      dueOn = '2026-12-02',
      sentAt = now()
    where id = ${id}
  `;
}

function statusOf(id: string): InvoiceStatus {
  return db.query<{ status: InvoiceStatus }>`
    select status
    from accountingInvoices.invoices
    where id = ${id}
  `.firstOrThrow().status;
}

function lineCount(invoiceId: string): number {
  return db.query<{ n: number }>`
    select count(*)::int as n
    from accountingInvoices.lines
    where invoiceId = ${invoiceId}
  `.firstOrThrow().n;
}

function insertLine(invoiceId: string, position: number, quantity: number, unitPriceCents: number): string {
  return db.query<{ id: string }>`
    insert into accountingInvoices.lines (
      invoiceId,
      position,
      description,
      quantity,
      unitPriceCents
    ) values (
      ${invoiceId},
      ${position},
      'Consulting',
      ${quantity},
      ${unitPriceCents}
    )
    returning id
  `.firstOrThrow().id;
}

function insertPayment(invoiceId: string, amountCents: number, method: string = "check"): string {
  return db.query<{ id: string }>`
    insert into accountingInvoices.payments (
      invoiceId,
      paidOn,
      amountCents,
      method
    ) values (
      ${invoiceId},
      '2026-11-20',
      ${amountCents},
      ${method}
    )
    returning id
  `.firstOrThrow().id;
}

/*
 * Each column that holds one of a list of values: the column, its check
 * constraint under the name Postgres stores, which is the migration's name
 * in snake_case, and the TypeScript enum that is the list.
 */
const VALUE_COLUMNS = [
  {
    column: "accountingInvoices.invoices.status",
    constraint: "invoices_status_check",
    values: Object.values(InvoiceStatus) as string[],
  },
  {
    column: "accountingInvoices.payments.method",
    constraint: "payments_method_check",
    values: Object.values(PaymentMethod) as string[],
  },
];

/*
 * The values each check constraint of the package's tables allows, by the
 * constraint's stored name, in the order the migration lists them. The
 * tables are named in the query, because Elements converts a name written
 * in the SQL and passes a ${} value as it is.
 */
function allowedValues(): Record<string, string[]> {
  const rows = db.query<{ name: string; definition: string }>`
    select
      held.conname as name,
      pg_get_constraintdef(held.oid) as definition
    from pg_constraint as held
    where
      held.contype = 'c'
      and held.conrelid in (
        'accountingInvoices.invoices'::regclass,
        'accountingInvoices.payments'::regclass
      )
  `.all();

  const allowed: Record<string, string[]> = {};

  for (const row of rows) {
    allowed[row.name] = [...row.definition.matchAll(/'((?:[^']|'')*)'::text/g)].map((found) => found[1]);
  }

  return allowed;
}

/* One top-level test, so its groups run one after the other: each sets the
   package's hooks, which every test in the file shares. */
test("schema", () => {
  test("each check constraint allows exactly the values of its TypeScript enum", () => {
    const constraints = allowedValues();

    for (const each of VALUE_COLUMNS) {
      const allowed = constraints[each.constraint] ?? [];
      const where = `${each.column} (${each.constraint})`;

      for (const value of each.values) {
        equal(allowed.includes(value), true, `${where} does not allow "${value}", a value of the enum`);
      }

      for (const value of allowed) {
        equal(each.values.includes(value), true, `${where} allows "${value}", which the enum does not have`);
      }

      equal(allowed, each.values, `${where} lists its values in another order than the enum`);
    }
  });


  test("invoices table", () => {
    test("each status is stored and read back as its enum member", () => {
      setUp();

      const made = draft();

      equal(statusOf(made.id), InvoiceStatus.Draft);

      send(made.id);
      equal(statusOf(made.id), InvoiceStatus.Sent);

      voidInvoice(made.id);
      equal(statusOf(made.id), InvoiceStatus.Void);
      equal(Object.values(InvoiceStatus), ["draft", "sent", "void"]);
    });

    test("a status outside the list is refused", () => {
      setUp();

      const made = draft();

      /* A sent invoice has its days, so the status is the one rule the
         write breaks. */
      send(made.id);

      refused(() => db.query`
        update accountingInvoices.invoices
        set status = 'paid'
        where id = ${made.id}
      `, "invoices_status_check");
    });

    test("a new invoice is a draft", () => {
      refused(() => db.query`
        insert into accountingInvoices.invoices (
          clientId,
          billToName,
          currency,
          status,
          issuedOn,
          dueOn,
          sentAt
        ) values (
          ${newClientId()},
          'Northwind Outfitters',
          'USD',
          'sent',
          '2026-11-02',
          '2026-12-02',
          now()
        )
      `, "A new invoice is a draft.");
    });

    test("a number is used once", () => {
      setUp();

      const first = draft();
      const second = draft();

      assert(second.number > first.number, "the sequence gives a later invoice a higher number");

      refused(() => db.query`
        update accountingInvoices.invoices
        set number = ${first.number}
        where id = ${second.id}
      `, "invoices_number");
    });

    test("an invoice needs a client, a bill-to name and a currency of three capital letters", () => {
      setUp();

      const made = draft();

      refused(() => db.query`
        update accountingInvoices.invoices
        set clientId = null
        where id = ${made.id}
      `, "client_id");

      refused(() => db.query`
        update accountingInvoices.invoices
        set billToName = '  '
        where id = ${made.id}
      `, "invoices_bill_to_name_given");

      for (const currency of ["usd", "US", "USDX", ""]) {
        refused(() => db.query`
          update accountingInvoices.invoices
          set currency = ${currency}
          where id = ${made.id}
        `, "invoices_currency");
      }
    });

    test("an optional part of the bill-to and the notes are null, never empty", () => {
      setUp();

      const made = draft();

      for (const column of [
        "billToEmail",
        "billToLine1",
        "billToLine2",
        "billToCity",
        "billToRegion",
        "billToPostalCode",
        "billToCountry",
      ]) {
        refused(() => db.query`
          update accountingInvoices.invoices
          set ${sqlName(column)} = ''
          where id = ${made.id}
        `, "invoices_bill_to_given");
      }

      refused(() => db.query`
        update accountingInvoices.invoices
        set notes = ''
        where id = ${made.id}
      `, "invoices_notes_given");

      db.query`
        update accountingInvoices.invoices
        set
          billToEmail = null,
          billToLine2 = null,
          notes = null
        where id = ${made.id}
      `;

      equal(findInvoice(made.id).billToEmail, null);
    });

    test("a draft has no issue day and no sent time", () => {
      setUp();

      const made = draft();

      refused(() => db.query`
        update accountingInvoices.invoices
        set issuedOn = '2026-11-02'
        where id = ${made.id}
      `, "invoices_issued");

      refused(() => db.query`
        update accountingInvoices.invoices
        set sentAt = now()
        where id = ${made.id}
      `, "invoices_sent");

      refused(() => db.query`
        update accountingInvoices.invoices
        set voidedAt = now()
        where id = ${made.id}
      `, "invoices_voided");
    });

    test("a sent invoice has an issue day, a due day on or after it, and a sent time", () => {
      setUp();

      const made = draft();

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'sent',
          dueOn = '2026-12-02',
          sentAt = now()
        where id = ${made.id}
      `, "invoices_issued");

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'sent',
          issuedOn = '2026-11-02',
          sentAt = now()
        where id = ${made.id}
      `, "invoices_due");

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'sent',
          issuedOn = '2026-11-02',
          dueOn = '2026-12-02'
        where id = ${made.id}
      `, "invoices_sent");

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'sent',
          issuedOn = '2026-11-02',
          dueOn = '2026-11-01',
          sentAt = now()
        where id = ${made.id}
      `, "invoices_due_after_issued");

      db.query`
        update accountingInvoices.invoices
        set
          status = 'sent',
          issuedOn = '2026-11-02',
          dueOn = '2026-11-02',
          sentAt = now()
        where id = ${made.id}
      `;

      equal(statusOf(made.id), InvoiceStatus.Sent);
    });

    test("a void invoice has a voided time, and no other invoice has one", () => {
      setUp();

      const made = sent();

      refused(() => db.query`
        update accountingInvoices.invoices
        set status = 'void'
        where id = ${made.id}
      `, "invoices_voided");

      refused(() => db.query`
        update accountingInvoices.invoices
        set voidedAt = now()
        where id = ${made.id}
      `, "invoices_voided");

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'void',
          voidedAt = sentAt - interval '1 day'
        where id = ${made.id}
      `, "invoices_voided_after_sent");
    });

    test("an invoice with no line, or a total of zero, cannot be sent", () => {
      setUp();

      const empty = draft([]);
      const zero = draft([{ description: "Courtesy call", quantity: 1, unitPriceCents: 0 }]);

      refused(() => send(empty.id), "has no amount to bill");
      refused(() => send(zero.id), "has no amount to bill");
    });

    test("a status never goes backwards", () => {
      setUp();

      const made = sent();

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'draft',
          issuedOn = null,
          sentAt = null
        where id = ${made.id}
      `, "cannot be a draft again");

      voidInvoice(made.id);

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'sent',
          voidedAt = null
        where id = ${made.id}
      `, "a void invoice stays void");

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'draft',
          issuedOn = null,
          sentAt = null,
          voidedAt = null
        where id = ${made.id}
      `, "a void invoice stays void");
    });

    test("a draft is not made void", () => {
      setUp();

      const made = draft();

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'void',
          issuedOn = '2026-11-02',
          dueOn = '2026-12-02',
          sentAt = now(),
          voidedAt = now()
        where id = ${made.id}
      `, "Only a sent invoice is made void");
    });

    test("the number, client, bill-to, currency and issue day of a sent invoice cannot change", () => {
      setUp();

      const made = sent();
      const words = "cannot change";

      refused(() => db.query`
        update accountingInvoices.invoices
        set number = number + 100000
        where id = ${made.id}
      `, words);

      refused(() => db.query`
        update accountingInvoices.invoices
        set clientId = ${newClientId()}
        where id = ${made.id}
      `, words);

      refused(() => db.query`
        update accountingInvoices.invoices
        set currency = 'EUR'
        where id = ${made.id}
      `, words);

      refused(() => db.query`
        update accountingInvoices.invoices
        set issuedOn = '2026-11-01'
        where id = ${made.id}
      `, words);

      for (const column of [
        "billToName",
        "billToEmail",
        "billToLine1",
        "billToLine2",
        "billToCity",
        "billToRegion",
        "billToPostalCode",
        "billToCountry",
      ]) {
        refused(() => db.query`
          update accountingInvoices.invoices
          set ${sqlName(column)} = 'Changed'
          where id = ${made.id}
        `, words);
      }

      refused(() => db.query`
        update accountingInvoices.invoices
        set billToEmail = null
        where id = ${made.id}
      `, words);
    });

    test("the same columns of a void invoice cannot change either", () => {
      setUp();

      const made = voidInvoice(sent().id);

      refused(() => db.query`
        update accountingInvoices.invoices
        set billToName = 'Changed'
        where id = ${made.id}
      `, "cannot change");
    });

    test("the bill-to and the currency of a draft can change, and the due day and notes of a sent invoice can", () => {
      setUp();

      const made = draft();

      db.query`
        update accountingInvoices.invoices
        set
          billToName = 'Northwind Outfitters LLC',
          currency = 'CAD',
          clientId = ${newClientId()}
        where id = ${made.id}
      `;

      equal(findInvoice(made.id).billToName, "Northwind Outfitters LLC");
      equal(findInvoice(made.id).currency, "CAD");

      send(made.id);

      db.query`
        update accountingInvoices.invoices
        set
          dueOn = '2027-01-15',
          notes = 'Extended by two weeks.'
        where id = ${made.id}
      `;

      equal(findInvoice(made.id).dueOn, "2027-01-15");
    });

    test("a sent invoice with a payment is not made void", () => {
      setUp();

      const made = sent();

      pay(made.id, 5000);

      refused(() => db.query`
        update accountingInvoices.invoices
        set
          status = 'void',
          voidedAt = now()
        where id = ${made.id}
      `, "has payments");
    });

    test("a sent or void invoice cannot be deleted, and a draft is deleted with its lines", () => {
      setUp();

      const issued = sent();
      const voided = voidInvoice(sent().id);
      const made = draft();

      refused(() => db.query`
        delete from accountingInvoices.invoices
        where id = ${issued.id}
      `, "cannot be deleted");

      refused(() => db.query`
        delete from accountingInvoices.invoices
        where id = ${voided.id}
      `, "cannot be deleted");

      equal(lineCount(made.id), 2);

      db.query`
        delete from accountingInvoices.invoices
        where id = ${made.id}
      `;

      equal(lineCount(made.id), 0);
      equal(lineCount(issued.id), 2);
    });

    test("updatedAt moves when a row changes", () => {
      setUp();

      const made = draft();

      db.query`
        update accountingInvoices.invoices
        set
          updatedAt = '2001-01-01',
          notes = 'Net 30.'
        where id = ${made.id}
      `;

      assert(findInvoice(made.id).updatedAt.getFullYear() > 2001, "the trigger set updatedAt");
    });
  });

  test("lines table", () => {
    test("the amount of a line is its quantity times its unit price, rounded to a cent", () => {
      setUp();

      const made = draft([]);

      insertLine(made.id, 1, 1.5, 3333);
      insertLine(made.id, 2, 0.33, 100);
      insertLine(made.id, 3, 7.25, 12000);

      equal(findInvoice(made.id).lines.map((line) => line.amountCents), [5000, 33, 87000]);
      equal(findInvoice(made.id).totalCents, 92033);
    });

    test("the amount of a line cannot be written", () => {
      setUp();

      const made = draft();

      throws(() => db.query`
        update accountingInvoices.lines
        set amountCents = 1
        where invoiceId = ${made.id}
      `);
    });

    test("a position is used once on an invoice and starts at 1", () => {
      setUp();

      const made = draft();
      const other = draft([]);

      refused(() => insertLine(made.id, 2, 1, 100), "lines_position");
      refused(() => insertLine(made.id, 0, 1, 100), "lines_position_from_one");

      insertLine(other.id, 2, 1, 100);
      equal(lineCount(other.id), 1);
    });

    test("a line needs a description, a quantity above zero and a unit price of zero or more", () => {
      setUp();

      const made = draft([]);

      refused(() => db.query`
        insert into accountingInvoices.lines (
          invoiceId,
          position,
          description,
          quantity,
          unitPriceCents
        ) values (
          ${made.id},
          1,
          ' ',
          1,
          100
        )
      `, "lines_description_given");

      refused(() => insertLine(made.id, 1, 0, 100), "lines_quantity");
      refused(() => insertLine(made.id, 1, -1, 100), "lines_quantity");
      refused(() => insertLine(made.id, 1, 1, -1), "lines_unit_price");

      insertLine(made.id, 1, 1, 0);
      equal(lineCount(made.id), 1);
    });

    test("a source and a sourceId are given together, and neither is empty", () => {
      setUp();

      const made = draft();

      refused(() => db.query`
        update accountingInvoices.lines
        set source = 'task'
        where
          invoiceId = ${made.id}
          and position = 2
      `, "lines_source_pair");

      refused(() => db.query`
        update accountingInvoices.lines
        set sourceId = null
        where
          invoiceId = ${made.id}
          and position = 1
      `, "lines_source_pair");

      refused(() => db.query`
        update accountingInvoices.lines
        set
          source = '',
          sourceId = ''
        where
          invoiceId = ${made.id}
          and position = 2
      `, "lines_source_given");
    });

    test("a line belongs to an invoice that exists", () => {
      refused(() => insertLine(newClientId(), 1, 1, 100), "lines_invoice_id_fkey");
    });

    test("a line of a sent invoice cannot be added, changed, moved or removed", () => {
      setUp();

      const made = sent();
      const other = draft([]);
      const words = "its lines cannot change";

      refused(() => insertLine(made.id, 3, 1, 100), words);

      refused(() => db.query`
        update accountingInvoices.lines
        set quantity = 99
        where invoiceId = ${made.id}
      `, words);

      refused(() => db.query`
        update accountingInvoices.lines
        set invoiceId = ${other.id}
        where invoiceId = ${made.id}
      `, words);

      refused(() => db.query`
        delete from accountingInvoices.lines
        where invoiceId = ${made.id}
      `, words);

      equal(findInvoice(made.id).totalCents, 175000);
    });

    test("a line of a draft cannot be moved onto a sent invoice, and a void invoice keeps its lines", () => {
      setUp();

      const made = sent();
      const other = draft([{ description: "Late addition", quantity: 1, unitPriceCents: 100 }]);

      refused(() => db.query`
        update accountingInvoices.lines
        set
          invoiceId = ${made.id},
          position = 9
        where invoiceId = ${other.id}
      `, "its lines cannot change");

      voidInvoice(made.id);

      refused(() => db.query`
        delete from accountingInvoices.lines
        where invoiceId = ${made.id}
      `, "its lines cannot change");
    });
  });

  test("payments table", () => {
    test("each payment method is stored and read back as its enum member", () => {
      setUp();

      const made = sent();

      for (const method of PAYMENT_METHODS) {
        recordPayment({ invoiceId: made.id, amountCents: 100, method, paidOn: "2026-11-20" });
      }

      equal(findInvoice(made.id).payments.map((payment) => payment.method), PAYMENT_METHODS);
      equal(Object.values(PaymentMethod), ["bankTransfer", "check", "card", "cash", "other"]);
    });

    test("a payment method outside the list is refused", () => {
      setUp();

      const made = sent();

      refused(() => insertPayment(made.id, 100, "barter"), "payments_method_check");
    });

    test("a payment is more than zero, and its note is null, never empty", () => {
      setUp();

      const made = sent();

      refused(() => insertPayment(made.id, 0), "payments_amount");
      refused(() => insertPayment(made.id, -500), "payments_amount");

      const id = insertPayment(made.id, 500);

      refused(() => db.query`
        update accountingInvoices.payments
        set note = ''
        where id = ${id}
      `, "payments_note_given");
    });

    test("a payment belongs to an invoice that exists", () => {
      refused(() => insertPayment(newClientId(), 100), "payments_invoice_id_fkey");
    });

    test("a draft and a void invoice take no payment", () => {
      setUp();

      const made = draft();
      const voided = voidInvoice(sent().id);

      refused(() => insertPayment(made.id, 100), "takes no payment");
      refused(() => insertPayment(voided.id, 100), "takes no payment");
    });

    test("payments reach the total of the invoice and never pass it", () => {
      setUp();

      const made = sent();

      insertPayment(made.id, 100000);

      refused(() => insertPayment(made.id, 75001), "is more than the 75000 cents");

      const last = insertPayment(made.id, 75000);

      equal(findInvoice(made.id).balanceCents, 0);
      refused(() => insertPayment(made.id, 1), "is more than the 0 cents");

      refused(() => db.query`
        update accountingInvoices.payments
        set amountCents = 75001
        where id = ${last}
      `, "is more than the 75000 cents");
    });
  });
});

/* A column name as SQL text, for a test that runs one statement per column. */
function sqlName(column: string): Sql {
  return sql.ident(column);
}
