import { accountingInvoicesOptions } from "./configure";
import { InvoiceWithLines, formatDay, formatMoney, invoiceNumber } from "./models";

/**
 * The email that tells a client an invoice is ready, as `send` of
 * @elements/email takes it. The fields are declared here because the package
 * does not import that one.
 */
export interface InvoiceEmail {
  /** The invoice's billing email. */
  to: string;

  /** One line, such as "Invoice INV-0042 from Harbor Ledger Studio". */
  subject: string;

  /** The content, with no `<html>` or `<body>`. The link is absolute, and every name is escaped. */
  html: string;

  /** The same content as plain text. */
  text: string;

  /** An invoice is sent because of work the client ordered. */
  kind: "transactional";

  /** "invoice:", the invoice's id, ":sent:" and the second it was sent, so one send is one message. */
  idempotencyKey: string;
}

/* Text as HTML shows it: a name with & or < in it is not read as markup. */
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/* "for $1,750.00 is due Dec 2, 2026", and with no due day "for $1,750.00 is ready". */
function amountAndDue(invoice: InvoiceWithLines): string {
  const amount = formatMoney(invoice.balanceCents, invoice.currency);

  if (invoice.dueOn === null) {
    return `for ${amount} is ready`;
  }

  return `for ${amount} is due ${formatDay(invoice.dueOn)}`;
}

/**
 * Writes the email that sends an invoice to its client: the client's name,
 * the invoice's number, the amount still owed, the due day and the public
 * link. An app's `sendInvoice` hook gives the result to `send` of
 * @elements/email. `sentAt` is the time of this send, and two calls in the
 * same second have the same idempotency key, so a click repeated at once
 * sends one message. Throws when the invoice has no billing email: check
 * `invoice.billToEmail` first.
 *
 * @server
 */
export function invoiceEmail(invoice: InvoiceWithLines, url: string, sentAt: Date = new Date()): InvoiceEmail {
  if (invoice.billToEmail === null) {
    throw new Error("@elements/accounting-invoices: invoiceEmail() needs an invoice with a billing email.");
  }

  const options = accountingInvoicesOptions();
  const number = invoiceNumber(invoice.number, options.numberPrefix);
  const sentence = `Invoice ${number} from ${options.business.name} ${amountAndDue(invoice)}.`;

  const html = [
    `<p>Hello ${escapeHtml(invoice.billToName)},</p>`,
    `<p>${escapeHtml(sentence)}</p>`,
    `<p><a class="button" href="${escapeHtml(url)}">View invoice</a></p>`,
  ];

  const text = [
    `Hello ${invoice.billToName},`,
    sentence,
    `View invoice: ${url}`,
  ];

  return {
    to: invoice.billToEmail,
    subject: `Invoice ${number} from ${options.business.name}`,
    html: html.join("\n"),
    text: text.join("\n\n"),
    kind: "transactional",
    idempotencyKey: `invoice:${invoice.id}:sent:${sentAt.toISOString().slice(0, 19)}`,
  };
}
