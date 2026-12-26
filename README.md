![The invoices page: totals owed by age, current to over 60 days, and a table of invoices with client, issue and due dates, state, total and balance.](.github/accounting-invoices.png)

# @elements/accounting-invoices

The invoices a business sends to its clients, with their lines and the
payments received: a page that lists the invoices, a page for one invoice,
and a public page a client opens from a signed link. Money is an integer
number of cents.

Install [Elements](https://elements.dev), then add this package to your app:

```bash Terminal
elements install @elements/accounting-invoices
```

Or tell your agent to add `@elements/accounting-invoices` to your app.

## Integration

### Install

```bash Terminal
elements install @elements/accounting-invoices
```

### Config Keys

```jsoc config.jsoc
accountingInvoices: {
  tokenSecret: env!("INVOICE_TOKEN_SECRET"),
  business: {
    name: "Acme Studio",
    lines: ["100 Main Street", "Portland, OR 97205"],
  },
},
```

```text config/env/development.env
INVOICE_TOKEN_SECRET=development-only-invoice-link-secret
```

`tokenSecret` signs the link a client opens. A deploy must set
`INVOICE_TOKEN_SECRET`, to a long random value, or the build fails.
`business` is the sender printed on every invoice. Every other key has a
working default: see Configuration.

### Setup

```ts setup/packages.ts
import config from "#config";
import * as accountingInvoices from "@elements/accounting-invoices";
import { AccountingInvoicesAction } from "@elements/accounting-invoices/models";
import * as auth from "@elements/auth";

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

accountingInvoices.configure(config.accountingInvoices, { authorize });
```

`authorize` is required. `auth.requireRoles` reads the signed-in user's
roles from the app's users table and throws unless the user has each one.
The package asks the hook only about a signed-in user. No page starts an
invoice: the app calls `createInvoice` (see API), and a person changes the
draft's lines on the page of the invoice.

### Routes

```ts index.ts
import invoices from "#app/pages/invoices/list";
import invoice from "#app/pages/invoices/invoice";

app.route("/invoices", invoices);
app.route("/invoices/:id", invoice);
```

```ts app/pages/invoices/list/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/accounting-invoices/pages/invoices";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/invoices/list/template.ehtml
import "./style.css";
import type { InvoicesData } from "@elements/accounting-invoices/pages/invoices";
import { Invoices } from "@elements/accounting-invoices/pages/invoices/template";

<html lang="en" (data: InvoicesData)>
  <head><title>{data.title}</title></head>
  <body>
    <Invoices {data} links={{ invoice: (id) => `/invoices/${id}`, client: null }} />
  </body>
</html>
```

```css app/pages/invoices/list/style.css
@import "#app/shared/styles/page.css";
```

The page of one invoice is written the same way from `pages/invoice`, with
`InvoiceData` and this tag:

```ehtml
<Invoice {data} links={{ invoices: "/invoices", client: null, pay: null }} />
```

A link to a page the app does not route is `null`. `client` is the app's own
page of one client, `` (id) => `/clients/${id}` ``. The public page is
`pages/pay`, `PayData` and `<Pay {data} />`, routed outside the app's
sign-in with `app.route("/pay/:token", pay);`. With it routed, `pay` is
`` (token) => `${appUrl}/pay/${token}` ``, where the invoice page's route
passes `appUrl: getAppUrl()` to its template.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/invoices` | Invoices | `file-text` |

### Hooks

The package posts nothing to a ledger. The app posts from `onIssued` and
`onPaid`, which run inside the package's database transaction, with one
function of `@elements/accounting-ledger` each.

```ts app/books/invoices.ts
import * as ledger from "@elements/accounting-ledger";
import { todayOn } from "@elements/accounting-invoices/models";
import type { InvoiceWithLines, Payment } from "@elements/accounting-invoices/models";

/** @server */
export function postIssued(invoice: InvoiceWithLines): void {
  ledger.postInvoice({
    source: "invoice",
    sourceId: invoice.id,
    postedOn: invoice.issuedOn ?? todayOn(),
    memo: `Invoice ${invoice.number}, ${invoice.billToName}`,
    amountCents: invoice.totalCents,
  });
}

/** @server */
export function postPaid(payment: Payment, invoice: InvoiceWithLines): void {
  ledger.postReceipt({
    source: "invoice.payment",
    sourceId: payment.id,
    postedOn: payment.paidOn,
    memo: `Payment on invoice ${invoice.number}`,
    amountCents: payment.amountCents,
  });
}
```

The `configure` call takes them as `onIssued: postIssued` and
`onPaid: postPaid` after `authorize`.

Send issues the invoice and shows its link, and the app's `sendInvoice` hook
emails it: see Emails. The other optional hooks are
`billTo`, `onVoided` and `onLineRemoved`: see Hooks.
`elements scaffold show services` describes an app with
`@elements/accounting-invoices`.

## Hooks

The package awaits each hook. Each `on` hook runs inside the package's
`db.tx()`, so a throw undoes the package's write.

| Hook | Type | When the package calls it |
|---|---|---|
| `authorize` | `(action: AccountingInvoicesAction) => boolean \| Promise<boolean>` | First in every `load` but the public page's, and first in every `@rpc` function, for a signed-in user. Only `true` allows. Any other answer, or no hook, is a `ForbiddenError`. With nobody signed in the package throws an `AuthError` itself and does not call the hook. An error the hook throws is thrown on unchanged. |
| `billTo` | `(clientId: string) => BillTo \| null \| Promise<BillTo \| null>` | In `issueInvoice`. The answer is copied onto the invoice. Null keeps the draft's. |
| `onIssued` | `(invoice: InvoiceWithLines) => unknown` | A draft was issued. |
| `onPaid` | `(payment: Payment, invoice: InvoiceWithLines) => unknown` | A payment was recorded. `invoice` already counts it. |
| `onVoided` | `(invoice: InvoiceWithLines) => unknown` | A sent invoice was made void. An app that posted the issue reverses that entry here with `reverse` of `@elements/accounting-ledger`. |
| `onLineRemoved` | `(line: Line, invoice: Invoice) => unknown` | A line was removed from a draft, or its draft was deleted. An app that marked time as billed releases it here. |
| `sendInvoice` | `(data: InvoiceEmailData) => boolean \| Promise<boolean>` | After the issue has committed, and on Send again. Returns `true` when the app sent the email. The page of a sent invoice shows the link with a Copy link button when `links.pay` is not `null`. |

| Type | Fields |
|---|---|
| `Invoice` | `id`, the columns of `invoices` under Tables (`number` is 42, printed `INV-0042`), and the computed `totalCents`, `paidCents`, `balanceCents` (what a sent invoice still owes, 0 on a draft and on a void invoice) and `paidOn`. |
| `InvoiceWithLines` | An `Invoice` with `lines: Line[]` and `payments: Payment[]`. |
| `PrintedInvoice` | The fields of an invoice that its sheet prints: the number, the bill-to, the days, the status, the amounts and the notes, with each line's description, quantity and amounts and each payment's day, amount and method. `printedInvoice(invoice)` returns it, and the `pay` page's `data.invoice` is one. |
| `Line`, `Payment` | `id` and the columns of the row under Tables. |
| `BillTo` | `{ name, email, line1, line2, city, region, postalCode, country }`, each but `name` a string or null. `name` is at most 200 characters. `email` is one address of at most 254 characters, which `isMailbox` checks. |

## Pages

`@elements/accounting-invoices/pages/<folder>` exports `load`, the data type
and the links type. `links.pay` is written in full with the app's address,
because a person copies the link.

| Folder | Links type | What `load` reads |
|---|---|---|
| `invoices` | `InvoicesLinks`: `invoice`, `client` (or `null`) | The query `state` (`draft`, `open`, `overdue`, `paid`, `void`), `aging` (an `AgingBucket` or `all`), `month` (`2026-11`), `client` (a client's id) and `page`. One page is 50 invoices. |
| `invoice` | `InvoiceLinks`: `invoices`, `client` (or `null`), `pay` (or `null`) | `req.params.id`. Not found when no invoice has it. |
| `pay` | none | `req.params.token`. Not found for a token `invoiceToken` did not make, and for a draft. The page has no payment form: write how to pay in the invoice's `notes`. |

| Smaller template | Attributes |
|---|---|
| `<InvoiceDocument>` in `templates/invoice-document` | The invoice as a sheet of paper, with the print rules: `invoice`, `business`, `today`, and optional `numberPrefix` and `currency`. |
| `<InvoiceEditor>` in `templates/invoice-editor` | The content of the `invoice` page, for an app's page that shows more than the invoice: the page's `data` and `links`, and optional `onChange`, called with the invoice after each change. |
| `<InvoiceBody>` in `emails/invoice/template` | The body of the invoice's email: `data` and `url`. |

## Configuration

`configure(opts?: AccountingInvoicesOptions, hooks?: AccountingInvoicesHooks): void`

| Option | Type | Default | Meaning |
|---|---|---|---|
| `currency` | `string` | `"USD"` | The currency of a new invoice that names none. |
| `numberPrefix` | `string` | `"INV-"` | Written before the number, which is padded to four digits: `INV-0042`. |
| `termsDays` | `number` | `30` | The days from the issue day to the due day of an invoice that names no due day. |
| `tokenSecret` | `string` | `""` | Signs the token of the public link. `invoiceToken`, `invoiceEmailData`, `findInvoiceByToken` and `sendInvoice` throw while it is empty. |
| `business` | `Business` | `{ name: "", lines: [] }` | The sender: `{ name: string; lines: string[]; email?: string; phone?: string }`. |

## Emails

The `sendInvoice` hook is given an `InvoiceEmailData`, and
`invoiceEmailData(invoice, sentAt?)` returns the same data: `to` (the
invoice's billing email, or null), `name`, `subject` ("Invoice INV-0042 from
Acme Studio"), `summary` (one sentence with the amount owed and the due
day), `token` (the signed token of the public page), `invoiceId` and
`idempotencyKey` (`invoice:<id>:sent:<the second it was sent>`).

This form of the hook needs no other package: `email()` of `@elements/app`
sends the app's `@email` template. An app with `@elements/email` calls its
`send` in place of `email()`.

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
  authorize,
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

In development `elements logs -service job` prints each email with its link.

## API

A day is written `"2026-11-30"`. An id is a UUID. A parameter with no type
below is a `string`.

| Write | Result | Access |
|---|---|---|
| `createInvoice(input: NewInvoice): InvoiceWithLines` | Makes a draft from `{ clientId, billTo, lines, dueOn?, notes?, currency? }`. `clientId` is the id of the app's own row for the client, a UUID. `billTo` is the `BillTo` under Hooks. A line is a `NewLine`: `{ description: "Design", quantity: 2, unitPriceCents: 15000, source?, sourceId? }`. | the caller authorizes |
| `addLine(invoiceId, line: NewLine): Line`, `updateLine(id, changes: Partial<NewLine>): Line`, `removeLine(id): void` | Change the lines of a draft. `removeLine` calls `onLineRemoved`. | the caller authorizes |
| `removeDraft(id): void` | Deletes a draft with its lines and calls `onLineRemoved` for each line. | the caller authorizes |
| `updateInvoiceDetails(id, details: { dueOn?, notes? }): InvoiceWithLines` | Sets the due day and the notes of a draft. An empty string clears one. | the caller authorizes |
| `issueInvoice(id, issuedOn?): InvoiceWithLines` | Makes a draft a sent invoice, today when no day is given. `dueOn` is the draft's, or `issuedOn` plus `termsDays`. Calls `billTo` and `onIssued`, and not the `sendInvoice` hook: the `@rpc` function `sendInvoice` does. | the caller authorizes |
| `recordPayment(input: NewPayment): InvoiceWithLines` | Records a payment the business has already received and calls `onPaid`. It charges no card. `NewPayment` is `{ invoiceId, amountCents: 30000, method: PaymentMethod.Check, paidOn?, note? }`. | the caller authorizes |
| `voidInvoice(id): InvoiceWithLines` | Makes a sent invoice with no payment void and calls `onVoided`. | the caller authorizes |

| Read | Result | Access |
|---|---|---|
| `findInvoice(id): InvoiceWithLines`, `findInvoiceByNumber(number: number): InvoiceWithLines` | One invoice with its lines and payments. `findInvoice` throws a `NotFoundError`. | the caller authorizes |
| `listInvoices(filter?: InvoiceFilter): Invoice[]` | The invoices, the newest number first. The filter is `{ clientId?, state?, issuedFrom?, issuedTo?, today? }`. | the caller authorizes |
| `listInvoicesPage(filter?: InvoiceListFilter, page?: number): InvoiceListPage` | One page of `INVOICES_PAGE` (50) invoices as `{ invoices, total, totalCents, balanceCents, page }`. The filter is `{ tab?, aging?, month?, clientId?, today? }`. | the caller authorizes |
| `latestBillToName(clientId): string \| null` | The name a client's newest invoice is addressed to. | the caller authorizes |
| `invoiceToken(id): string`, `findInvoiceByToken(token): InvoiceWithLines \| null` | Make the signed token of an invoice's public page, and find the invoice of a token. The signature is over a fixed purpose and the invoice's id, so it opens that page and nothing else. A void invoice's page says it was voided and that nothing is due. | the caller authorizes |
| `aging(today?): Aging`, `receivables(today?): Receivables`, `owedByClient(today?): ClientOwed[]` | The amounts clients owe: by aging bucket, in total with the overdue part, and for each client. | the caller authorizes |
| `invoicedByMonth(fromOn, toOn): MonthInvoiced[]`, `paymentsBetween(fromOn, toOn): Payment[]` | The sent invoices of each issue month, and the payments of a range of days. | the caller authorizes |

| `@rpc` function | Result | Access |
|---|---|---|
| `saveLine(invoiceId, line: NewLine & { id?: string }): InvoiceWithLines`, `deleteLine(invoiceId, lineId): InvoiceWithLines` | Add, change or remove a line of a draft. `saveLine` stores the line's `description`, `quantity` and `unitPriceCents`. A line of another invoice is not found. | checks access itself |
| `deleteDraft(id): void`, `saveInvoiceDetails(id, details): InvoiceWithLines` | The `@rpc` forms of `removeDraft` and `updateInvoiceDetails`. | checks access itself |
| `sendInvoice(id): SentInvoice` | Issues a draft, then calls the `sendInvoice` hook. On a sent invoice it only calls the hook. The answer is `{ invoice, token, emailed }`. | checks access itself |
| `addPayment(input: NewPayment): InvoiceWithLines`, `voidSentInvoice(id): InvoiceWithLines` | The `@rpc` forms of `recordPayment` and `voidInvoice`. | checks access itself |

The database refuses these changes, and the function throws:

- A status moves only from `draft` to `sent` and from `sent` to `void`.
- An invoice is sent only with a total above zero, and made void only while
  it has no payment.
- Once an invoice is sent, only `dueOn` and `notes` can change, and the
  invoice cannot be deleted.
- A payment is refused on an invoice that is not `sent` and when it would
  take the payments over the total. A payment is never changed or deleted.

`@elements/accounting-invoices/models` has the types, the enums and the
functions that only compute, such as `invoiceNumber`, `invoiceState`,
`billToOf`, `todayOn`, `addDays`, `formatMoney`, `formatDay` and
`parseCents`. Browser code can import it.

## Permissions

The `load` of the `pay` page calls no `authorize`: the signed token is the
permission, and it is the one function a person reaches without signing in.
Every action below needs a signed-in user.

| `AccountingInvoicesAction` | Functions that pass it to `authorize` |
|---|---|
| `Read` | The `load` of the `invoices` and `invoice` pages, and every `@rpc` function that returns the invoice, after its own action: all but `deleteDraft` |
| `Manage` | `saveLine`, `deleteLine`, `deleteDraft`, `saveInvoiceDetails` |
| `Send` | `sendInvoice` |
| `RecordPayment` | `addPayment` |
| `Void` | `voidSentInvoice` |

## Tables

Schema `accountingInvoices`. Every table has `id` (a UUID), `createdAt` and
`updatedAt`. No total is stored. `clientId` has no foreign key. `source` and
`sourceId` on a line name the record the line bills, such as `task` and a
task's id.

| Table | Columns |
|---|---|
| `invoices` | `number` (unique, from the sequence `accountingInvoices.invoiceNumbers`), `clientId`, `billToName`, `billToEmail`, `billToLine1`, `billToLine2`, `billToCity`, `billToRegion`, `billToPostalCode`, `billToCountry`, `issuedOn`, `dueOn`, `status`, `sentAt`, `voidedAt`, `currency` (three capital letters), `notes` |
| `lines` | `invoiceId` (deleted with its draft), `position` (unique on an invoice, from 1), `description`, `quantity` (`numeric(12,2)`, above zero), `unitPriceCents` (zero or more), `amountCents` (generated), and `source` with `sourceId`, both null or both set |
| `payments` | `invoiceId`, `paidOn`, `amountCents` (above zero), `method`, `note` |

## Values

Each is exported from `@elements/accounting-invoices/models`.

| Column | TypeScript `enum` | Values |
|---|---|---|
| `invoices.status` | `InvoiceStatus` | `draft`, `sent`, `void` |
| `payments.method` | `PaymentMethod` | `bankTransfer`, `check`, `card`, `cash`, `other` |
| not a column | `InvoiceState` | `draft`, `open`, `partlyPaid`, `paid`, `overdue`, `void`, from `invoiceState(invoice, today)` |
| not a column | `AgingBucket` | `current`, `days1to30`, `days31to60`, `over60`, from `agingBucket(dueOn, today)` |
