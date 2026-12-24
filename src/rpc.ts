import { NotFoundError, ValidationError, db } from "@elements/app";
import { accountingInvoicesOptions, askToSend, authorize } from "./configure";
import { invoiceEmailData } from "./email";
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
import { invoiceToken } from "./tokens";

/* Throws a NotFoundError unless the stored invoice has a line with the id. */
function lineOfInvoice(invoiceId: string, lineId: string): void {
  if (!findInvoice(invoiceId).lines.some((line) => line.id === lineId)) {
    throw new NotFoundError("No line has that id.");
  }
}

/**
 * Adds a line to a draft, or with an `id` changes that line of the draft,
 * and returns the invoice. It takes the description, the quantity and the
 * unit price from `line` and nothing else: a line's `source` and `sourceId`
 * are set by the app's own code, with `addLine` or `createInvoice`. A line
 * of another invoice is not found.
 *
 * @rpc
 */
export function saveLine(invoiceId: string, line: NewLine & { id?: string }): InvoiceWithLines {
  authorize(AccountingInvoicesAction.Manage);
  authorize(AccountingInvoicesAction.Read);

  const lineId = line.id;

  const typed = {
    description: line.description,
    quantity: line.quantity,
    unitPriceCents: line.unitPriceCents,
  };

  return db.tx(() => {
    if (lineId === undefined) {
      addLine(invoiceId, typed);
    }
    else {
      lineOfInvoice(invoiceId, lineId);
      updateLine(lineId, typed);
    }

    return findInvoice(invoiceId);
  });
}

/**
 * Removes a line from a draft and returns the invoice. A line of another
 * invoice is not found.
 *
 * @rpc
 */
export function deleteLine(invoiceId: string, lineId: string): InvoiceWithLines {
  authorize(AccountingInvoicesAction.Manage);
  authorize(AccountingInvoicesAction.Read);

  return db.tx(() => {
    lineOfInvoice(invoiceId, lineId);
    removeLine(lineId);

    return findInvoice(invoiceId);
  });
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
  authorize(AccountingInvoicesAction.Read);

  return updateInvoiceDetails(id, { dueOn: details.dueOn, notes: details.notes });
}

/**
 * Sends an invoice to its client. A draft is issued first. Then the app's
 * `sendInvoice` hook is given the data of the invoice's email, with the
 * token the app makes the link from, after the issue has committed. An invoice that was already sent is only sent again.
 * `emailed` is true only when the hook returned true. It is false when the
 * app passed no hook or its hook gave any other answer, and the page then
 * shows the link to copy.
 *
 * @rpc
 */
export function sendInvoice(id: string): SentInvoice {
  authorize(AccountingInvoicesAction.Send);
  authorize(AccountingInvoicesAction.Read);

  /* The token is made first, so an app with no tokenSecret is told before
     the invoice is issued. */
  const token = invoiceToken(id);
  const found = findInvoice(id);

  if (found.status === InvoiceStatus.Void) {
    const number = invoiceNumber(found.number, accountingInvoicesOptions().numberPrefix);

    throw new ValidationError(`Invoice ${number} is void, so it is not sent.`);
  }

  const invoice = found.status === InvoiceStatus.Draft ? issueInvoice(id) : found;

  // Only a hook that answers true sent the email. After any other answer
  // the page shows the link to copy, as it does with no hook.
  const emailed = askToSend(invoiceEmailData(invoice));

  return { invoice, token, emailed };
}

/**
 * Records a payment received against a sent invoice and returns the invoice.
 *
 * @rpc
 */
export function addPayment(input: NewPayment): InvoiceWithLines {
  authorize(AccountingInvoicesAction.RecordPayment);
  authorize(AccountingInvoicesAction.Read);

  return recordPayment({
    invoiceId: input.invoiceId,
    amountCents: input.amountCents,
    method: input.method,
    paidOn: input.paidOn,
    note: input.note,
  });
}

/**
 * Makes a sent invoice void and returns it. An invoice with payments is
 * refused.
 *
 * @rpc
 */
export function voidSentInvoice(id: string): InvoiceWithLines {
  authorize(AccountingInvoicesAction.Void);
  authorize(AccountingInvoicesAction.Read);

  return voidInvoice(id);
}
