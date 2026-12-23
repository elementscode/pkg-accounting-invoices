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

## Integration

The examples are copied from the scaffold `apps/services`, which also
installs `@elements/auth`, `@elements/accounting-ledger`,
`@elements/work-clients`, `@elements/work-tasks` and `@elements/email`. The
hooks below call all five.

### Install

```bash Terminal
elements install @elements/accounting-invoices
```

### Config Keys

The package reads one section of the app's `config.jsoc`. The section holds
settings. It has no path and no address: the app's `index.ts` routes the
pages, and each page's template takes its links from the app's page.

```jsoc config.jsoc
accountingInvoices: {
  currency: "USD",
  numberPrefix: "INV-",
  termsDays: 30,
  tokenSecret: env("INVOICE_TOKEN_SECRET", "development-only-invoice-link-secret"),
  business: {
    name: "Services",
    lines: ["100 Main Street", "Portland, OR 97205"],
    email: "accounts@services.test",
    phone: "(503) 555-0100",
  },
},
```

The section works in development as written here, because the `env()` call
has a second argument that is used when the variable is not set. One key
needs a production value. `tokenSecret` signs the token in the link a client
opens without signing in: set `INVOICE_TOKEN_SECRET` to a long random value
that you generate and keep. `business` is the sender printed at the top of
every invoice.

### Setup

The call goes in `setup/packages.ts`, which the web server, the job worker
and tests all run. `apps/services` casts the section to
`AccountingInvoicesOptions`, and `numberOf` and `issuedPostingOf` are
functions of the same file. The `sendInvoice` hook builds the link in the
email: `getAppUrl()` is the app's address, `/pay/` is the route the app
gave the public page in `index.ts`, and `data.token` is the signed token.

```ts setup/packages.ts
import { getAppUrl } from "@elements/app";
import config from "#config";
import * as accountingInvoices from "@elements/accounting-invoices";
import type { AccountingInvoicesOptions } from "@elements/accounting-invoices";
import { invoiceNumber } from "@elements/accounting-invoices/models";
import type { InvoiceWithLines } from "@elements/accounting-invoices/models";
import * as ledger from "@elements/accounting-ledger";
import * as email from "@elements/email";
import { MessageKind, SendOutcome } from "@elements/email/models";
import * as workClients from "@elements/work-clients";
import * as workTasks from "@elements/work-tasks";
import InvoiceEmail from "#app/emails/invoice";
import { issuedPosting, paidPosting } from "#app/shared/books/postings";
import { authorizeAccountingInvoices } from "#app/shared/guard";
import { billToOf, today } from "#app/shared/work/invoicing";

/* An invoice's number as it is printed, such as "INV-0412". */
function numberOf(invoice: InvoiceWithLines): string {
  return invoiceNumber(invoice.number, config.accountingInvoices.numberPrefix);
}

/* The journal entry that was posted when an invoice was issued. */
function issuedPostingOf(invoice: InvoiceWithLines) {
  return issuedPosting({
    id: invoice.id,
    number: numberOf(invoice),
    clientName: invoice.billToName,
    issuedOn: invoice.issuedOn ?? today(),
    totalCents: invoice.totalCents,
  });
}

accountingInvoices.configure(config.accountingInvoices as AccountingInvoicesOptions, {
  authorize: authorizeAccountingInvoices,
  billTo: (clientId) => billToOf(workClients.findClient(clientId)),

  onIssued: (invoice) => {
    ledger.post(issuedPostingOf(invoice));
  },

  onPaid: (payment, invoice) => {
    ledger.post(
      paidPosting({
        id: payment.id,
        number: numberOf(invoice),
        clientName: invoice.billToName,
        paidOn: payment.paidOn,
        amountCents: payment.amountCents,
      }),
    );
  },

  onVoided: (invoice) => {
    // Posting the issue entry again writes nothing and returns the id of
    // the entry posted when the invoice was issued.
    const issuedId = ledger.post(issuedPostingOf(invoice));

    ledger.reverse(issuedId, {
      postedOn: today(),
      memo: `Void ${numberOf(invoice)}, ${invoice.billToName}`,
    });

    workTasks.releaseBilled(invoice.lines.map((line) => line.id));
  },

  onLineRemoved: (line) => {
    workTasks.releaseBilled([line.id]);
  },

  sendInvoice: (data) => {
    if (data.to === null) {
      return false;
    }

    const sent = email.send({
      to: data.to,
      subject: data.subject,
      body: new InvoiceEmail({
        layout: email.layoutData(),
        data,
        url: `${getAppUrl()}/pay/${data.token}`,
      }),
      kind: MessageKind.Transactional,
      idempotencyKey: data.idempotencyKey,
    });

    // An address on the suppression list gets no mail, and the invoice's
    // page then shows the link to copy.
    return sent.outcome === SendOutcome.Sent || sent.outcome === SendOutcome.Duplicate;
  },
});
```

### Routes

The package has three pages: the invoices page, the page of one invoice, and
the public page a client opens from a signed link. Each is a page of the app,
which holds `<html>` and the app's layout, and which gives the package's
template its `links`: where each link of the page leads. A link that takes
an id is a function. `links` is required, so an app's page that leaves one
out does not compile. This is the invoices page of `apps/services`.
`shellFor`, `Shell`, `SiteLayout` and the favicon are files of that
scaffold. A tab, an aging figure, a filter and a page of the list are
queries on the same page, so they need no link.

```ts app/pages/invoices/list/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/accounting-invoices/pages/invoices";
import { shellFor } from "#app/shared/shell";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    shell: shellFor(req),
    data: load(req, res),
  });
}
```

```ehtml app/pages/invoices/list/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { InvoicesData } from "@elements/accounting-invoices/pages/invoices";
import { Invoices } from "@elements/accounting-invoices/pages/invoices/template";
import { Shell } from "#app/shared/site";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" class="page-invoices-list" (
  shell: Shell = { sidebarOpen: true, userName: "" },
  data: InvoicesData,
)>
  <head>
    <title>{data.title}</title>
    <meta name="description" content="Every invoice, its state and what is still owed.">
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <SiteLayout {shell} active="invoices">
      <Invoices
        {data}
        links={{
          invoice: (id: string) => `/b/invoices/${id}`,
          client: (id: string) => `/b/clients/${id}`,
        }}
      />
    </SiteLayout>
  </body>
</html>
```

The page of one invoice shows the link a client opens, for the person to
copy, so its route gives the template the app's address from `getAppUrl()`,
which runs on the server.

```ts app/pages/invoices/invoice/index.ts
import { Request, Response, getAppUrl } from "@elements/app";
import load from "@elements/accounting-invoices/pages/invoice";
import { shellFor } from "#app/shared/shell";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    shell: shellFor(req),
    appUrl: getAppUrl(),
    data: load(req, res),
  });
}
```

```ehtml app/pages/invoices/invoice/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { InvoiceData } from "@elements/accounting-invoices/pages/invoice";
import { Invoice } from "@elements/accounting-invoices/pages/invoice/template";
import { Shell } from "#app/shared/site";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" class="page-invoices-invoice" (
  shell: Shell = { sidebarOpen: true, userName: "" },
  appUrl: string,
  data: InvoiceData,
)>
  <head>
    <title>{data.title}</title>
    <meta name="description" content="One invoice, its lines and its payments.">
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <SiteLayout {shell} active="invoices">
      <Invoice
        {data}
        links={{
          invoices: "/b/invoices",
          client: (id: string) => `/b/clients/${id}`,
          pay: (token: string) => `${appUrl}/pay/${token}`,
        }}
      />
    </SiteLayout>
  </body>
</html>
```

The public page is outside the business application, in the layout of the
public site. It links nowhere, so `<Pay>` takes no `links`. `currentViewer`, `Viewer`, `NOBODY` and `PublicLayout` are files
of `apps/services`.

```ts app/pages/pay/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/accounting-invoices/pages/pay";
import { currentViewer } from "#app/shared/viewer";
import html from "./template";

/* An invoice as its client sees it, from the signed link the firm sent. No
   sign in is needed: the package's load checks the token in the link. */
export default function route(req: Request, res: Response) {
  return new html({
    viewer: currentViewer(),
    data: load(req, res),
  });
}
```

```ehtml app/pages/pay/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { PayData } from "@elements/accounting-invoices/pages/pay";
import { Pay } from "@elements/accounting-invoices/pages/pay/template";
import { PublicLayout } from "#app/shared/templates/public-layout";
import { NOBODY, Viewer } from "#app/shared/viewer";

<html lang="en" class="page-pay" (
  viewer: Viewer = NOBODY,
  data: PayData,
)>
  <head>
    <title>{data.title}</title>
    <meta name="robots" content="noindex">
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <PublicLayout {viewer}>
      <div class="page-shell pay-page">
        <Pay {data} />
      </div>
    </PublicLayout>
  </body>
</html>
```

The routes go in `index.ts`, and they are the one place that decides the
paths. The page of one invoice reads `req.params.id` and the public page
reads `req.params.token`, so their routes name those two segments. The
paths written in the `links` above and in the `sendInvoice` hook are these
routes. The app's middleware lets every path under `/pay/` through without a
session.

```ts index.ts
import invoices from "#app/pages/invoices/list";
import invoice from "#app/pages/invoices/invoice";
import pay from "#app/pages/pay";

app.route("/pay/:token", pay);
app.route("/b/invoices", invoices);
app.route("/b/invoices/:id", invoice);
```

### Menu

The menu entry for the invoices page, in the form of the menu list in
`app/shared/templates/site-layout/index.ehtml`. The page of one invoice and
the public page have no menu entry.

```ts app/shared/templates/site-layout/index.ehtml
{ page: "invoices", label: "Invoices", href: "/b/invoices", icon: "file-text", audience: "finance" },
```

### Hooks

The call under "Setup" passes every hook of the package. The files below are
the app's files that the call imports.

`authorize` decides who may take each action. The package allows an action
only when the hook returns `true`. The app keeps one list of roles for each
action and checks it with `requireRoles` of `@elements/auth`, which throws
when nobody is signed in or a role is missing. `FINANCE` is
`["staff", "finance"]`.

```ts app/shared/guard.ts
import { AccountingInvoicesAction } from "@elements/accounting-invoices/models";
import * as auth from "@elements/auth";
import { FINANCE } from "./access";

const ACCOUNTING_INVOICES: Record<AccountingInvoicesAction, string[]> = {
  [AccountingInvoicesAction.Read]: FINANCE,
  [AccountingInvoicesAction.Manage]: FINANCE,
  [AccountingInvoicesAction.Send]: FINANCE,
  [AccountingInvoicesAction.RecordPayment]: FINANCE,
  [AccountingInvoicesAction.Void]: FINANCE,
};

/** @server */
export function authorizeAccountingInvoices(action: AccountingInvoicesAction): boolean {
  auth.requireRoles(ACCOUNTING_INVOICES[action]);

  return true;
}
```

`billTo` returns the name and address an invoice is addressed to when it is
issued. The app reads them from the client's row of `@elements/work-clients`:

```ts app/shared/work/invoicing.ts
import type { BillTo } from "@elements/accounting-invoices/models";
import type { Client } from "@elements/work-clients/models";

/** The name and address an invoice to a client is sent to. */
export function billToOf(client: Client): BillTo {
  return {
    name: client.name,
    email: client.billingEmail,
    line1: client.addressLine1,
    line2: client.addressLine2,
    city: client.city,
    region: client.region,
    postalCode: client.postalCode,
    country: client.country,
  };
}
```

`onIssued` and `onPaid` each post one journal entry to
`@elements/accounting-ledger`, in the same database transaction as the
invoice or the payment. Each posting names the invoice or the payment as its
source, so posting it a second time keeps one entry. `CODES` is the app's
list of account codes in `app/shared/books/chart.ts`.

```ts app/shared/books/postings.ts
import type { Posting } from "@elements/accounting-ledger/models";
import { CODES } from "./chart";

/** An issued invoice. Its total is an integer count of cents. */
export interface IssuedInvoice {
  id: string;

  /** The invoice's number as it is printed, such as "INV-0412". */
  number: string;
  clientName: string;
  issuedOn: string;
  totalCents: number;
}

export function issuedPosting(invoice: IssuedInvoice): Posting {
  return {
    postedOn: invoice.issuedOn,
    memo: `${invoice.number}, ${invoice.clientName}`,
    source: "invoice",
    sourceId: invoice.id,
    lines: [
      { code: CODES.receivables, debitCents: invoice.totalCents, creditCents: 0 },
      { code: CODES.fees, debitCents: 0, creditCents: invoice.totalCents },
    ],
  };
}

/** A payment received against an invoice. Its amount is an integer count of cents. */
export interface ReceivedPayment {
  id: string;
  number: string;
  clientName: string;
  paidOn: string;
  amountCents: number;
}

export function paidPosting(payment: ReceivedPayment): Posting {
  return {
    postedOn: payment.paidOn,
    memo: `Payment on ${payment.number}, ${payment.clientName}`,
    source: "invoice.payment",
    sourceId: payment.id,
    lines: [
      { code: CODES.paymentsInTransit, debitCents: payment.amountCents, creditCents: 0 },
      { code: CODES.receivables, debitCents: 0, creditCents: payment.amountCents },
    ],
  };
}
```

`onVoided` reverses the journal entry of the issue with `ledger.reverse` and
calls `releaseBilled` of `@elements/work-tasks`, so the time the invoice
billed is unbilled again. `onLineRemoved` releases the time of one line of a
draft the same way.

`sendInvoice` is given the data of the invoice's email and returns `true`
when it sent the email. The data has the invoice's `token` and no link: the
hook builds the link, as the call under "Setup" does, and passes it to the
template as `url`. The app sends its own `@email` template through
`@elements/email`: the package's `<InvoiceBody>` inside the layout of
`@elements/email`.

```ehtml app/emails/invoice/index.ehtml
import "./style.css";
import type { InvoiceEmailData } from "@elements/accounting-invoices/models";
import { InvoiceBody } from "@elements/accounting-invoices/emails/invoice/template";
import type { LayoutData } from "@elements/email/models";
import { Layout } from "@elements/email/emails/layout/template";

/**
 * The email that sends a client an invoice: the invoices package's body
 * inside the email package's layout. setup/packages.ts sends it from the
 * sendInvoice hook.
 *
 * @email
 */
<html lang="en" (
  layout: LayoutData,
  data: InvoiceEmailData,
  url: string,
)>
  <head>
    <title>{data.subject}</title>
  </head>
  <body class="email invoice">
    <Layout data={layout}>
      <InvoiceBody {data} {url} />
    </Layout>
  </body>
</html>
```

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

## Constraints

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

## Configuration

Call `configure` in the app's `setup/packages.ts`.

```ts
configure(opts?: AccountingInvoicesOptions, hooks?: AccountingInvoicesHooks): void
```

| Option | Type | Default | What it sets |
|---|---|---|---|
| `currency` | `string` | `"USD"` | The currency of a new invoice that names none. |
| `numberPrefix` | `string` | `"INV-"` | Written before the number, which is padded to four digits: `INV-0042`. |
| `termsDays` | `number` | `30` | The days from the issue day to the due day of an invoice that names no due day. |
| `tokenSecret` | `string` | `""` | Signs the token of the public link. `invoiceToken`, `invoiceEmailData`, `findInvoiceByToken` and `sendInvoice` throw while it is empty. |
| `business` | `Business` | `{ name: "", lines: [] }` | The sender printed at the top of every invoice: `{ name: string; lines: string[]; email?: string; phone?: string }`. |

| Hook | Type | When the package calls it |
|---|---|---|
| `authorize` | `(action: AccountingInvoicesAction) => boolean \| Promise<boolean>` | First in every `load` except the public page's, and first in every `@rpc` function. It must return `true` to allow the action. The package waits for a promise it returns and throws a `ForbiddenError` for any other answer: `false`, nothing, or no hook. The hook may also throw to refuse, such as an `AuthError` that sends a signed-out person to sign in, and the package throws that error on unchanged. |
| `billTo` | `(clientId: string) => BillTo \| null \| Promise<BillTo \| null>` | In `issueInvoice`. The answer is copied onto the invoice, so a draft made last week is sent with today's address. Null keeps what the draft has. |
| `onIssued` | `(invoice: InvoiceWithLines) => unknown` | A draft was issued. The app debits accounts receivable and credits revenue. |
| `onPaid` | `(payment: Payment, invoice: InvoiceWithLines) => unknown` | A payment was recorded, in part or in full. `invoice` already counts it. The app debits the bank and credits accounts receivable. |
| `onVoided` | `(invoice: InvoiceWithLines) => unknown` | A sent invoice was made void. The app reverses the entry of the issue and releases the billed time. |
| `onLineRemoved` | `(line: Line, invoice: Invoice) => unknown` | A line was removed from a draft, or is a line of a draft that was deleted. The app releases the time the line billed. |
| `sendInvoice` | `(data: InvoiceEmailData) => boolean \| Promise<boolean>` | After the issue has committed, with the data of the invoice's email, so the app sends its own `@email` template. The data has the invoice's `token`, and the app builds the link from `getAppUrl()`, its own route and the token. The package waits for a promise the hook returns. The hook returns `true` when it sent the email. With no hook, or after any other answer, the invoice page shows the link with a Copy link button. |

A hook may return a promise, as a function that reads the app's database
does. The package waits for every hook. Each `on` hook is called inside the
package's `db.tx()`, so the hook's writes commit with the package's write,
and a throw or a rejected promise rolls back both.

## Permissions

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

## API

Every function is exported from `@elements/accounting-invoices`. The types
and the pure functions are also exported from
`@elements/accounting-invoices/models`, which browser code can import.

The functions under "Writes" and "Reads" do not call `authorize`, so the
app's hooks, its seed and its own pages can call them. The functions under
"RPC" are `@rpc` functions, which the package's pages call, and each calls
`authorize` first.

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
  HMAC-SHA256 of the id with `tokenSecret`, in base64url. The app joins it
  to its own address and the route of its public page to make the link:
  `${getAppUrl()}/pay/${invoiceToken(id)}` for the route `/pay/:token`.
- `findInvoiceByToken(token: string): InvoiceWithLines | null` returns null
  for a token `invoiceToken` did not make. The signatures are compared in
  constant time.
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

### Helpers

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

### RPC

- `saveLine(invoiceId: string, line: NewLine & { id?: string }): InvoiceWithLines`
  adds a line, or with an `id` changes that line.
- `deleteLine(invoiceId: string, lineId: string): InvoiceWithLines`.
- `deleteDraft(id: string): void`.
- `saveInvoiceDetails(id: string, details: { dueOn?: string; notes?: string }): InvoiceWithLines`.
- `sendInvoice(id: string): SentInvoice` issues a draft, then calls the
  `sendInvoice` hook with the data of the invoice's email. On a sent invoice
  it only calls the hook again. `SentInvoice` is
  `{ invoice: InvoiceWithLines; token: string; emailed: boolean }`. `token`
  is the token of the invoice's public page, and `emailed` is true only
  when the hook returned `true`.
- `addPayment(input: NewPayment): InvoiceWithLines`.
- `voidSentInvoice(id: string): InvoiceWithLines`.

## Emails

The package writes what the email of an invoice says, and the app sends it.
The `sendInvoice` hook is given an `InvoiceEmailData`:

| Field | What it holds |
|---|---|
| `to` | The invoice's billing email. Null when the invoice has none. |
| `name` | The name the invoice is addressed to. |
| `subject` | Such as "Invoice INV-0042 from Harbor Ledger Studio". |
| `summary` | One sentence: the number, the business, the amount still owed and the due day. |
| `token` | The signed token of the invoice's public page. The app joins it to its own address and route to make the link. |
| `invoiceId` | The id of the invoice. |
| `idempotencyKey` | `invoice:<id>:sent:<the second it was sent>`. An app that must send a message once keys the send on it. |

`invoiceEmailData(invoice: InvoiceWithLines, sentAt?: Date): InvoiceEmailData`
returns the same data for an app that sends the email of an invoice of its
own accord.

`<InvoiceBody>` is exported from
`@elements/accounting-invoices/emails/invoice/template` and takes two
attributes: `data`, an `InvoiceEmailData`, and `url`, the link to the
invoice written in full, which the app builds. It draws a greeting with the
name, the summary and the link. It has no `<html>`. The link has the class
`accounting-invoices-email-button`, which the template's own stylesheet
styles.

The app writes the `@email` template, with its own layout around
`<InvoiceBody>`, sends it from the `sendInvoice` hook, and returns whether it
sent. "Integration" at the top of this page has both files.

## Pages

The package has no router and no `<html>` page. Each page is a folder under
`src/pages` with two files. `index.ts` exports the page's data type and a
default `load(req, res)` function, and the type of the page's `links` when
the page links somewhere. `template.ehtml` exports one template that takes
the data as its `data` attribute and the links as its `links` attribute. The
app adds a page of its own for each one, with its own `<html>`, title and
layout, and routes it at the path it chooses. The package holds no path: a
link to another page is in `links`, and a link to the same page with other
filters is a query such as `?state=open`. Every `load` returns
`title`. The template writes `title` as the page's `<h1>`, and the app writes
it in its `<title>`. An app that names a page otherwise in its menu sets
`data.title` to the menu's label before it passes `data` to the template.

Every page is built from the page templates of `@elements/ui`: `PageHeader`
for the title, `TableFrame` and `Toolbar` around the table of invoices, and
`FormSection` for the forms.

| Page folder | Template | Data type | A route an app gives it | Menu label | Icon | What `load` checks and reads |
|---|---|---|---|---|---|---|
| `invoices` | `<Invoices>` | `InvoicesData` | `/invoices` | Invoices | `file-text` | `Read`. The query narrows the list: `state` (`draft`, `open`, `overdue`, `paid`, `void`), `aging` (`current`, `days1to30`, `days31to60`, `over60`, `all`), `month` (`2026-11`), `client` (a client id). `page` picks a page of 50 invoices. |
| `invoice` | `<Invoice>` | `InvoiceData` | `/invoices/:id` | | | `Read`. Throws a not-found error when no invoice has `req.params.id`. |
| `pay` | `<Pay>` | `PayData` | `/pay/:token` | | | No `authorize`. Throws a not-found error when `req.params.token` is not a token `invoiceToken` made, and for a draft. |

The links each template takes:

| Template | Links type | Member | Where it leads |
|---|---|---|---|
| `<Invoices>` | `InvoicesLinks` | `invoice: (id: string) => string` | The page of one invoice. |
| | | `client: (id: string) => string` | The app's page of one client. |
| `<Invoice>` | `InvoiceLinks` | `invoices: string` | The invoices page. The back link leads there, and so does deleting a draft. |
| | | `client: (id: string) => string` | The app's page of one client. |
| | | `pay: (token: string) => string` | The public page of the invoice, written in full with the app's address, because the person copies it. `data.token` is the token. |
| `<Pay>` | none | | The page links nowhere. |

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
public link, which `links.pay` makes from the invoice's token, is shown with
a Copy link button on a sent or paid invoice when the app passed no
`sendInvoice` hook, and after Send on this page.

Route the `pay` page outside the app's sign-in, in the layout of the app's
public pages and not the layout of its signed-in pages. It shows the invoice, what is due and a Print button. It has no payment form.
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
