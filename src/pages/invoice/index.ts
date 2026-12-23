import { Request, Response } from "@elements/app";
import { accountingInvoicesHooks, accountingInvoicesOptions, authorize } from "../../configure";
import { AccountingInvoicesAction, Business, InvoiceWithLines, invoiceNumber, todayOn } from "../../models";
import { findInvoice } from "../../services";
import { invoiceUrl } from "../../tokens";

/**
 * What the page of one invoice shows. title is the page's title, for the
 * app's <title>. path and clientPath are from the app's config, and the
 * links in the page start with them.
 */
export interface InvoiceData {
  title: string;
  path: string;
  clientPath: string;
  numberPrefix: string;
  today: string;
  business: Business;
  invoice: InvoiceWithLines;

  /** The public link of the invoice. Empty when the app passed no tokenSecret. */
  url: string;

  /** True when the app passed a sendInvoice hook, so Send gives the link to the app to send. */
  emails: boolean;
}

/**
 * Loads the page of the invoice whose id is `req.params.id`. An app routes
 * it at `<path>/:id`. It throws a NotFoundError when no invoice has the id.
 * It has a route's signature, so an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): InvoiceData {
  authorize(AccountingInvoicesAction.Read);

  const options = accountingInvoicesOptions();
  const invoice = findInvoice(String(req.params?.id ?? ""));

  return {
    title: `Invoice ${invoiceNumber(invoice.number, options.numberPrefix)}`,
    path: options.path,
    clientPath: options.clientPath,
    numberPrefix: options.numberPrefix,
    today: todayOn(),
    business: options.business,
    invoice,
    url: options.tokenSecret === "" ? "" : invoiceUrl(invoice.id),
    emails: accountingInvoicesHooks().sendInvoice !== undefined,
  };
}
