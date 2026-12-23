import { ValidationError } from "@elements/app";
import { accountingInvoicesHooks, accountingInvoicesOptions, authorize, settle } from "./configure";
import {
  AccountingInvoicesAction,
  InvoiceStatus,
  InvoiceWithLines,
  NewLine,
  NewPayment,
  SentInvoice,
  invoiceNumber,
} from "./models";
import {
  addLine,
  findInvoice,
  issueInvoice,
  recordPayment,
  removeDraft,
  removeLine,
  updateInvoiceDetails,
  updateLine,
  voidInvoice,
} from "./services";
import { invoiceUrl } from "./tokens";

/**
 * Adds a line to a draft, or with an `id` changes that line, and returns
 * the invoice.
 *
 * @rpc
 */
export function saveLine(invoiceId: string, line: NewLine & { id?: string }): InvoiceWithLines {
  authorize(AccountingInvoicesAction.Manage);

  if (line.id === undefined) {
    addLine(invoiceId, line);
  }
  else {
    updateLine(line.id, line);
  }

  return findInvoice(invoiceId);
}

/**
 * Removes a line from a draft and returns the invoice.
 *
 * @rpc
 */
export function deleteLine(invoiceId: string, lineId: string): InvoiceWithLines {
  authorize(AccountingInvoicesAction.Manage);

  removeLine(lineId);

  return findInvoice(invoiceId);
}

/**
 * Deletes a draft with its lines. The `onLineRemoved` hook is called for
 * each line.
 *
 * @rpc
 */
export function deleteDraft(id: string): void {
  authorize(AccountingInvoicesAction.Manage);

  removeDraft(id);
}

/**
 * Sets the due day and the notes of a draft and returns it. A part left out
 * keeps its value, and an empty string clears it.
 *
 * @rpc
 */
export function saveInvoiceDetails(id: string, details: { dueOn?: string; notes?: string }): InvoiceWithLines {
  authorize(AccountingInvoicesAction.Manage);

  return updateInvoiceDetails(id, details);
}

/**
 * Sends an invoice to its client. A draft is issued first. Then the app's
 * `sendInvoice` hook is called with the invoice and its public link, after
 * the issue has committed. An invoice that was already sent is only sent
 * again. `emailed` is false when the app passed no hook or its hook answered
 * false, and the page then shows the link to copy.
 *
 * @rpc
 */
export function sendInvoice(id: string): SentInvoice {
  authorize(AccountingInvoicesAction.Send);

  /* The link is made first, so an app with no tokenSecret is told before
     the invoice is issued. */
  const url = invoiceUrl(id);
  const found = findInvoice(id);

  if (found.status === InvoiceStatus.Void) {
    const number = invoiceNumber(found.number, accountingInvoicesOptions().numberPrefix);

    throw new ValidationError(`Invoice ${number} is void, so it is not sent.`);
  }

  const invoice = found.status === InvoiceStatus.Draft ? issueInvoice(id) : found;
  const send = accountingInvoicesHooks().sendInvoice;

  // The hook's answer is waited for. A hook that answers false did not
  // send, so the page shows the link to copy as it does with no hook.
  const emailed = send !== undefined && settle(send(invoice, url)) !== false;

  return { invoice, url, emailed };
}

/**
 * Records a payment received against a sent invoice and returns the invoice.
 *
 * @rpc
 */
export function addPayment(input: NewPayment): InvoiceWithLines {
  authorize(AccountingInvoicesAction.RecordPayment);

  return recordPayment(input);
}

/**
 * Makes a sent invoice void and returns it. An invoice with payments is
 * refused.
 *
 * @rpc
 */
export function voidSentInvoice(id: string): InvoiceWithLines {
  authorize(AccountingInvoicesAction.Void);

  return voidInvoice(id);
}
