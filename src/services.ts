import { NotFoundError, Sql, ValidationError, db, sql } from "@elements/app";
import {
  accountingInvoicesOptions,
  currentBillTo,
  reportIssued,
  reportLineRemoved,
  reportPaid,
  reportVoided,
} from "./configure";
import {
  Aging,
  AgingBucket,
  AgingFilter,
  BillTo,
  ClientOwed,
  Invoice,
  InvoiceFilter,
  InvoiceListFilter,
  InvoiceListPage,
  InvoiceStatus,
  InvoiceTab,
  InvoiceWithLines,
  Line,
  MonthInvoiced,
  NewInvoice,
  NewLine,
  NAME_MAX,
  NewPayment,
  Payment,
  PAYMENT_METHODS,
  Receivables,
  addDays,
  agingOf,
  formatMoney,
  invoiceNumber,
  invoiceState,
  isDay,
  isMailbox,
  receivablesOf,
  todayOn,
} from "./models";

/* The shape of a row id. Any other text names no row, and is refused here
   so it never reaches the database as a malformed id. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CURRENCY = /^[A-Z]{3}$/;

/* What a person typed in an optional field, or null when it is empty. The
   database stores null and never ''. */
function given(text: string | null | undefined): string | null {
  const trimmed = typeof text === "string" ? text.trim() : "";

  return trimmed === "" ? null : trimmed;
}

function checkedDay(day: string, name: string): string {
  if (!isDay(day)) {
    throw new ValidationError(`${name} is not a day such as 2026-11-30.`);
  }

  return day;
}

/* The number of an invoice as a person reads it, for a message. */
function named(invoice: Invoice): string {
  return invoiceNumber(invoice.number, accountingInvoicesOptions().numberPrefix);
}

/* Every invoice the condition matches, with its totals. The total is the sum
   of the lines and the paid amount is the sum of the payments. The balance
   is what a sent invoice still owes: a draft was not sent and a void
   invoice bills nothing, so each owes 0. paidOn is the day of the last payment of an invoice
   whose payments reach its total. */
function invoiceRows(where: Sql): Sql {
  return sql`
    select
      i.id,
      i.createdAt,
      i.updatedAt,
      i.number,
      i.clientId,
      i.billToName,
      i.billToEmail,
      i.billToLine1,
      i.billToLine2,
      i.billToCity,
      i.billToRegion,
      i.billToPostalCode,
      i.billToCountry,
      i.issuedOn::text as issuedOn,
      i.dueOn::text as dueOn,
      i.status,
      i.sentAt,
      i.voidedAt,
      i.currency,
      i.notes,
      billed.cents::float8 as totalCents,
      paid.cents::float8 as paidCents,
      (
        case
          when i.status = ${InvoiceStatus.Sent} then billed.cents - paid.cents
          else 0
        end
      )::float8 as balanceCents,
      (
        case
          when i.status = ${InvoiceStatus.Sent}
            and paid.cents >= billed.cents
            then paid.lastOn
        end
      )::text as paidOn
    from accountingInvoices.invoices i
    cross join lateral (
      select coalesce(sum(l.amountCents), 0) as cents
      from accountingInvoices.lines l
      where l.invoiceId = i.id
    ) billed
    cross join lateral (
      select
        coalesce(sum(p.amountCents), 0) as cents,
        max(p.paidOn) as lastOn
      from accountingInvoices.payments p
      where p.invoiceId = i.id
    ) paid
    where ${where}
    order by
      i.number desc
  `;
}

function linesOf(invoiceId: string): Line[] {
  return db.query<Line>`
    select
      id,
      createdAt,
      updatedAt,
      invoiceId,
      position,
      description,
      quantity::float8 as quantity,
      unitPriceCents,
      amountCents,
      source,
      sourceId
    from accountingInvoices.lines
    where invoiceId = ${invoiceId}
    order by position
  `.all();
}

function paymentsOf(invoiceId: string): Payment[] {
  return db.query<Payment>`
    select
      id,
      createdAt,
      updatedAt,
      invoiceId,
      paidOn::text as paidOn,
      amountCents,
      method,
      note
    from accountingInvoices.payments
    where invoiceId = ${invoiceId}
    order by
      paidOn,
      createdAt
  `.all();
}

function withLines(invoice: Invoice): InvoiceWithLines {
  return { ...invoice, lines: linesOf(invoice.id), payments: paymentsOf(invoice.id) };
}

/**
 * The invoice with an id, with its lines and payments. Throws a
 * NotFoundError when no invoice has the id.
 *
 * @server
 */
export function findInvoice(id: string): InvoiceWithLines {
  if (!ID.test(id)) {
    throw new NotFoundError("No invoice has that id.");
  }

  const invoice = db.query<Invoice>(invoiceRows(sql`i.id = ${id}`)).firstOrThrow("No invoice has that id.");

  return withLines(invoice);
}

/**
 * The invoice with a number, such as 42 for INV-0042. Throws a
 * NotFoundError when no invoice has the number.
 *
 * @server
 */
export function findInvoiceByNumber(number: number): InvoiceWithLines {
  if (!Number.isInteger(number)) {
    throw new NotFoundError("No invoice has that number.");
  }

  const invoice = db.query<Invoice>(invoiceRows(sql`i.number = ${number}`)).firstOrThrow(
    "No invoice has that number.",
  );

  return withLines(invoice);
}

/**
 * The invoices a filter matches, the newest number first. With no filter,
 * every invoice.
 *
 * @server
 */
export function listInvoices(filter: InvoiceFilter = {}): Invoice[] {
  const conditions = [sql`true`];

  if (filter.clientId !== undefined) {
    if (!ID.test(filter.clientId)) {
      return [];
    }

    conditions.push(sql`i.clientId = ${filter.clientId}`);
  }

  if (filter.issuedFrom !== undefined) {
    conditions.push(sql`i.issuedOn >= ${checkedDay(filter.issuedFrom, "issuedFrom")}::date`);
  }

  if (filter.issuedTo !== undefined) {
    conditions.push(sql`i.issuedOn <= ${checkedDay(filter.issuedTo, "issuedTo")}::date`);
  }

  const invoices = db.query<Invoice>(invoiceRows(sql.join(conditions, sql` and `))).all();
  const state = filter.state;

  if (state === undefined) {
    return invoices;
  }

  const today = filter.today ?? todayOn();

  return invoices.filter((invoice) => invoiceState(invoice, today) === state);
}

/** How many invoices one page of the invoices page holds. */
export const INVOICES_PAGE = 50;

/* A sent invoice whose payments do not reach its total, as a condition of
   invoiceRows. It is isOwed() in SQL. */
function owedCondition(): Sql {
  return sql`i.status = ${InvoiceStatus.Sent} and billed.cents > paid.cents`;
}

/* The condition of a tab of the invoices page, on the day today. Each is
   what invoiceState() answers for the tab, in SQL. */
function tabCondition(tab: InvoiceTab, today: string): Sql {
  switch (tab) {
    case "draft":
      return sql`i.status = ${InvoiceStatus.Draft}`;

    case "void":
      return sql`i.status = ${InvoiceStatus.Void}`;

    case "paid":
      return sql`i.status = ${InvoiceStatus.Sent} and billed.cents <= paid.cents`;

    case "overdue":
      return sql`${owedCondition()} and i.dueOn < ${today}::date`;

    case "open":
      return sql`${owedCondition()} and (i.dueOn is null or i.dueOn >= ${today}::date)`;

    default:
      return sql`true`;
  }
}

/* The condition of an aging figure, on the day today: the owed invoices
   whose due day is in the bucket, as agingBucket() sorts them. */
function agingCondition(aging: AgingFilter, today: string): Sql {
  const owed = sql`${owedCondition()} and i.dueOn is not null`;

  switch (aging) {
    case "all":
      return owed;

    case AgingBucket.Current:
      return sql`${owed} and i.dueOn >= ${today}::date`;

    case AgingBucket.Days1to30:
      return sql`${owed} and ${today}::date - i.dueOn between 1 and 30`;

    case AgingBucket.Days31to60:
      return sql`${owed} and ${today}::date - i.dueOn between 31 and 60`;

    case AgingBucket.Over60:
      return sql`${owed} and ${today}::date - i.dueOn > 60`;

    default:
      return sql`true`;
  }
}

/**
 * One page of the invoices a filter matches, the newest number first, with
 * how many match and the sums of their totals and balances over every page.
 * A void invoice bills nothing, so its total is in no sum, and only a sent
 * invoice has a balance, so the balances add up to what aging() counts.
 * Postgres filters, counts, adds up and pages the invoices. A page holds
 * INVOICES_PAGE invoices, and page counts from 1. A client id or a month
 * that is not one matches no invoice.
 *
 * @server
 */
export function listInvoicesPage(filter: InvoiceListFilter = {}, page: number = 1): InvoiceListPage {
  const today = filter.today === undefined ? todayOn() : checkedDay(filter.today, "today");
  const conditions = [tabCondition(filter.tab ?? "", today), agingCondition(filter.aging ?? "", today)];

  if (filter.clientId !== undefined && filter.clientId !== "") {
    conditions.push(ID.test(filter.clientId) ? sql`i.clientId = ${filter.clientId}` : sql`false`);
  }

  if (filter.month !== undefined && filter.month !== "") {
    const first = `${filter.month}-01`;

    conditions.push(isDay(first)
      ? sql`i.issuedOn >= ${first}::date and i.issuedOn < ${first}::date + interval '1 month'`
      : sql`false`);
  }

  const matching = sql.join(conditions.map((condition) => sql`(${condition})`), sql` and `);

  const sums = db.query<{ total: number; totalCents: number; balanceCents: number }>`
    select
      count(*)::int as total,
      coalesce(
        sum(matched.totalCents) filter (
          where matched.status <> ${InvoiceStatus.Void}
        ),
        0
      )::float8 as totalCents,
      coalesce(sum(matched.balanceCents), 0)::float8 as balanceCents
    from (${invoiceRows(matching)}) matched
  `.firstOrThrow();

  const pages = Math.max(1, Math.ceil(sums.total / INVOICES_PAGE));
  const shown = Number.isInteger(page) ? Math.min(Math.max(page, 1), pages) : 1;

  const invoices = db.query<Invoice>`
    ${invoiceRows(matching)}
    limit ${INVOICES_PAGE}
    offset ${(shown - 1) * INVOICES_PAGE}
  `.all();

  return {
    invoices,
    total: sums.total,
    totalCents: sums.totalCents,
    balanceCents: sums.balanceCents,
    page: shown,
  };
}

/**
 * The name a client's newest invoice is addressed to, or null when the
 * client has no invoice or the id is not one.
 *
 * @server
 */
export function latestBillToName(clientId: string): string | null {
  if (!ID.test(clientId)) {
    return null;
  }

  const newest = db.query<{ billToName: string }>`
    select billToName
    from accountingInvoices.invoices
    where clientId = ${clientId}
    order by number desc
    limit 1
  `.first();

  return newest ? newest.billToName : null;
}

/* The sent invoices that still have a balance. Postgres leaves out the
   paid ones, so the rows read grow with what is owed and not with every
   invoice ever sent. */
function owedInvoices(): Invoice[] {
  return db.query<Invoice>(invoiceRows(owedCondition())).all();
}

/**
 * What clients owe on the day `today`, by how far each invoice is past its
 * due day.
 *
 * @server
 */
export function aging(today: string = todayOn()): Aging {
  return agingOf(owedInvoices(), checkedDay(today, "today"));
}

/**
 * What clients owe in all on the day `today`, how much of it is past its
 * due day, and how many invoices each figure counts.
 *
 * @server
 */
export function receivables(today: string = todayOn()): Receivables {
  return receivablesOf(owedInvoices(), checkedDay(today, "today"));
}

/**
 * What each client owes on the day `today`, the largest amount first. A
 * client that owes nothing is not listed.
 *
 * @server
 */
export function owedByClient(today: string = todayOn()): ClientOwed[] {
  const day = checkedDay(today, "today");
  const byClient = new Map<string, Invoice[]>();

  for (const invoice of owedInvoices()) {
    byClient.set(invoice.clientId, [...(byClient.get(invoice.clientId) ?? []), invoice]);
  }

  const owed: ClientOwed[] = [];

  for (const [clientId, invoices] of byClient) {
    const totals = receivablesOf(invoices, day);

    owed.push({ clientId, owedCents: totals.outstandingCents, overdueCents: totals.overdueCents });
  }

  return owed.sort((a, b) => b.owedCents - a.owedCents);
}

/**
 * The total of the sent invoices issued in each month from the month of
 * `fromOn` to the month of `toOn`, counting the invoices issued from
 * `fromOn` to `toOn`. A month with no invoice is listed with 0. A draft has
 * no issue day and a void invoice bills nothing, so neither is counted.
 *
 * @server
 */
export function invoicedByMonth(fromOn: string, toOn: string): MonthInvoiced[] {
  const from = checkedDay(fromOn, "fromOn");
  const to = checkedDay(toOn, "toOn");

  return db.query<MonthInvoiced>`
    select
      to_char(months.startsOn, 'YYYY-MM') as month,
      coalesce(sum(billed.cents), 0)::float8 as totalCents,
      count(i.id)::int as invoices
    from generate_series(
      date_trunc('month', ${from}::date::timestamp),
      date_trunc('month', ${to}::date::timestamp),
      interval '1 month'
    ) as months (startsOn)
    left join accountingInvoices.invoices i
      on i.status = ${InvoiceStatus.Sent}
      and i.issuedOn >= ${from}::date
      and i.issuedOn <= ${to}::date
      and date_trunc('month', i.issuedOn::timestamp) = months.startsOn
    left join lateral (
      select sum(l.amountCents) as cents
      from accountingInvoices.lines l
      where l.invoiceId = i.id
    ) billed on true
    group by months.startsOn
    order by months.startsOn
  `.all();
}

/**
 * The payments received from `fromOn` to `toOn`, each day included, the
 * oldest first.
 *
 * @server
 */
export function paymentsBetween(fromOn: string, toOn: string): Payment[] {
  return db.query<Payment>`
    select
      id,
      createdAt,
      updatedAt,
      invoiceId,
      paidOn::text as paidOn,
      amountCents,
      method,
      note
    from accountingInvoices.payments
    where
      paidOn >= ${checkedDay(fromOn, "fromOn")}::date
      and paidOn <= ${checkedDay(toOn, "toOn")}::date
    order by
      paidOn,
      createdAt
  `.all();
}

/* A line has a description, a quantity above zero with two decimals at
   most, and a unit price of whole cents. */
function checkLine(line: NewLine): void {
  if (typeof line.description !== "string" || line.description.trim() === "") {
    throw new ValidationError("Give the line a description.");
  }

  if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
    throw new ValidationError("The quantity of a line is more than zero.");
  }

  if (!Number.isInteger(line.unitPriceCents) || line.unitPriceCents < 0) {
    throw new ValidationError("The unit price is a whole number of cents, zero or more.");
  }

  if ((given(line.source) === null) !== (given(line.sourceId) === null)) {
    throw new ValidationError("A line names a source and a sourceId together, or neither.");
  }
}

function checkBillTo(billTo: BillTo): void {
  if (typeof billTo.name !== "string" || billTo.name.trim() === "" || billTo.name.trim().length > NAME_MAX) {
    throw new ValidationError("An invoice is addressed to a name.");
  }

  // The invoice is emailed to this address, so it is one mailbox: a list
  // of two would send the invoice to both.
  if (given(billTo.email) !== null && !isMailbox(given(billTo.email))) {
    throw new ValidationError("The billing email is one address, such as ap@example.com.");
  }
}

/* Reads the invoice and locks its row until the transaction ends, so two
   writes to one invoice run one after the other. */
function lockInvoice(id: string): InvoiceWithLines {
  if (!ID.test(id)) {
    throw new NotFoundError("No invoice has that id.");
  }

  db.query`
    select id
    from accountingInvoices.invoices
    where id = ${id}
    for update
  `.firstOrThrow("No invoice has that id.");

  return findInvoice(id);
}

function draftOnly(invoice: Invoice): void {
  if (invoice.status !== InvoiceStatus.Draft) {
    throw new ValidationError(`Invoice ${named(invoice)} was issued, so its lines and details cannot change.`);
  }
}

function insertLine(invoiceId: string, position: number, line: NewLine): Line {
  checkLine(line);

  const inserted = db.query<{ id: string }>`
    insert into accountingInvoices.lines (
      invoiceId,
      position,
      description,
      quantity,
      unitPriceCents,
      source,
      sourceId
    ) values (
      ${invoiceId},
      ${position},
      ${line.description.trim()},
      ${line.quantity},
      ${line.unitPriceCents},
      ${given(line.source)},
      ${given(line.sourceId)}
    )
    returning id
  `.firstOrThrow();

  return findLine(inserted.id);
}

function findLine(id: string): Line {
  if (!ID.test(id)) {
    throw new NotFoundError("No line has that id.");
  }

  return db.query<Line>`
    select
      id,
      createdAt,
      updatedAt,
      invoiceId,
      position,
      description,
      quantity::float8 as quantity,
      unitPriceCents,
      amountCents,
      source,
      sourceId
    from accountingInvoices.lines
    where id = ${id}
  `.firstOrThrow("No line has that id.");
}

/**
 * Makes a draft invoice with its lines and returns it. The lines come back
 * in the order given, each with its id. With no currency the invoice takes
 * the `currency` option. The draft has no issue day, and no due day unless
 * one is given.
 *
 * @server
 */
export function createInvoice(input: NewInvoice): InvoiceWithLines {
  const currency = input.currency ?? accountingInvoicesOptions().currency;

  checkBillTo(input.billTo);

  if (!ID.test(input.clientId)) {
    throw new ValidationError("clientId must be the client's id, a UUID.");
  }

  if (!CURRENCY.test(currency)) {
    throw new ValidationError("A currency is three capital letters, such as USD.");
  }

  return db.tx(() => {
    const inserted = db.query<{ id: string }>`
      insert into accountingInvoices.invoices (
        clientId,
        billToName,
        billToEmail,
        billToLine1,
        billToLine2,
        billToCity,
        billToRegion,
        billToPostalCode,
        billToCountry,
        dueOn,
        currency,
        notes
      ) values (
        ${input.clientId},
        ${input.billTo.name.trim()},
        ${given(input.billTo.email)},
        ${given(input.billTo.line1)},
        ${given(input.billTo.line2)},
        ${given(input.billTo.city)},
        ${given(input.billTo.region)},
        ${given(input.billTo.postalCode)},
        ${given(input.billTo.country)},
        ${input.dueOn === undefined ? null : checkedDay(input.dueOn, "dueOn")}::date,
        ${currency},
        ${given(input.notes)}
      )
      returning id
    `.firstOrThrow();

    for (const [index, line] of input.lines.entries()) {
      insertLine(inserted.id, index + 1, line);
    }

    return findInvoice(inserted.id);
  });
}

/**
 * Adds a line at the end of a draft and returns it. An invoice that was
 * issued is refused.
 *
 * @server
 */
export function addLine(invoiceId: string, line: NewLine): Line {
  return db.tx(() => {
    const invoice = lockInvoice(invoiceId);

    draftOnly(invoice);

    const last = invoice.lines.reduce((highest, each) => Math.max(highest, each.position), 0);

    return insertLine(invoice.id, last + 1, line);
  });
}

/**
 * Changes a line of a draft and returns it. Only the parts named in
 * `changes` change. An invoice that was issued is refused.
 *
 * @server
 */
export function updateLine(id: string, changes: Partial<NewLine>): Line {
  return db.tx(() => {
    const line = findLine(id);

    draftOnly(lockInvoice(line.invoiceId));

    const changed: NewLine = {
      description: changes.description ?? line.description,
      quantity: changes.quantity ?? line.quantity,
      unitPriceCents: changes.unitPriceCents ?? line.unitPriceCents,
      source: "source" in changes ? changes.source : line.source ?? undefined,
      sourceId: "sourceId" in changes ? changes.sourceId : line.sourceId ?? undefined,
    };

    checkLine(changed);

    db.query`
      update accountingInvoices.lines
      set
        description = ${changed.description.trim()},
        quantity = ${changed.quantity},
        unitPriceCents = ${changed.unitPriceCents},
        source = ${given(changed.source)},
        sourceId = ${given(changed.sourceId)}
      where id = ${id}
    `;

    return findLine(id);
  });
}

/**
 * Removes a line from a draft, and calls the `onLineRemoved` hook with the
 * line in the same database transaction. An invoice that was issued is
 * refused.
 *
 * @server
 */
export function removeLine(id: string): void {
  db.tx(() => {
    const line = findLine(id);
    const invoice = lockInvoice(line.invoiceId);

    draftOnly(invoice);

    db.query`
      delete from accountingInvoices.lines
      where id = ${id}
    `;

    reportLineRemoved(line, invoice);
  });
}

/**
 * Deletes a draft with its lines, and calls the `onLineRemoved` hook for
 * each line in the same database transaction. An invoice that was issued is
 * refused: it is made void, never deleted. An app's own code calls this.
 * The browser calls `deleteDraft`, which checks access first.
 *
 * @server
 */
export function removeDraft(id: string): void {
  db.tx(() => {
    const invoice = lockInvoice(id);

    if (invoice.status !== InvoiceStatus.Draft) {
      throw new ValidationError(`Invoice ${named(invoice)} was issued, so it cannot be deleted. Void it.`);
    }

    db.query`
      delete from accountingInvoices.invoices
      where id = ${id}
    `;

    for (const line of invoice.lines) {
      reportLineRemoved(line, invoice);
    }
  });
}

/**
 * Sets the due day and the notes of a draft and returns it. A part left out
 * of `details` keeps its value, and an empty string clears it. An app's own
 * code calls this. The browser calls `saveInvoiceDetails`, which checks
 * access first.
 *
 * @server
 */
export function updateInvoiceDetails(id: string, details: { dueOn?: string; notes?: string }): InvoiceWithLines {
  return db.tx(() => {
    const invoice = lockInvoice(id);

    draftOnly(invoice);

    let dueOn = invoice.dueOn;

    if (details.dueOn !== undefined) {
      dueOn = details.dueOn === "" ? null : checkedDay(details.dueOn, "dueOn");
    }

    const notes = details.notes === undefined ? invoice.notes : given(details.notes);

    db.query`
      update accountingInvoices.invoices
      set
        dueOn = ${dueOn}::date,
        notes = ${notes}
      where id = ${id}
    `;

    return findInvoice(id);
  });
}

/**
 * Issues a draft: it becomes a sent invoice with its issue day, which is
 * `issuedOn` or today, and a due day, which is the draft's or the issue day
 * plus the `termsDays` option. With a `billTo` hook, the client's current
 * name and address are copied onto the invoice. The `onIssued` hook is
 * called in the same database transaction. An invoice with no line or a
 * total of zero is refused, and so is one that is not a draft.
 *
 * @server
 */
export function issueInvoice(id: string, issuedOn?: string): InvoiceWithLines {
  const day = issuedOn === undefined ? todayOn() : checkedDay(issuedOn, "issuedOn");

  return db.tx(() => {
    const draft = lockInvoice(id);

    if (draft.status !== InvoiceStatus.Draft) {
      throw new ValidationError(`Invoice ${named(draft)} was already issued.`);
    }

    if (draft.lines.length === 0) {
      throw new ValidationError("Add a line before sending the invoice.");
    }

    if (draft.totalCents <= 0) {
      throw new ValidationError("The invoice has a total of zero. Give a line an amount before sending it.");
    }

    const dueOn = draft.dueOn ?? addDays(day, accountingInvoicesOptions().termsDays);

    if (dueOn < day) {
      throw new ValidationError("The due day is before the issue day.");
    }

    const current = currentBillTo(draft.clientId);

    if (current !== null) {
      checkBillTo(current);

      db.query`
        update accountingInvoices.invoices
        set
          billToName = ${current.name.trim()},
          billToEmail = ${given(current.email)},
          billToLine1 = ${given(current.line1)},
          billToLine2 = ${given(current.line2)},
          billToCity = ${given(current.city)},
          billToRegion = ${given(current.region)},
          billToPostalCode = ${given(current.postalCode)},
          billToCountry = ${given(current.country)}
        where id = ${id}
      `;
    }

    db.query`
      update accountingInvoices.invoices
      set
        status = ${InvoiceStatus.Sent},
        issuedOn = ${day}::date,
        dueOn = ${dueOn}::date,
        sentAt = now()
      where id = ${id}
    `;

    const issued = findInvoice(id);

    reportIssued(issued);

    return issued;
  });
}

/**
 * Records a payment received against a sent invoice and returns the
 * invoice. The `onPaid` hook is called in the same database transaction,
 * for a payment in part and for one in full. A payment of more than the
 * balance is refused, and so is a payment on a draft or a void invoice.
 *
 * @server
 */
export function recordPayment(input: NewPayment): InvoiceWithLines {
  const paidOn = input.paidOn === undefined ? todayOn() : checkedDay(input.paidOn, "paidOn");

  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new ValidationError("A payment is a whole number of cents, more than zero.");
  }

  if (!PAYMENT_METHODS.includes(input.method)) {
    throw new ValidationError("A payment is a bank transfer, a check, a card payment, cash or other.");
  }

  return db.tx(() => {
    const invoice = lockInvoice(input.invoiceId);

    if (invoice.status === InvoiceStatus.Draft) {
      throw new ValidationError(`Invoice ${named(invoice)} is a draft. Send it before recording a payment.`);
    }

    if (invoice.status === InvoiceStatus.Void) {
      throw new ValidationError(`Invoice ${named(invoice)} is void, so it takes no payment.`);
    }

    if (input.amountCents > invoice.balanceCents) {
      const amount = formatMoney(input.amountCents, invoice.currency);
      const balance = formatMoney(invoice.balanceCents, invoice.currency);

      throw new ValidationError(
        `A payment of ${amount} is more than the balance of ${balance} on invoice ${named(invoice)}.`,
      );
    }

    const inserted = db.query<{ id: string }>`
      insert into accountingInvoices.payments (
        invoiceId,
        paidOn,
        amountCents,
        method,
        note
      ) values (
        ${invoice.id},
        ${paidOn}::date,
        ${input.amountCents},
        ${input.method},
        ${given(input.note)}
      )
      returning id
    `.firstOrThrow();

    const paid = findInvoice(invoice.id);
    const payment = paid.payments.find((each) => each.id === inserted.id);

    reportPaid(payment as Payment, paid);

    return paid;
  });
}

/**
 * Makes a sent invoice void and returns it. The `onVoided` hook is called
 * in the same database transaction. An invoice with payments is refused,
 * and so is a draft, which is deleted and never made void.
 *
 * @server
 */
export function voidInvoice(id: string): InvoiceWithLines {
  return db.tx(() => {
    const invoice = lockInvoice(id);

    if (invoice.status === InvoiceStatus.Draft) {
      throw new ValidationError(`Invoice ${named(invoice)} is a draft. Delete the draft.`);
    }

    if (invoice.status === InvoiceStatus.Void) {
      throw new ValidationError(`Invoice ${named(invoice)} is already void.`);
    }

    if (invoice.payments.length > 0) {
      throw new ValidationError(
        `Invoice ${named(invoice)} has payments, so it cannot be made void.`,
      );
    }

    db.query`
      update accountingInvoices.invoices
      set
        status = ${InvoiceStatus.Void},
        voidedAt = now()
      where id = ${id}
    `;

    const voided = findInvoice(id);
    reportVoided(voided);

    return voided;
  });
}
