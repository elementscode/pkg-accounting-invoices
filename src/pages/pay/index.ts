import { NotFoundError, Request, Response } from "@elements/app";
import { accountingInvoicesOptions } from "../../configure";
import { Business, InvoiceStatus, PrintedInvoice, invoiceNumber, printedInvoice, todayOn } from "../../models";
import { findInvoiceByToken } from "../../tokens";

/**
 * What the public page of one invoice shows. title is the page's title, for
 * the app's <title>.
 */
export interface PayData {
  title: string;
  numberPrefix: string;
  today: string;
  business: Business;

  /** The invoice as its sheet prints it. No id, client id, line source or payment note is in it. */
  invoice: PrintedInvoice;
}

/**
 * Loads the public page of the invoice whose token is `req.params.token`.
 * An app routes it at a path that ends in `:token`, outside its sign-in,
 * and links to it with `invoiceToken(id)` in that place. This is the
 * one load function that does not call the authorize hook: a client is not
 * signed in, and the signed token is the permission. It throws a
 * NotFoundError for a token `invoiceToken` did not make, and for a draft,
 * which no client has been sent. It has a route's signature, so an app's
 * route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): PayData {
  const options = accountingInvoicesOptions();
  const invoice = findInvoiceByToken(String(req.params?.token ?? ""));

  if (invoice === null || invoice.status === InvoiceStatus.Draft) {
    throw new NotFoundError("No invoice has that link.");
  }

  return {
    title: `Invoice ${invoiceNumber(invoice.number, options.numberPrefix)} from ${options.business.name}`,
    numberPrefix: options.numberPrefix,
    today: todayOn(),
    business: {
      name: options.business.name,
      lines: options.business.lines,
      email: options.business.email,
      phone: options.business.phone,
    },
    invoice: printedInvoice(invoice),
  };
}
