import { accountingInvoicesOptions } from "./configure";
import { InvoiceEmailData, InvoiceWithLines, formatDay, formatMoney, invoiceNumber, isMailbox } from "./models";
import { invoiceToken } from "./tokens";

/* "for $1,750.00 is due Dec 2, 2026", and with no due day "for $1,750.00 is ready". */
function amountAndDue(invoice: InvoiceWithLines): string {
  const amount = formatMoney(invoice.balanceCents, invoice.currency);

  if (invoice.dueOn === null) {
    return `for ${amount} is ready`;
  }

  return `for ${amount} is due ${formatDay(invoice.dueOn)}`;
}

/**
 * What the email that sends an invoice to its client says: who it goes to,
 * the client's name, the subject, one sentence with the invoice's number,
 * the amount still owed and the due day, and the token of the invoice's
 * public page, which the app turns into the link. `<InvoiceBody>` draws
 * it, and the `sendInvoice` hook is given it. An app calls this to send
 * the email of an invoice of its own accord. It throws while the app has
 * passed no `tokenSecret`. `sentAt` is
 * the time of this send, and two calls in the same second have the same
 * `idempotencyKey`, so a click repeated at once sends one message. `to` is
 * null for an invoice with no billing email.
 *
 * @server
 */
export function invoiceEmailData(invoice: InvoiceWithLines, sentAt: Date = new Date()): InvoiceEmailData {
  const options = accountingInvoicesOptions();
  const number = invoiceNumber(invoice.number, options.numberPrefix);

  return {
    // One mailbox or nobody: a stored value that is not one address is not sent to.
    to: isMailbox(invoice.billToEmail) ? invoice.billToEmail : null,
    name: invoice.billToName,
    subject: `Invoice ${number} from ${options.business.name}`,
    summary: `Invoice ${number} from ${options.business.name} ${amountAndDue(invoice)}.`,
    token: invoiceToken(invoice.id),
    invoiceId: invoice.id,
    idempotencyKey: `invoice:${invoice.id}:sent:${sentAt.toISOString().slice(0, 19)}`,
  };
}
