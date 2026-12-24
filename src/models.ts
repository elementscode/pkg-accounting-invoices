import { isEmailAddress } from "@elements/app";

/**
 * What the database stores about an invoice that its payments cannot tell.
 * Paid is not here: an invoice is paid when its payments add up to its
 * total, which `invoiceState` works out. The values are the ones the check
 * constraint invoicesStatusCheck allows in accountingInvoices.invoices.status,
 * and a test compares the two lists.
 */
export enum InvoiceStatus {
  Draft = "draft",
  Sent = "sent",
  Void = "void",
}

/** What a person is told about an invoice on a given day. `invoiceState` derives it. */
export enum InvoiceState {
  /** Not issued yet. Its lines can change. */
  Draft = "draft",

  /** Sent, nothing paid, and not past its due day. */
  Open = "open",

  /** Sent, part of it paid, and not past its due day. */
  PartlyPaid = "partlyPaid",

  /** Sent, and its payments add up to its total. */
  Paid = "paid",

  /** Sent, with a balance, and its due day is before today. */
  Overdue = "overdue",

  /** Issued and then cancelled. */
  Void = "void",
}

/**
 * How a payment arrived. The values are the ones the check constraint
 * paymentsMethodCheck allows in accountingInvoices.payments.method, and a
 * test compares the two lists.
 */
export enum PaymentMethod {
  BankTransfer = "bankTransfer",
  Check = "check",
  Card = "card",
  Cash = "cash",
  Other = "other",
}

/** Every payment method, in the order a form lists them. */
export const PAYMENT_METHODS: PaymentMethod[] = [
  PaymentMethod.BankTransfer,
  PaymentMethod.Check,
  PaymentMethod.Card,
  PaymentMethod.Cash,
  PaymentMethod.Other,
];

/** What a person can do with invoices. The app's authorize hook is given one. */
export enum AccountingInvoicesAction {
  /** See the invoices, their lines and their payments. */
  Read,

  /** Change a draft: its lines, its due day and its notes, and delete it. */
  Manage,

  /** Issue a draft and send an invoice to its client. */
  Send,

  /** Record a payment received against a sent invoice. */
  RecordPayment,

  /** Make a sent invoice void. */
  Void,
}

/** How long past its due day an unpaid invoice is. */
export enum AgingBucket {
  /** Due today or later. */
  Current = "current",
  Days1to30 = "days1to30",
  Days31to60 = "days31to60",
  Over60 = "over60",
}

/** Every aging bucket, the least late first. */
export const AGING_BUCKETS: AgingBucket[] = [
  AgingBucket.Current,
  AgingBucket.Days1to30,
  AgingBucket.Days31to60,
  AgingBucket.Over60,
];

/** The name and address an invoice is addressed to. A part the client does not have is null. */
export interface BillTo {
  name: string;
  email: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string | null;
}

/** The sender printed at the top of every invoice. `lines` are the lines of its address. */
export interface Business {
  name: string;
  lines: string[];
  email?: string;
  phone?: string;
}

/**
 * One invoice with its totals. The totals are worked out when the row is
 * read and are stored nowhere.
 */
export interface Invoice {
  id: string;
  createdAt: Date;
  updatedAt: Date;

  /** Shown with the app's prefix by `invoiceNumber`. */
  number: number;

  /** The app's row for the client. */
  clientId: string;
  billToName: string;
  billToEmail: string | null;
  billToLine1: string | null;
  billToLine2: string | null;
  billToCity: string | null;
  billToRegion: string | null;
  billToPostalCode: string | null;
  billToCountry: string | null;

  /** The day it was issued, as "2026-11-30". Null while a draft. */
  issuedOn: string | null;

  /** The day payment is due. Null on a draft that names none. */
  dueOn: string | null;
  status: InvoiceStatus;
  sentAt: Date | null;
  voidedAt: Date | null;
  currency: string;
  notes: string | null;

  /** The sum of the amounts of its lines. */
  totalCents: number;

  /** The sum of its payments. */
  paidCents: number;

  /** What is still owed: the total less the payments on a sent invoice, and 0 on a draft and on a void invoice. */
  balanceCents: number;

  /** The day of the payment that brought the balance to zero. Null until then. */
  paidOn: string | null;
}

/** One line of an invoice: a description, a quantity and the price of one. */
export interface Line {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  invoiceId: string;

  /** The place of the line on the invoice, from 1. */
  position: number;
  description: string;

  /** Hours or units, to two decimals. */
  quantity: number;
  unitPriceCents: number;

  /** The quantity times the unit price, rounded to a whole cent by the database. */
  amountCents: number;

  /** What the line bills, in the app's words, such as "task" and a task's id. */
  source: string | null;
  sourceId: string | null;
}

/** A line to add. A source and a sourceId are given together or not at all. */
export interface NewLine {
  description: string;
  quantity: number;
  unitPriceCents: number;
  source?: string;
  sourceId?: string;
}

/** One payment received against an invoice. */
export interface Payment {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  invoiceId: string;

  /** The day the money arrived, as "2026-11-30". */
  paidOn: string;
  amountCents: number;
  method: PaymentMethod;
  note: string | null;
}

/** A payment to record. With no paidOn the payment is dated today. */
export interface NewPayment {
  invoiceId: string;
  amountCents: number;
  method: PaymentMethod;
  paidOn?: string;
  note?: string;
}

/** An invoice with its lines in order and its payments, the oldest first. */
export interface InvoiceWithLines extends Invoice {
  lines: Line[];
  payments: Payment[];
}

/** The parts of an invoice its state is worked out from. An Invoice is one. */
export type InvoiceAmounts = Pick<Invoice, "status" | "balanceCents" | "paidCents" | "dueOn">;

/** The parts of a line that an invoice's sheet prints. */
export type PrintedLine = Pick<Line, "position" | "description" | "quantity" | "unitPriceCents" | "amountCents">;

/** The parts of a payment that an invoice's sheet prints. */
export type PrintedPayment = Pick<Payment, "paidOn" | "amountCents" | "method">;

/**
 * An invoice as its sheet prints it, and nothing else of the row: its
 * number, who it bills, its days, its state, its amounts and its notes,
 * with the printed parts of its lines and payments. The public page of an
 * invoice is given this. An InvoiceWithLines is one too.
 */
export interface PrintedInvoice extends Pick<
  Invoice,
  | "number"
  | "billToName"
  | "billToEmail"
  | "billToLine1"
  | "billToLine2"
  | "billToCity"
  | "billToRegion"
  | "billToPostalCode"
  | "billToCountry"
  | "issuedOn"
  | "dueOn"
  | "status"
  | "currency"
  | "notes"
  | "totalCents"
  | "paidCents"
  | "balanceCents"
  | "paidOn"
> {
  lines: PrintedLine[];
  payments: PrintedPayment[];
}

/** The most characters an email address holds. */
export const EMAIL_MAX = 254;

/** The most characters the name an invoice is addressed to holds. The invoice's email greets that name. */
export const NAME_MAX = 200;

/**
 * True for text that is one email address: at most EMAIL_MAX characters,
 * one "@" with text on both sides, and no comma, semicolon, angle bracket,
 * space or control character. It returns false for any other value, so
 * "a@x.test, b@y.test" is not sent as one invoice to two addresses. The
 * length is checked first, and the text is then read once.
 *
 * `isEmailAddress` of `@elements/app` decides that the text is one mailbox.
 * It allows a name with the address, as in "Ada <a@x.test>", and a billing
 * email is the address alone, so the characters are checked here as well.
 */
export function isMailbox(value: unknown): value is string {
  if (typeof value !== "string" || value.length > EMAIL_MAX || !isEmailAddress(value)) {
    return false;
  }

  let at = -1;

  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    const code = value.charCodeAt(index);

    // Control characters, the space, DEL, and the spaces above ASCII.
    if (code <= 32 || code === 127 || char.trim() === "") {
      return false;
    }

    if (char === "," || char === ";" || char === "<" || char === ">") {
      return false;
    }

    if (char === "@") {
      if (at !== -1) {
        return false;
      }

      at = index;
    }
  }

  return at > 0 && at < value.length - 1;
}

/**
 * The printed parts of an invoice, each field copied by name. A payment's
 * note, the client's id, a line's source and every row id stay behind.
 */
export function printedInvoice(invoice: InvoiceWithLines): PrintedInvoice {
  return {
    number: invoice.number,
    billToName: invoice.billToName,
    billToEmail: invoice.billToEmail,
    billToLine1: invoice.billToLine1,
    billToLine2: invoice.billToLine2,
    billToCity: invoice.billToCity,
    billToRegion: invoice.billToRegion,
    billToPostalCode: invoice.billToPostalCode,
    billToCountry: invoice.billToCountry,
    issuedOn: invoice.issuedOn,
    dueOn: invoice.dueOn,
    status: invoice.status,
    currency: invoice.currency,
    notes: invoice.notes,
    totalCents: invoice.totalCents,
    paidCents: invoice.paidCents,
    balanceCents: invoice.balanceCents,
    paidOn: invoice.paidOn,
    lines: invoice.lines.map((line) => {
      return {
        position: line.position,
        description: line.description,
        quantity: line.quantity,
        unitPriceCents: line.unitPriceCents,
        amountCents: line.amountCents,
      };
    }),
    payments: invoice.payments.map((payment) => {
      return { paidOn: payment.paidOn, amountCents: payment.amountCents, method: payment.method };
    }),
  };
}

/** What a new invoice is made from. With no currency it takes the `currency` option. */
export interface NewInvoice {
  clientId: string;
  billTo: BillTo;
  lines: NewLine[];
  dueOn?: string;
  notes?: string;
  currency?: string;
}

/** Which invoices `listInvoices` returns. Every part is optional. */
export interface InvoiceFilter {
  clientId?: string;

  /** The state on the day `today`, or on the current day with none. */
  state?: InvoiceState;

  /** The first and last issue day, each included. */
  issuedFrom?: string;
  issuedTo?: string;
  today?: string;
}

/** A tab of the invoices page. "open" holds every sent invoice with a balance that is not late. "" is every invoice. */
export type InvoiceTab = "" | "draft" | "open" | "overdue" | "paid" | "void";

/** An aging figure a list is narrowed to. "all" is every invoice that is still owed. "" is no such filter. */
export type AgingFilter = "" | "all" | AgingBucket;

/** Which invoices `listInvoicesPage` returns. A part left out, or "", is a filter that is not set. */
export interface InvoiceListFilter {
  tab?: InvoiceTab;
  aging?: AgingFilter;

  /** An issue month such as "2026-11". */
  month?: string;
  clientId?: string;

  /** The day the states are worked out for. The current day with none. */
  today?: string;
}

/** One page of the invoices a filter matches, and what every matching invoice adds up to. */
export interface InvoiceListPage {
  /** The invoices of this page, the newest number first. */
  invoices: Invoice[];

  /** How many invoices match, over every page. */
  total: number;

  /** The sum of the totals of every matching invoice that is not void. */
  totalCents: number;

  /** What the matching invoices still owe: the sum of the balances of the sent ones. */
  balanceCents: number;

  /** The page the invoices are from, counted from 1. A page past the last is the last. */
  page: number;
}

/** What clients owe, by how late it is. */
export interface Aging {
  currentCents: number;
  days1to30Cents: number;
  days31to60Cents: number;
  over60Cents: number;
  totalCents: number;
}

/** What clients owe in all, and how much of it is past its due day. */
export interface Receivables {
  outstandingCents: number;
  overdueCents: number;
  invoices: number;
  overdueInvoices: number;
}

/** What one client owes. */
export interface ClientOwed {
  clientId: string;
  owedCents: number;
  overdueCents: number;
}

/** What was invoiced in one month, such as "2026-11". */
export interface MonthInvoiced {
  month: string;
  totalCents: number;
  invoices: number;
}

/**
 * What the email of one invoice says. The `sendInvoice` hook is given it,
 * the app passes it to its own `@email` template, and `<InvoiceBody>` draws
 * it beside the link the app builds from `token`.
 */
export interface InvoiceEmailData {
  /** The invoice's billing email, which the email is sent to. Null when the invoice has none. */
  to: string | null;

  /** The name the invoice is addressed to. */
  name: string;

  /** The subject of the email, such as "Invoice INV-0042 from Harbor Ledger Studio". */
  subject: string;

  /** One sentence: the invoice's number, the business, the amount still owed and the due day. */
  summary: string;

  /**
   * The signed token of the invoice's public page. The app joins it to its
   * own address and route to make the link in the email.
   */
  token: string;

  /** The id of the invoice in `accountingInvoices.invoices`. */
  invoiceId: string;

  /**
   * "invoice:", the invoice's id, ":sent:" and the second it was sent. Two
   * sends in the same second have the same key, so an app that must send a
   * message once keys the send on it.
   */
  idempotencyKey: string;
}

/** What `sendInvoice` did: the invoice, the token of its public page, and whether the app's hook sent its email. */
export interface SentInvoice {
  invoice: InvoiceWithLines;
  token: string;
  emailed: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** True for a calendar day written as "2026-11-30". */
export function isDay(value: unknown): value is string {
  return typeof value === "string" && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

/** The calendar day of a moment on this machine's clock, as "2026-11-30". */
export function dayOf(moment: Date): string {
  const month = String(moment.getMonth() + 1).padStart(2, "0");
  const day = String(moment.getDate()).padStart(2, "0");

  return `${moment.getFullYear()}-${month}-${day}`;
}

/** The current calendar day, as "2026-11-30". */
export function todayOn(): string {
  return dayOf(new Date());
}

/** The day a number of days after a day. A negative number goes back. */
export function addDays(day: string, days: number): string {
  const moved = new Date(Date.parse(`${day}T00:00:00Z`) + days * MS_PER_DAY);

  return moved.toISOString().slice(0, 10);
}

/** The whole days from one day to a later one. Negative when `to` is the earlier day. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY);
}

/** An invoice's number as a person reads it: the prefix and the number padded to four digits, "INV-0042". */
export function invoiceNumber(number: number, prefix: string): string {
  return `${prefix}${String(number).padStart(4, "0")}`;
}

/**
 * The state of an invoice on the day `today`. This one function decides it
 * for every page and every number in the package.
 */
export function invoiceState(invoice: InvoiceAmounts, today: string): InvoiceState {
  if (invoice.status === InvoiceStatus.Draft) {
    return InvoiceState.Draft;
  }

  if (invoice.status === InvoiceStatus.Void) {
    return InvoiceState.Void;
  }

  if (invoice.balanceCents <= 0) {
    return InvoiceState.Paid;
  }

  if (invoice.dueOn !== null && invoice.dueOn < today) {
    return InvoiceState.Overdue;
  }

  if (invoice.paidCents > 0) {
    return InvoiceState.PartlyPaid;
  }

  return InvoiceState.Open;
}

/** True for a sent invoice that still has a balance. */
export function isOwed(invoice: Invoice): boolean {
  return invoice.status === InvoiceStatus.Sent && invoice.balanceCents > 0;
}

/** The days an invoice is past its due day on the day `today`. 0 when it is not late. */
export function daysOverdue(dueOn: string, today: string): number {
  return Math.max(0, daysBetween(dueOn, today));
}

/** The aging bucket of an amount due on `dueOn`, on the day `today`. */
export function agingBucket(dueOn: string, today: string): AgingBucket {
  const late = daysOverdue(dueOn, today);

  if (late === 0) {
    return AgingBucket.Current;
  }

  if (late <= 30) {
    return AgingBucket.Days1to30;
  }

  if (late <= 60) {
    return AgingBucket.Days31to60;
  }

  return AgingBucket.Over60;
}

/** The balances of the invoices that are still owed, by aging bucket. */
export function agingOf(invoices: Invoice[], today: string): Aging {
  const aging: Aging = {
    currentCents: 0,
    days1to30Cents: 0,
    days31to60Cents: 0,
    over60Cents: 0,
    totalCents: 0,
  };

  for (const invoice of invoices) {
    if (!isOwed(invoice) || invoice.dueOn === null) {
      continue;
    }

    aging[`${agingBucket(invoice.dueOn, today)}Cents`] += invoice.balanceCents;
    aging.totalCents += invoice.balanceCents;
  }

  return aging;
}

/** What the invoices still owe in all, and how much of it is past its due day. */
export function receivablesOf(invoices: Invoice[], today: string): Receivables {
  const receivables: Receivables = {
    outstandingCents: 0,
    overdueCents: 0,
    invoices: 0,
    overdueInvoices: 0,
  };

  for (const invoice of invoices) {
    if (!isOwed(invoice)) {
      continue;
    }

    receivables.outstandingCents += invoice.balanceCents;
    receivables.invoices++;

    if (invoiceState(invoice, today) === InvoiceState.Overdue) {
      receivables.overdueCents += invoice.balanceCents;
      receivables.overdueInvoices++;
    }
  }

  return receivables;
}

/** The bill-to columns of an invoice as one object. */
export function billToOf(invoice: Pick<PrintedInvoice, `billTo${string}` & keyof PrintedInvoice>): BillTo {
  return {
    name: invoice.billToName,
    email: invoice.billToEmail,
    line1: invoice.billToLine1,
    line2: invoice.billToLine2,
    city: invoice.billToCity,
    region: invoice.billToRegion,
    postalCode: invoice.billToPostalCode,
    country: invoice.billToCountry,
  };
}

/** The lines of an address as they are printed: the street lines, then the city, region and postal code, then the country. */
export function addressLines(billTo: BillTo): string[] {
  const region = present([billTo.region, billTo.postalCode]).join(" ");
  const city = present([billTo.city, region]).join(", ");

  return present([billTo.line1, billTo.line2, city, billTo.country]);
}

/* The parts that are given: not null and not empty. */
function present(parts: (string | null)[]): string[] {
  const kept: string[] = [];

  for (const part of parts) {
    if (part !== null && part !== "") {
      kept.push(part);
    }
  }

  return kept;
}

/** An amount of whole cents as money, such as "$1,250.00". */
export function formatMoney(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

/** A quantity of hours or units with two decimals, such as "7.50". */
export function formatQuantity(quantity: number): string {
  return new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(quantity);
}

/** A calendar day as a person reads it, such as "Nov 30, 2026". */
export function formatDay(day: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));
}

/** A month such as "2026-11" as a person reads it, "November 2026". */
export function formatMonth(month: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}-01T00:00:00Z`));
}

/** The name of a payment method as a person reads it. */
export function paymentMethodName(method: PaymentMethod): string {
  switch (method) {
    case PaymentMethod.BankTransfer:
      return "Bank transfer";

    case PaymentMethod.Check:
      return "Check";

    case PaymentMethod.Card:
      return "Card";

    case PaymentMethod.Cash:
      return "Cash";

    default:
      return "Other";
  }
}

/** The name of an aging bucket as a person reads it. */
export function agingBucketName(bucket: AgingBucket): string {
  switch (bucket) {
    case AgingBucket.Current:
      return "Current";

    case AgingBucket.Days1to30:
      return "1 to 30 days";

    case AgingBucket.Days31to60:
      return "31 to 60 days";

    default:
      return "Over 60 days";
  }
}

/**
 * The words for an invoice's state on the day `today`. An overdue invoice
 * says how late it is: "12 days overdue".
 */
export function invoiceStateName(invoice: InvoiceAmounts, today: string): string {
  switch (invoiceState(invoice, today)) {
    case InvoiceState.Draft:
      return "Draft";

    case InvoiceState.Open:
      return "Open";

    case InvoiceState.PartlyPaid:
      return "Partly paid";

    case InvoiceState.Paid:
      return "Paid";

    case InvoiceState.Void:
      return "Void";

    default:
      return overdueWords(invoice, today);
  }
}

function overdueWords(invoice: InvoiceAmounts, today: string): string {
  const late = invoice.dueOn === null ? 0 : daysOverdue(invoice.dueOn, today);

  if (late === 1) {
    return "1 day overdue";
  }

  return `${late} days overdue`;
}

/**
 * Reads an amount a person typed, such as "1,250.50", as whole cents. Null
 * when the text is not an amount.
 */
export function parseCents(text: string): number | null {
  const cleaned = text.replace(/[$,\s]/g, "");

  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }

  return Math.round(Number(cleaned) * 100);
}
