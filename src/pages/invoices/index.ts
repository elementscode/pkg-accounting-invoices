import { Request, Response } from "@elements/app";
import { accountingInvoicesOptions, authorize } from "../../configure";
import {
  AGING_BUCKETS,
  AccountingInvoicesAction,
  Aging,
  AgingBucket,
  Invoice,
  InvoiceState,
  addDays,
  agingBucket,
  agingOf,
  invoiceState,
  isOwed,
  todayOn,
} from "../../models";
import { listInvoices } from "../../services";

/** The tabs of the invoices page. "" is every invoice. */
export type StateFilter = "" | "draft" | "open" | "overdue" | "paid" | "void";

/** An aging figure the list is narrowed to. "all" is every invoice that is still owed. */
export type AgingFilter = "" | "all" | AgingBucket;

/** What the list is narrowed to. An empty string is a filter that is not set. */
export interface InvoicesFilter {
  state: StateFilter;
  aging: AgingFilter;

  /** An issue month such as "2026-11". */
  month: string;

  /** The id of a client. */
  client: string;
}

/**
 * What the invoices page shows. title is the page's title, for the app's
 * <title>. path and clientPath are from the app's config, and the links in
 * the page start with them. aging counts every invoice, whatever the filter.
 */
export interface InvoicesData {
  title: string;
  path: string;
  clientPath: string;
  numberPrefix: string;
  currency: string;
  today: string;
  aging: Aging;
  filter: InvoicesFilter;

  /** The name the client filter is shown with: the bill-to name of the client's newest invoice. */
  clientName: string;
  invoices: Invoice[];
}

const STATES: StateFilter[] = ["draft", "open", "overdue", "paid", "void"];

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* One value of the query. A filter the page does not know is not set. */
function chosen<T extends string>(value: unknown, known: readonly T[]): T | "" {
  return known.find((each) => each === value) ?? "";
}

/* The last day of a month such as "2026-11". */
function lastDay(month: string): string {
  const year = Number(month.slice(0, 4));
  const next = Number(month.slice(5, 7)) + 1;
  const firstOfNext = next === 13 ? `${year + 1}-01-01` : `${year}-${String(next).padStart(2, "0")}-01`;

  return addDays(firstOfNext, -1);
}

/* True when the invoice is under the tab. The Open tab holds every sent
   invoice with a balance that is not late, paid in part or not at all. */
function underTab(invoice: Invoice, state: StateFilter, today: string): boolean {
  const actual = invoiceState(invoice, today);

  if (state === "") {
    return true;
  }

  if (state === "open") {
    return actual === InvoiceState.Open || actual === InvoiceState.PartlyPaid;
  }

  return actual === state;
}

function inAging(invoice: Invoice, aging: AgingFilter, today: string): boolean {
  if (aging === "") {
    return true;
  }

  if (!isOwed(invoice) || invoice.dueOn === null) {
    return false;
  }

  return aging === "all" || agingBucket(invoice.dueOn, today) === aging;
}

/**
 * Loads the invoices page. The query narrows the list: `state` is draft,
 * open, overdue, paid or void, `aging` is an aging bucket or all, `month`
 * is an issue month such as 2026-11, and `client` is a client's id. A value
 * the page does not know is ignored. It has a route's signature, so an
 * app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): InvoicesData {
  authorize(AccountingInvoicesAction.Read);

  const options = accountingInvoicesOptions();
  const today = todayOn();
  const query = req.query ?? {};
  const month = typeof query.month === "string" && MONTH.test(query.month) ? query.month : "";
  const client = typeof query.client === "string" && ID.test(query.client) ? query.client : "";

  const filter: InvoicesFilter = {
    state: chosen(query.state, STATES),
    aging: chosen(query.aging, ["all", ...AGING_BUCKETS] as const),
    month,
    client,
  };

  const every = listInvoices();
  const ofClient = every.filter((invoice) => invoice.clientId === client);

  const invoices = every.filter((invoice) => {
    return (client === "" || invoice.clientId === client)
      && (month === "" || (invoice.issuedOn !== null && invoice.issuedOn >= `${month}-01` && invoice.issuedOn <= lastDay(month)))
      && underTab(invoice, filter.state, today)
      && inAging(invoice, filter.aging, today);
  });

  return {
    title: "Invoices",
    path: options.path,
    clientPath: options.clientPath,
    numberPrefix: options.numberPrefix,
    currency: options.currency,
    today,
    aging: agingOf(every, today),
    filter,
    clientName: ofClient[0]?.billToName ?? "",
    invoices,
  };
}
