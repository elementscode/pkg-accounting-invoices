# @elements/accounting-invoices

Invoices for an Elements app: the invoices a business sends to its clients,
the lines of each invoice, and the payments received against it. The package
adds three tables, the functions that write and read them, a page that lists
the invoices with what clients owe, a page for one invoice, and a public page
a client opens from a signed link. Money is stored as an integer number of
cents.

## Integration

### Install

```bash Terminal
elements install @elements/accounting-invoices
```

### Config Keys

```jsoc config.jsoc
accountingInvoices: {
  tokenSecret: env("INVOICE_TOKEN_SECRET", "development-only-invoice-link-secret"),
  business: {
    name: "Acme Studio",
    lines: ["100 Main Street", "Portland, OR 97205"],
  },
},
```

`tokenSecret` signs the link a client opens, and Send refuses while it is
empty. In production set `INVOICE_TOKEN_SECRET` to a long random value.
`business` is the sender printed on every invoice. Every other key has a
working default (see Configuration).

### Setup

```ts setup/packages.ts
import { session } from "@elements/app";
import config from "#config";
import * as accountingInvoices from "@elements/accounting-invoices";

accountingInvoices.configure(config.accountingInvoices, {
  authorize: () => session.isLoggedIn(),
});
```

This `authorize` allows every action to a signed-in person. No page starts
an invoice: the app calls `createInvoice` (see API) where its own work
becomes billable, and a person changes the draft's lines on the page of the
invoice.

### Routes

These two pages work by themselves: the invoices page and the page of one
invoice. A link to a page the app does not route is `null`.
`app/shared/styles/page.css` is a file of every new app.

```ts app/pages/invoices/list/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/accounting-invoices/pages/invoices";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/invoices/list/template.ehtml
import "#app/shared/styles/page.css";
import type { InvoicesData } from "@elements/accounting-invoices/pages/invoices";
import { Invoices } from "@elements/accounting-invoices/pages/invoices/template";

<html lang="en" (data: InvoicesData)>
  <head><title>{data.title}</title></head>
  <body>
    <Invoices {data} links={{ invoice: (id) => `/invoices/${id}`, client: null }} />
  </body>
</html>
```

`app/pages/invoices/invoice/index.ts` is the same `index.ts` with `invoice`
in place of `invoices` in the import.

```ehtml app/pages/invoices/invoice/template.ehtml
import "#app/shared/styles/page.css";
import type { InvoiceData } from "@elements/accounting-invoices/pages/invoice";
import { Invoice } from "@elements/accounting-invoices/pages/invoice/template";

<html lang="en" (data: InvoiceData)>
  <head><title>{data.title}</title></head>
  <body>
    <Invoice {data} links={{ invoices: "/invoices", client: null, pay: null }} />
  </body>
</html>
```

```ts index.ts
import invoices from "#app/pages/invoices/list";
import invoice from "#app/pages/invoices/invoice";

app.route("/invoices", invoices);
app.route("/invoices/:id", invoice);
```

| Remaining page | Route line | `links` members | The `null` it replaces |
|---|---|---|---|
| `pay`, `<Pay>`, `PayData` | `app.route("/pay/:token", pay);`, outside the app's sign-in | none: `<Pay>` takes only `data` | `pay` on the page of one invoice: `` pay: (token) => `${appUrl}/pay/${token}` ``, where the page's route passes `appUrl: getAppUrl()` to its template |

`client` is the app's own page of one client:
`` client: (id) => `/clients/${id}` ``. The invoices page narrows its list
to one client with `?client=<id>` whether `client` is `null` or not.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/invoices` | Invoices | `file-text` |

### Hooks

The package needs no hook but `authorize`. It posts nothing to a ledger. The
app posts from `onIssued`, which runs inside the package's database
transaction, so the invoice and its journal entry are written together or
not at all. This example needs `@elements/accounting-ledger` and the
accounts `1100` and `4000` of its chart.

```ts app/books/invoices.ts
import * as ledger from "@elements/accounting-ledger";
import { todayOn } from "@elements/accounting-invoices/models";
import type { InvoiceWithLines } from "@elements/accounting-invoices/models";

/** @server */
export function postIssued(invoice: InvoiceWithLines): void {
  ledger.post({
    postedOn: invoice.issuedOn ?? todayOn(),
    memo: `Invoice ${invoice.number}, ${invoice.billToName}`,
    source: "invoice",
    sourceId: invoice.id,
    lines: [
      { code: "1100", debitCents: invoice.totalCents, creditCents: 0 },
      { code: "4000", debitCents: 0, creditCents: invoice.totalCents },
    ],
  });
}
```

The `configure` call under Setup takes the hook after `authorize`:

```ts setup/packages.ts
import { postIssued } from "#app/books/invoices";

accountingInvoices.configure(config.accountingInvoices, {
  authorize: () => session.isLoggedIn(),
  onIssued: postIssued,
});
```

`onPaid: (payment, invoice)` posts the same way: a debit to the bank
account and a credit to `1100`, with `source: "invoice.payment"`,
`sourceId: payment.id` and `postedOn: payment.paidOn`.

The package sends no email. Send issues the invoice and shows its link, and
the `sendInvoice` hook emails it: Emails has the hook written with Elements'
own `email()`, which needs no other package.

`elements scaffold show services` describes the services scaffold, which uses
this package in `setup/packages.ts` and
`app/pages/invoices/invoice/template.ehtml`.

## Exports

| Import | What it has |
|---|---|
| `@elements/accounting-invoices` | `configure` and every function and type under API. |
| `@elements/accounting-invoices/models` | The types, the enums and the functions that only compute. Browser code can import it. |
| `@elements/accounting-invoices/pages/<folder>` | A page's `load(req, res)`, its data type and its links type. |
| `@elements/accounting-invoices/pages/<folder>/template` | The page's template. |
| `@elements/accounting-invoices/templates/invoice-document` | `<InvoiceDocument>`, the invoice as a sheet of paper, with the print rules. Attributes: `invoice`, `business`, `today`, and optional `numberPrefix` and `currency`. |
| `@elements/accounting-invoices/templates/invoice-editor` | `<InvoiceEditor>`, the content of the `invoice` page. Attributes: the page's `data` and `links`, and optional `onChange`, a function called with the invoice each time the server answers a change to it (sent, voided, a payment, a line or the details saved). An app's page that shows something beside the invoice uses it in place of `<Invoice>` and reads that again in `onChange`. |
| `@elements/accounting-invoices/emails/invoice/template` | `<InvoiceBody>`, the body of the invoice's email. |

## Hooks

A hook may return a promise, and the package waits for it. Each `on` hook
runs inside the package's `db.tx()`, so a throw undoes the package's write.

| Hook | Type | When the package calls it |
|---|---|---|
| `authorize` | `(action: AccountingInvoicesAction) => boolean \| Promise<boolean>` | First in every `load` but the public page's, and first in every `@rpc` function. Only `true` allows. Any other answer, or no hook, is a `ForbiddenError`. An error the hook throws, such as `AuthError`, is thrown on unchanged. |
| `billTo` | `(clientId: string) => BillTo \| null \| Promise<BillTo \| null>` | In `issueInvoice`. The answer is copied onto the invoice, so a draft made last week is sent with today's address. Null keeps what the draft has. |
| `onIssued` | `(invoice: InvoiceWithLines) => unknown` | A draft was issued. |
| `onPaid` | `(payment: Payment, invoice: InvoiceWithLines) => unknown` | A payment was recorded. `invoice` already counts it. |
| `onVoided` | `(invoice: InvoiceWithLines) => unknown` | A sent invoice was made void. An app that posted the issue reverses that entry here with `reverse` of `@elements/accounting-ledger`. |
| `onLineRemoved` | `(line: Line, invoice: Invoice) => unknown` | A line was removed from a draft, or its draft was deleted. An app that marked time as billed releases it here. |
| `sendInvoice` | `(data: InvoiceEmailData) => boolean \| Promise<boolean>` | After the issue has committed, and on Send again. The app sends its own `@email` template and returns `true` when it sent. Emails has the hook and the fields of `InvoiceEmailData`. With no hook, or after any other answer, no email is sent, and the page of the invoice shows the link with a Copy link button when `links.pay` is not `null`. |

| Type a hook is given | Fields |
|---|---|
| `Invoice` | `id`, `number` (42, printed `INV-0042`), `clientId`, `billToName`, the seven other `billTo` columns under Tables, `issuedOn` and `dueOn` (a day or null), `status`, `sentAt`, `voidedAt`, `currency`, `notes`, and the computed `totalCents`, `paidCents`, `balanceCents` and `paidOn`. |
| `InvoiceWithLines` | An `Invoice` with `lines: Line[]` and `payments: Payment[]`. |
| `Line` | `id`, `invoiceId`, `position`, `description`, `quantity`, `unitPriceCents`, `amountCents`, and `source` with `sourceId`, each a string or null. |
| `Payment` | `id`, `invoiceId`, `paidOn`, `amountCents`, `method` (a `PaymentMethod`), `note` (a string or null). |
| `BillTo`, which `billTo` returns | `{ name, email, line1, line2, city, region, postalCode, country }`, each but `name` a string or null. |

## Pages

Every `load` returns `title`, which the template writes as its `<h1>`.

| Folder | Links type | What `load` reads | What the page shows |
|---|---|---|---|
| `invoices` | `InvoicesLinks`: `invoice: (id: string) => string`, `client: ((id: string) => string) \| null` | The query `state` (`draft`, `open`, `overdue`, `paid`, `void`), `aging` (an `AgingBucket` or `all`), `month` (`2026-11`), `client` (a client's id, a UUID) and `page`. One page is 50 invoices. | What clients owe in four aging figures and their total, a tab for each state, a chip for each filter that is set, and the invoices with their totals. |
| `invoice` | `InvoiceLinks`: `invoices: string`, `client: ((id: string) => string) \| null`, `pay: ((token: string) => string) \| null` | `req.params.id`, a UUID. Not found when no invoice has it. | A draft has Send, Delete draft and the form for its lines, due day and notes. A sent invoice with a balance has Record payment, Send again, Void and Print. A paid or void invoice has Print. |
| `pay` | none | `req.params.token`. Not found for a token `invoiceToken` did not make, and for a draft. | The invoice, what is due and a Print button. It has no payment form: write how to pay in the invoice's `notes`. |

`links.pay` is written in full with the app's address, because a person
copies the link. With `client` or `pay` set to `null`, the page writes the
client's name as text or leaves the link and its Copy link button out.

## Configuration

`configure(opts?: AccountingInvoicesOptions, hooks?: AccountingInvoicesHooks): void`

| Option | Type | Default | What it sets |
|---|---|---|---|
| `currency` | `string` | `"USD"` | The currency of a new invoice that names none. |
| `numberPrefix` | `string` | `"INV-"` | Written before the number, which is padded to four digits: `INV-0042`. |
| `termsDays` | `number` | `30` | The days from the issue day to the due day of an invoice that names no due day. |
| `tokenSecret` | `string` | `""` | Signs the token of the public link. `invoiceToken`, `invoiceEmailData`, `findInvoiceByToken` and `sendInvoice` throw while it is empty. |
| `business` | `Business` | `{ name: "", lines: [] }` | The sender: `{ name: string; lines: string[]; email?: string; phone?: string }`. |

## Emails

The `sendInvoice` hook is given an `InvoiceEmailData`, and
`invoiceEmailData(invoice, sentAt?)` returns the same data.

| Field | What it holds |
|---|---|
| `to` | The invoice's billing email, or null. |
| `name` | The name the invoice is addressed to. |
| `subject` | Such as "Invoice INV-0042 from Acme Studio". |
| `summary` | One sentence: the number, the business, the amount still owed and the due day. |
| `token` | The signed token of the invoice's public page. The app joins it to `getAppUrl()` and the route of its `pay` page. |
| `invoiceId` | The id of the invoice, a UUID. |
| `idempotencyKey` | `invoice:<id>:sent:<the second it was sent>`. |

This form of the hook needs no other package. The app's `@email` template
holds the package's `<InvoiceBody>`, the link is made from `getAppUrl()`, the
route of the app's `pay` page and `data.token`, and `email()` of
`@elements/app` sends it.

```ehtml app/emails/invoice/index.ehtml
import type { InvoiceEmailData } from "@elements/accounting-invoices/models";
import { InvoiceBody } from "@elements/accounting-invoices/emails/invoice/template";

/** @email */
<html lang="en" (
  data: InvoiceEmailData,
  url: string,
)>
  <body>
    <InvoiceBody {data} {url} />
  </body>
</html>
```

```ts setup/packages.ts
import { email, getAppUrl } from "@elements/app";
import InvoiceEmail from "#app/emails/invoice";

accountingInvoices.configure(config.accountingInvoices, {
  authorize: () => session.isLoggedIn(),
  sendInvoice: (data) => {
    if (data.to === null) {
      return false;
    }

    email({
      to: data.to,
      subject: data.subject,
      body: new InvoiceEmail({ data, url: `${getAppUrl()}/pay/${data.token}` }),
    });

    return true;
  },
});
```

In development the `config.jsoc` of a new app sets `email.live` to `false`,
so Elements sends no email and writes each email, with its link, to the log
of the job worker. `elements logs -service job` prints that log.

A real app sends it with `@elements/email`, which adds a layout, a record of
each message and a suppression list.

## API

A day is written `"2026-11-30"`. An amount is an integer count of cents. An
id is a UUID.

| Write | What it does |
|---|---|
| `createInvoice(input: NewInvoice): InvoiceWithLines` | Makes a draft. `NewInvoice` is `{ clientId, billTo, lines, dueOn?, notes?, currency? }`. `clientId` is the id of the app's own row for the client, a UUID. `billTo` is the `BillTo` under Hooks. A line is a `NewLine`: `{ description: "Design", quantity: 2, unitPriceCents: 15000, source?, sourceId? }`. |
| `addLine(invoiceId: string, line: NewLine): Line`, `updateLine(id: string, changes: Partial<NewLine>): Line`, `removeLine(id: string): void` | Change the lines of a draft. `removeLine` calls `onLineRemoved`. |
| `removeDraft(id: string): void` | Deletes a draft with its lines and calls `onLineRemoved` for each line. |
| `updateInvoiceDetails(id: string, details: { dueOn?: string; notes?: string }): InvoiceWithLines` | Sets the due day and the notes of a draft. An empty string clears one. |
| `issueInvoice(id: string, issuedOn?: string): InvoiceWithLines` | Makes a draft a sent invoice, today when no day is given. `dueOn` is the draft's, or `issuedOn` plus `termsDays`. It copies the answer of `billTo` and calls `onIssued`. It sends no email and does not call the `sendInvoice` hook: the `@rpc` function `sendInvoice` does. |
| `recordPayment(input: NewPayment): InvoiceWithLines` | Records a payment the business has already received and calls `onPaid`. It charges no card and moves no money. `NewPayment` is `{ invoiceId, amountCents: 30000, method: PaymentMethod.Check, paidOn?, note? }`. |
| `voidInvoice(id: string): InvoiceWithLines` | Makes a sent invoice with no payment void and calls `onVoided`. |

| Read | What it returns |
|---|---|
| `findInvoice(id: string): InvoiceWithLines`, `findInvoiceByNumber(number: number): InvoiceWithLines` | One invoice with its lines and payments. `findInvoice` throws a `NotFoundError`. |
| `listInvoices(filter?: InvoiceFilter): Invoice[]` | The invoices, the newest number first. The filter is `{ clientId?, state?, issuedFrom?, issuedTo?, today? }`. |
| `listInvoicesPage(filter?: InvoiceListFilter, page?: number): InvoiceListPage` | One page of `INVOICES_PAGE` (50) invoices as `{ invoices, total, totalCents, balanceCents, page }`. The filter is `{ tab?, aging?, month?, clientId?, today? }`. |
| `latestBillToName(clientId: string): string \| null` | The name a client's newest invoice is addressed to. |
| `invoiceToken(id: string): string`, `findInvoiceByToken(token: string): InvoiceWithLines \| null` | Make the signed token of an invoice's public page, and find the invoice of a token. |
| `aging(today?: string): Aging`, `receivables(today?: string): Receivables`, `owedByClient(today?: string): ClientOwed[]` | What clients owe: by aging bucket, in total with the overdue part, and for each client. |
| `invoicedByMonth(fromOn: string, toOn: string): MonthInvoiced[]`, `paymentsBetween(fromOn: string, toOn: string): Payment[]` | The sent invoices of each issue month, and the payments of a range of days. |

| `@rpc` function | What it does |
|---|---|
| `saveLine(invoiceId: string, line: NewLine & { id?: string }): InvoiceWithLines`, `deleteLine(invoiceId: string, lineId: string): InvoiceWithLines` | Add, change or remove a line of a draft. |
| `deleteDraft(id: string): void`, `saveInvoiceDetails(id, details): InvoiceWithLines` | The `@rpc` forms of `removeDraft` and `updateInvoiceDetails`. |
| `sendInvoice(id: string): SentInvoice` | Issues a draft, then calls the `sendInvoice` hook. On a sent invoice it only calls the hook. The answer is `{ invoice, token, emailed }`. |
| `addPayment(input: NewPayment): InvoiceWithLines`, `voidSentInvoice(id: string): InvoiceWithLines` | The `@rpc` forms of `recordPayment` and `voidInvoice`. |

`@elements/accounting-invoices/models` also has the functions a template
uses: `invoiceNumber`, `invoiceState`, `invoiceStateName`, `agingBucket`,
`agingBucketName`, `isOwed`, `daysOverdue`, `billToOf`, `addressLines`,
`todayOn`, `addDays`, `daysBetween`, `formatMoney`, `formatQuantity`,
`formatDay`, `formatMonth`, `paymentMethodName` and `parseCents`.

## Permissions

| `AccountingInvoicesAction` | Functions that pass it to `authorize` |
|---|---|
| `Read` | The `load` of the `invoices` and `invoice` pages |
| `Manage` | `saveLine`, `deleteLine`, `deleteDraft`, `saveInvoiceDetails` |
| `Send` | `sendInvoice` |
| `RecordPayment` | `addPayment` |
| `Void` | `voidSentInvoice` |

The `load` of the `pay` page does not call `authorize`: the signed token in
the path is the permission. A function with no `@rpc` build tag, such as
`createInvoice`, does not call `authorize` either. The app code that calls
it decides who may.

## Tables

The tables are in the `accountingInvoices` Postgres schema. Every table has
`id` (a UUID), `createdAt` and `updatedAt`.

| Table | Columns |
|---|---|
| `invoices` | `number` (unique, from the sequence `accountingInvoices.invoiceNumbers`), `clientId`, `billToName`, `billToEmail`, `billToLine1`, `billToLine2`, `billToCity`, `billToRegion`, `billToPostalCode`, `billToCountry`, `issuedOn`, `dueOn`, `status`, `sentAt`, `voidedAt`, `currency` (three capital letters), `notes`. |
| `lines` | `invoiceId` (deleted with its draft), `position` (unique on an invoice, from 1), `description`, `quantity` (`numeric(12,2)`, above zero), `unitPriceCents` (zero or more), `amountCents` (generated: the quantity times the unit price, rounded to a cent), and `source` with `sourceId`, both null or both set. |
| `payments` | `invoiceId`, `paidOn`, `amountCents` (above zero), `method`, `note`. |

- `clientId` is the id of the app's row for the client and has no foreign
  key. `source` and `sourceId` on a line name what the line bills in the
  app's words, such as `task` and a task's id.
- The client's name and address are copied onto the invoice when it is
  issued, and a later change of the client's address does not change them.
- No total is stored. Each function that reads an invoice returns
  `totalCents`, `paidCents`, `balanceCents` (0 on a void invoice) and
  `paidOn`, the day of the payment that brought the balance to zero.
- A status moves from `draft` to `sent` and from `sent` to `void`, and the
  database refuses any other change.
- Once an invoice is sent, its number, client, bill-to columns, currency,
  issue day and lines cannot change, and the invoice cannot be deleted.
  `dueOn` and `notes` can still change.
- An invoice is sent only with a total above zero, and made void only while
  it has no payment. A payment is refused on an invoice that is not `sent`
  and when it would take the payments over the total. A payment is never
  changed or deleted.

## Enums

Each is exported from `@elements/accounting-invoices/models`.

| Postgres type | TypeScript `enum` | Values |
|---|---|---|
| `accountingInvoices.invoiceStatus` | `InvoiceStatus` | `draft`, `sent`, `void` |
| `accountingInvoices.paymentMethod` | `PaymentMethod` | `bankTransfer`, `check`, `card`, `cash`, `other` |
| not a column | `InvoiceState` | `draft`, `open`, `partlyPaid`, `paid`, `overdue`, `void`. `invoiceState(invoice, today)` works it out from the payments and the due day. |
| not a column | `AgingBucket` | `current`, `days1to30`, `days31to60`, `over60`. `agingBucket(dueOn, today)` works it out. |
