# @elements/accounting-invoices

Invoices for an Elements app: the invoices a business sends to its clients,
the lines of each invoice, and the payments received against it. The package
adds three tables, the functions that write and read them, a page that lists
the invoices with what clients owe, a page for one invoice, and a public page
a client opens from a signed link. Money is stored as an integer number of
cents.

The package posts nothing to a ledger. It calls the app's `onIssued`,
`onPaid` and `onVoided` hooks inside its own database transaction, and the
app posts the entries there.

## Tables

The tables are in the `accountingInvoices` Postgres schema. The build applies
the migration in `src/migrations/` when the app installs the package.

Every table has `id`, `createdAt` and `updatedAt`.

| Table | Columns |
|---|---|
| `accountingInvoices.invoices` | `number` (unique, from the sequence `accountingInvoices.invoiceNumbers`), `clientId`, `billToName`, `billToEmail`, `billToLine1`, `billToLine2`, `billToCity`, `billToRegion`, `billToPostalCode`, `billToCountry`, `issuedOn`, `dueOn`, `status` (`accountingInvoices.invoiceStatus`), `sentAt`, `voidedAt`, `currency` (three capital letters), `notes`. |
| `accountingInvoices.lines` | `invoiceId` (deleted with its draft), `position` (unique on an invoice, from 1), `description`, `quantity` (`numeric(12,2)`, above zero), `unitPriceCents` (zero or more), `amountCents` (generated: the quantity times the unit price, rounded to a cent), and `source` with `sourceId`, which are both null or both set. |
| `accountingInvoices.payments` | `invoiceId`, `paidOn`, `amountCents` (above zero), `method` (`accountingInvoices.paymentMethod`), `note`. |

`clientId` is the id of the app's row for the client, such as a
`workClients.clients.id`. It has no foreign key, because the client is another
package's row. `source` and `sourceId` on a line name what the line bills in
the app's words, such as `task` and a task's id.

An issued invoice is a legal document. The client's name and address are
copied onto the invoice in the `billTo` columns when the invoice is issued,
and they do not change when the client's address changes later. An optional
text column is null when it has no value, never an empty string.

No total is stored. Each function that reads an invoice returns `totalCents`
(the sum of the line amounts), `paidCents` (the sum of the payments),
`balanceCents` (the total less the payments, and 0 on a void invoice) and
`paidOn` (the day of the payment that brought the balance to zero).

| Postgres type | TypeScript `enum` | Values |
|---|---|---|
| `accountingInvoices.invoiceStatus` | `InvoiceStatus` | `draft`, `sent`, `void` |
| `accountingInvoices.paymentMethod` | `PaymentMethod` | `bankTransfer`, `check`, `card`, `cash`, `other` |

`InvoiceState` (`draft`, `open`, `partlyPaid`, `paid`, `overdue`, `void`) is
not a column. Paid is not stored, because the payments already say whether an
invoice is paid. `invoiceState(invoice, today)` derives the state: a sent
invoice whose payments reach its total is `paid`, one with a balance whose
`dueOn` is before `today` is `overdue`, one with a balance and a payment is
`partlyPaid`, and one with no payment is `open`. `AgingBucket` (`current`,
`days1to30`, `days31to60`, `over60`) is not a column either.
`agingBucket(dueOn, today)` gives the bucket: due today or later is `current`,
1 to 30 days late is `days1to30`, 31 to 60 is `days31to60`, and 61 or more is
`over60`.

## What the Database Refuses

Check constraints and three triggers hold the rules, so a write that skips
the package's functions is refused as well.

- A new invoice is a draft. A status only moves from `draft` to `sent` and
  from `sent` to `void`.
- A draft has no `issuedOn` and no `sentAt`. A sent or void invoice has
  `issuedOn`, `dueOn` and `sentAt`, and `dueOn` is not before `issuedOn`.
  `voidedAt` is set on a void invoice and on no other.
- An invoice is sent only with a line total above zero, and made void only
  while it has no payment.
- Once an invoice is not a draft, its `number`, `clientId`, `billTo` columns,
  `currency` and `issuedOn` cannot change, its lines cannot be added, changed
  or removed, and the invoice cannot be deleted. `dueOn` and `notes` can
  still change.
- A payment is refused on an invoice that is not `sent`, and when it would
  take the invoice's payments over its total. The package never changes or
  deletes a payment, and an invoice with a payment cannot be deleted.

## configure

Call `configure` in the app's `setup/packages.ts`.

```ts
configure(opts?: AccountingInvoicesOptions, hooks?: AccountingInvoicesHooks): void
```

| Option | Type | Default | What it sets |
|---|---|---|---|
| `path` | `string` | `"/invoices"` | Where the app routes the invoices pages. Links in the pages start with it. |
| `payPath` | `string` | `"/pay"` | Where the app routes the public page. The page of one invoice is `${payPath}/${token}`. |
| `clientPath` | `string` | `"/clients"` | The app's client pages. A client's name links to `${clientPath}/${clientId}`. |
| `appUrl` | `string` | `"http://localhost:4000"` | The app's address, which the link sent to a client starts with. |
| `currency` | `string` | `"USD"` | The currency of a new invoice that names none. |
| `numberPrefix` | `string` | `"INV-"` | Written before the number, which is padded to four digits: `INV-0042`. |
| `termsDays` | `number` | `30` | The days from the issue day to the due day of an invoice that names no due day. |
| `tokenSecret` | `string` | `""` | Signs the public link. `invoiceToken`, `invoiceUrl`, `findInvoiceByToken` and `sendInvoice` throw while it is empty. |
| `business` | `Business` | `{ name: "", lines: [] }` | The sender printed at the top of every invoice: `{ name: string; lines: string[]; email?: string; phone?: string }`. |

| Hook | Type | When the package calls it |
|---|---|---|
| `authorize` | `(action: AccountingInvoicesAction) => boolean \| Promise<boolean>` | First in every `load` except the public page's, and first in every `@rpc` function. It must return `true` to allow the action. The package waits for a promise it returns and throws a `ForbiddenError` for any other answer: `false`, nothing, or no hook. The hook may also throw to refuse, such as an `AuthError` that sends a signed-out person to sign in, and the package throws that error on unchanged. |
| `billTo` | `(clientId: string) => BillTo \| null \| Promise<BillTo \| null>` | In `issueInvoice`. The answer is copied onto the invoice, so a draft made last week is sent with today's address. Null keeps what the draft has. |
| `onIssued` | `(invoice: InvoiceWithLines) => unknown` | A draft was issued. The app debits accounts receivable and credits revenue. |
| `onPaid` | `(payment: Payment, invoice: InvoiceWithLines) => unknown` | A payment was recorded, in part or in full. `invoice` already counts it. The app debits the bank and credits accounts receivable. |
| `onVoided` | `(invoice: InvoiceWithLines) => unknown` | A sent invoice was made void. The app reverses the entry of the issue and releases the billed time. |
| `onLineRemoved` | `(line: Line, invoice: Invoice) => unknown` | A line was removed from a draft, or is a line of a draft that was deleted. The app releases the time the line billed. |
| `sendInvoice` | `(data: InvoiceEmailData) => boolean \| Promise<boolean>` | After the issue has committed, with the data of the invoice's email, so the app sends its own `@email` template. The package waits for a promise the hook returns. The hook returns `true` when it sent the email. With no hook, or after any other answer, the invoice page shows the link with a Copy link button. |

A hook may return a promise, as a function that reads the app's database
does. The package waits for every hook. Each `on` hook is called inside the
package's `db.tx()`, so the hook's writes commit with the package's write,
and a throw or a rejected promise rolls back both.

## Actions

`authorize` is given one member of `AccountingInvoicesAction`.

| Member | What it guards |
|---|---|
| `Read` | The `load` of the `invoices` and `invoice` pages. |
| `Manage` | `saveLine`, `deleteLine`, `deleteDraft`, `saveInvoiceDetails`. |
| `Send` | `sendInvoice`. |
| `RecordPayment` | `addPayment`. |
| `Void` | `voidSentInvoice`. |

The `load` of the `pay` page does not call `authorize`. A client is not
signed in, and the signed token in the path is the permission.

## Functions

Every function is exported from `@elements/accounting-invoices`. The types
and the pure functions are also exported from
`@elements/accounting-invoices/models`, which browser code can import.

The functions under "Writes" and "Reads" do not call `authorize`, so the
app's hooks, its seed and its own pages can call them. The functions under
"Functions the Pages Call" are `@rpc` functions and call `authorize` first.

### Writes

- `createInvoice(input: NewInvoice): InvoiceWithLines` makes a draft.
  `NewInvoice` is `{ clientId: string; billTo: BillTo; lines: NewLine[]; dueOn?: string; notes?: string; currency?: string }`.
  The lines come back in the order given, each with its `id`.
- `addLine(invoiceId: string, line: NewLine): Line` adds a line at the end of
  a draft. `NewLine` is `{ description: string; quantity: number; unitPriceCents: number; source?: string; sourceId?: string }`.
- `updateLine(id: string, changes: Partial<NewLine>): Line` changes the named
  parts of a line of a draft.
- `removeLine(id: string): void` removes a line from a draft and calls
  `onLineRemoved`.
- `removeDraft(id: string): void` deletes a draft with its lines and calls
  `onLineRemoved` for each line.
- `updateInvoiceDetails(id: string, details: { dueOn?: string; notes?: string }): InvoiceWithLines`
  sets the due day and the notes of a draft. An empty string clears one.
- `issueInvoice(id: string, issuedOn?: string): InvoiceWithLines` makes a
  draft a sent invoice. `issuedOn` is today when it is left out. `dueOn` is
  the draft's, or `issuedOn` plus `termsDays`. It copies the answer of the
  `billTo` hook, refuses an invoice with no line or a total of zero, and
  calls `onIssued`.
- `recordPayment(input: NewPayment): InvoiceWithLines` records a payment on a
  sent invoice and calls `onPaid`. `NewPayment` is
  `{ invoiceId: string; amountCents: number; method: PaymentMethod; paidOn?: string; note?: string }`.
  A payment of more than the balance is refused with a message that states
  the balance.
- `voidInvoice(id: string): InvoiceWithLines` makes a sent invoice void and
  calls `onVoided`. An invoice with payments is refused with a message that
  says so.

### Reads

- `findInvoice(id: string): InvoiceWithLines` throws a `NotFoundError` when
  no invoice has the id.
- `findInvoiceByNumber(number: number): InvoiceWithLines` finds invoice 42
  for `INV-0042`.
- `listInvoices(filter?: InvoiceFilter): Invoice[]` lists the newest number
  first. `InvoiceFilter` is `{ clientId?: string; state?: InvoiceState; issuedFrom?: string; issuedTo?: string; today?: string }`.
- `listInvoicesPage(filter?: InvoiceListFilter, page?: number): InvoiceListPage`
  reads one page of `INVOICES_PAGE` (50) invoices, the newest number first.
  Postgres filters, counts and adds up the invoices. `InvoiceListFilter` is
  `{ tab?: InvoiceTab; aging?: AgingFilter; month?: string; clientId?: string; today?: string }`,
  and `InvoiceListPage` is `{ invoices; total; totalCents; balanceCents; page }`,
  where the three figures count every invoice the filter matches.
- `latestBillToName(clientId: string): string | null` is the name a client's
  newest invoice is addressed to.
- `invoiceToken(id: string): string` is the invoice id, a dot, and the
  HMAC-SHA256 of the id with `tokenSecret`, in base64url.
- `findInvoiceByToken(token: string): InvoiceWithLines | null` returns null
  for a token `invoiceToken` did not make. The signatures are compared in
  constant time.
- `invoiceUrl(id: string): string` is `appUrl`, `payPath` and the token.
- `aging(today?: string): Aging` is what clients owe by aging bucket:
  `{ currentCents; days1to30Cents; days31to60Cents; over60Cents; totalCents }`.
- `receivables(today?: string): Receivables` is
  `{ outstandingCents; overdueCents; invoices; overdueInvoices }`.
- `owedByClient(today?: string): ClientOwed[]` is
  `{ clientId; owedCents; overdueCents }` for each client that owes, the
  largest amount first.
- `invoicedByMonth(fromOn: string, toOn: string): MonthInvoiced[]` is
  `{ month; totalCents; invoices }` for each issue month in the range, such
  as `"2026-11"`. It counts sent invoices, and lists a month with none as 0.
- `paymentsBetween(fromOn: string, toOn: string): Payment[]` lists the
  payments of a range of days, the oldest first.

### Pure Functions

- `invoiceNumber(number: number, prefix: string): string` gives `"INV-0042"`.
- `invoiceState(invoice: Invoice, today: string): InvoiceState` and
  `invoiceStateName(invoice: Invoice, today: string): string`, which says
  `"12 days overdue"` for a late invoice.
- `agingBucket(dueOn: string, today: string): AgingBucket`,
  `agingBucketName(bucket: AgingBucket): string`,
  `agingOf(invoices: Invoice[], today: string): Aging` and
  `receivablesOf(invoices: Invoice[], today: string): Receivables`.
- `isOwed(invoice: Invoice): boolean` is true for a sent invoice with a
  balance. `daysOverdue(dueOn: string, today: string): number`.
- `billToOf(invoice: Invoice): BillTo` and
  `addressLines(billTo: BillTo): string[]`.
- `todayOn(): string`, `dayOf(moment: Date): string`,
  `addDays(day: string, days: number): string`,
  `daysBetween(from: string, to: string): number` and
  `isDay(value: unknown): boolean` work on days written as `"2026-11-30"`.
- `formatMoney(cents: number, currency: string): string`,
  `formatQuantity(quantity: number): string`, `formatDay(day: string): string`,
  `formatMonth(month: string): string`,
  `paymentMethodName(method: PaymentMethod): string` and
  `parseCents(text: string): number | null`.

### Functions the Pages Call

- `saveLine(invoiceId: string, line: NewLine & { id?: string }): InvoiceWithLines`
  adds a line, or with an `id` changes that line.
- `deleteLine(invoiceId: string, lineId: string): InvoiceWithLines`.
- `deleteDraft(id: string): void`.
- `saveInvoiceDetails(id: string, details: { dueOn?: string; notes?: string }): InvoiceWithLines`.
- `sendInvoice(id: string): SentInvoice` issues a draft, then calls the
  `sendInvoice` hook with the data of the invoice's email. On a sent invoice
  it only calls the hook again. `SentInvoice` is
  `{ invoice: InvoiceWithLines; url: string; emailed: boolean }`, and
  `emailed` is true only when the hook returned `true`.
- `addPayment(input: NewPayment): InvoiceWithLines`.
- `voidSentInvoice(id: string): InvoiceWithLines`.

### The Invoice Email

The package writes what the email of an invoice says, and the app sends it.
The `sendInvoice` hook is given an `InvoiceEmailData`:

| Field | What it holds |
|---|---|
| `to` | The invoice's billing email. Null when the invoice has none. |
| `name` | The name the invoice is addressed to. |
| `subject` | Such as "Invoice INV-0042 from Harbor Ledger Studio". |
| `summary` | One sentence: the number, the business, the amount still owed and the due day. |
| `url` | The public link of the invoice. It is absolute. |
| `invoiceId` | The id of the invoice. |
| `idempotencyKey` | `invoice:<id>:sent:<the second it was sent>`. An app that must send a message once keys the send on it. |

`invoiceEmailData(invoice: InvoiceWithLines, url: string, sentAt?: Date): InvoiceEmailData`
returns the same data for an app that sends the email of an invoice of its
own accord.

`<InvoiceBody>` is exported from
`@elements/accounting-invoices/emails/invoice/template` and takes one
attribute, `data`, an `InvoiceEmailData`. It draws a greeting with the name,
the summary and the link. It has no `<html>`. The link has the class
`accounting-invoices-email-button`, which the template's own stylesheet
styles.

The app writes the `@email` template, with its own layout around
`<InvoiceBody>`:

```ehtml app/emails/invoice/index.ehtml
import "./style.css";
import type { InvoiceEmailData } from "@elements/accounting-invoices/models";
import { InvoiceBody } from "@elements/accounting-invoices/emails/invoice/template";

/** @email */
<html lang="en" (
  data: InvoiceEmailData,
)>
  <head>
    <title>{data.subject}</title>
  </head>
  <body class="email">
    <div class="email-wrap">
      <InvoiceBody {data} />
    </div>
  </body>
</html>
```

The app sends that template from the hook, and returns whether it sent:

```ts setup/packages.ts
import { email } from "@elements/app";
import InvoiceEmail from "#app/emails/invoice";

sendInvoice: (data) => {
  if (data.to === null) {
    return false;
  }

  email({
    to: data.to,
    subject: data.subject,
    body: new InvoiceEmail({ data }),
  });

  return true;
},
```

## Pages

The package has no router and no `<html>` page. Each page is a folder under
`src/pages` with two files. `index.ts` exports the page's data type and a
default `load(req, res)` function. `template.ehtml` exports one template that
takes the data as its `data` attribute. The app adds a page of its own for
each one, with its own `<html>`, title and layout. Every `load` returns
`title`. The template writes `title` as the page's `<h1>`, and the app writes
it in its `<title>`. An app that names a page otherwise in its menu sets
`data.title` to the menu's label before it passes `data` to the template.

Every page is built from the page templates of `@elements/ui`: `PageHeader`
for the title, `TableFrame` and `Toolbar` around the table of invoices, and
`FormSection` for the forms.

| Page folder | Template | Data type | Route | Menu label | Icon | What `load` checks and reads |
|---|---|---|---|---|---|---|
| `invoices` | `<Invoices>` | `InvoicesData` | `/invoices` | Invoices | `file-text` | `Read`. The query narrows the list: `state` (`draft`, `open`, `overdue`, `paid`, `void`), `aging` (`current`, `days1to30`, `days31to60`, `over60`, `all`), `month` (`2026-11`), `client` (a client id). `page` picks a page of 50 invoices. |
| `invoice` | `<Invoice>` | `InvoiceData` | `/invoices/:id` | | | `Read`. Throws a not-found error when no invoice has `req.params.id`. |
| `pay` | `<Pay>` | `PayData` | `/pay/:token` | | | No `authorize`. Throws a not-found error when `req.params.token` is not a token `invoiceToken` made, and for a draft. |

The `invoices` page shows what clients owe in four aging figures and their
total, each a link that narrows the list. Its tabs narrow the list by state.
The Open tab holds every sent invoice with a balance that is not late,
whether part of it is paid or not. Another page links to a month's invoices
with `?month=2026-11` and to a client's with `?client=<id>`, and the page
shows each of those filters as a chip that removes it.

The `invoice` page shows the buttons its state allows. A draft has Send and
Delete draft, and a form that adds, changes and removes its lines and sets
its due day and notes. A sent invoice with a balance has Record payment, Send
again, Void and Print. Void is disabled, with the reason, once the invoice
has a payment. A paid invoice has Print, and a void invoice has Print. The
public link is shown with a Copy link button on a sent or paid invoice when
the app passed no `sendInvoice` hook, and after Send on this page.

Route the `pay` page outside the app's sign-in and without the app's layout.
It shows the invoice, what is due and a Print button. It has no payment form.
Write how to pay in the invoice's `notes`, which the invoice prints.

One smaller template is exported for an app's own pages:

| Template | Import | Attributes |
|---|---|---|
| `InvoiceDocument` | `@elements/accounting-invoices/templates/invoice-document` | `invoice: InvoiceWithLines`, `business: Business`, `today: string`, `numberPrefix: string = "INV-"`, `currency: string = ""` (empty uses the invoice's own) |

`InvoiceDocument` is the invoice as a sheet of paper. Its stylesheet has the
print rules: on paper, every element that is not the invoice, not inside it
and not around it is removed, and every element around it becomes a plain
block. An app's sidebar and header are not printed, and the app adds no class
for that. The sheet prints black on white in dark mode too.

## Wiring

```jsoc
// config.jsoc
accountingInvoices: {
  path: "/invoices",
  payPath: "/pay",
  clientPath: "/clients",
  appUrl: env("APP_URL", "http://localhost:4000"),
  currency: "USD",
  numberPrefix: "INV-",
  termsDays: 30,
  tokenSecret: env("INVOICE_TOKEN_SECRET", ""),
  business: {
    name: "Harbor Ledger Studio",
    lines: ["18 Quay Street", "Portland, ME 04101"],
    email: "billing@harborledger.test",
  },
},
```

The example posts to `@elements/accounting-ledger`. Account 1010 is the bank, 1200 is
accounts receivable and 4000 is revenue. Each posting names the invoice or
the payment as its source, so posting it a second time keeps one entry.

```ts
// setup/packages.ts
import config from "#config";
import * as invoices from "@elements/accounting-invoices";
import { AccountingInvoicesAction } from "@elements/accounting-invoices";
import * as ledger from "@elements/accounting-ledger";
import { clientBillTo } from "#app/shared/clients";
import { requireRole } from "#app/shared/guard";

invoices.configure(config.accountingInvoices, {
  // Returns true to allow the action. requireRole throws when the signed-in
  // person does not have the role.
  authorize: (action) => {
    switch (action) {
      case AccountingInvoicesAction.Read:
        requireRole("staff");

        return true;

      default:
        requireRole("bookkeeper");

        return true;
    }
  },

  billTo: (clientId) => clientBillTo(clientId),

  // Issue: debit accounts receivable, credit revenue.
  onIssued: (invoice) => {
    ledger.post({
      postedOn: invoice.issuedOn ?? invoices.todayOn(),
      memo: `Invoice ${invoices.invoiceNumber(invoice.number, "INV-")} to ${invoice.billToName}`,
      source: "invoice",
      sourceId: invoice.id,
      lines: [
        { code: "1200", debitCents: invoice.totalCents, creditCents: 0 },
        { code: "4000", debitCents: 0, creditCents: invoice.totalCents },
      ],
    });
  },

  // Payment: debit the bank, credit accounts receivable.
  onPaid: (payment, invoice) => {
    ledger.post({
      postedOn: payment.paidOn,
      memo: `Payment on invoice ${invoices.invoiceNumber(invoice.number, "INV-")}`,
      source: "invoice.payment",
      sourceId: payment.id,
      lines: [
        { code: "1010", debitCents: payment.amountCents, creditCents: 0 },
        { code: "1200", debitCents: 0, creditCents: payment.amountCents },
      ],
    });
  },

  // Void: the entry of the issue with its sides swapped.
  onVoided: (invoice) => {
    ledger.post({
      postedOn: invoices.todayOn(),
      memo: `Void invoice ${invoices.invoiceNumber(invoice.number, "INV-")}`,
      source: "invoice.void",
      sourceId: invoice.id,
      lines: [
        { code: "4000", debitCents: invoice.totalCents, creditCents: 0 },
        { code: "1200", debitCents: 0, creditCents: invoice.totalCents },
      ],
    });
  },
});
```

`clientBillTo` and `requireRole` are the app's own functions. A throw in
`ledger.post`, such as a missing account, rolls the issue, the payment or the
void back with it.

```ts
// app/pages/invoices/invoice/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/accounting-invoices/pages/invoice";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    data: load(req, res),
  });
}
```

```ehtml
// app/pages/invoices/invoice/template.ehtml
import type { InvoiceData } from "@elements/accounting-invoices/pages/invoice";
import { Invoice } from "@elements/accounting-invoices/pages/invoice/template";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" (
  data: InvoiceData,
)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <SiteLayout>
      <Invoice {data} />
    </SiteLayout>
  </body>
</html>
```

```ts
// index.ts
import invoices from "#app/pages/invoices/invoices";
import invoice from "#app/pages/invoices/invoice";
import pay from "#app/pages/invoices/pay";

app.route("/invoices", invoices);
app.route("/invoices/:id", invoice);
app.route("/pay/:token", pay);
```

The `pay` wrapper is the same two files with `load` and `<Pay>` from
`@elements/accounting-invoices/pages/pay`, and with no layout around `<Pay>`.
