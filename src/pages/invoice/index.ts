import { Request, Response } from "@elements/app";
import { accountingInvoicesOptions, authorize, hasSendHook } from "../../configure";
import { AccountingInvoicesAction, Business, InvoiceWithLines, invoiceNumber, todayOn } from "../../models";
import { findInvoice } from "../../services";
import { invoiceToken } from "../../tokens";

/**
 * The addresses the page of one invoice links to. The app's page passes
 * them to `<Invoice>` as `links`, so the app's routes decide every one.
 */
export interface InvoiceLinks {
  /** The invoices page. The back link leads there, and so does deleting a draft. */
  invoices: string;

  /**
   * The app's page of one client, by the client's id. Null in an app with
   * no client page: the client's name is then drawn as text.
   */
  client: ((id: string) => string) | null;

  /**
   * The public page of the invoice, by the invoice's token. The page shows
   * it for the person to copy and give to the client, so the app writes it
   * in full, from `getAppUrl()` and the route it gave the public page. Null
   * in an app that does not route the public page: the link and its Copy
   * link button are then not drawn.
   */
  pay: ((token: string) => string) | null;
}

/**
 * What the page of one invoice shows. title is the page's title, for the
 * app's <title>.
 */
export interface InvoiceData {
  title: string;
  numberPrefix: string;
  today: string;
  business: Business;
  invoice: InvoiceWithLines;

  /** The `termsDays` option: the days a draft with no due day is given when it is sent. */
  termsDays: number;

  /**
   * The signed token of the invoice's public page, which `links.pay` turns
   * into the link. Empty when the app passed no tokenSecret.
   */
  token: string;

  /** True when the app passed a sendInvoice hook, so Send gives the token to the app to send. */
  emails: boolean;
}

/**
 * Loads the page of the invoice whose id is `req.params.id`. It throws a
 * NotFoundError when no invoice has the id. It has a route's signature, so
 * an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): InvoiceData {
  authorize(AccountingInvoicesAction.Read);

  const options = accountingInvoicesOptions();
  const invoice = findInvoice(String(req.params?.id ?? ""));

  return {
    title: `Invoice ${invoiceNumber(invoice.number, options.numberPrefix)}`,
    numberPrefix: options.numberPrefix,
    today: todayOn(),
    business: options.business,
    invoice,
    termsDays: options.termsDays,
    token: options.tokenSecret === "" ? "" : invoiceToken(invoice.id),
    emails: hasSendHook(),
  };
}
