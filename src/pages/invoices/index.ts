import { Request, Response } from "@elements/app";
import { accountingInvoicesOptions, authorize } from "../../configure";
import {
  AGING_BUCKETS,
  AccountingInvoicesAction,
  Aging,
  AgingFilter,
  Invoice,
  InvoiceTab,
  todayOn,
} from "../../models";
import { INVOICES_PAGE, aging, latestBillToName, listInvoicesPage } from "../../services";

/** What the list is narrowed to. An empty string is a filter that is not set. */
export interface InvoicesFilter {
  state: InvoiceTab;
  aging: AgingFilter;

  /** An issue month such as "2026-11". */
  month: string;

  /** The id of a client. */
  client: string;
}

/**
 * The addresses the invoices page links to. The app's page passes them to
 * `<Invoices>` as `links`, so the app's routes decide every one.
 */
export interface InvoicesLinks {
  /** The page of one invoice, by its id. */
  invoice: (id: string) => string;

  /**
   * The app's page of one client, by the client's id. Null in an app with
   * no client page: the client's name is then drawn as text.
   */
  client: ((id: string) => string) | null;
}

/**
 * What the invoices page shows: one page of the invoices the filter
 * matches. aging counts every invoice, whatever the filter.
 */
export interface InvoicesData {
  /**
   * The page's title, which the template writes as its h1 and the app
   * writes in its <title>. An app that names the page otherwise in its menu
   * sets it on the data it passes to the template.
   */
  title: string;
  numberPrefix: string;
  currency: string;
  today: string;
  aging: Aging;
  filter: InvoicesFilter;

  /** The name the client filter is shown with: the bill-to name of the client's newest invoice. */
  clientName: string;

  /** One page of the invoices the filter matches, the newest number first. */
  invoices: Invoice[];

  /** How many invoices the filter matches, over every page. */
  total: number;

  /** The sums of the totals and of the balances of every invoice the filter matches. */
  totalCents: number;
  balanceCents: number;

  /** The page the invoices are from, counted from 1. */
  page: number;

  /** The most invoices one page holds. */
  pageSize: number;
}

const STATES: InvoiceTab[] = ["draft", "open", "overdue", "paid", "void"];

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* One value of the query. A filter the page does not know is not set. */
function chosen<T extends string>(value: unknown, known: readonly T[]): T | "" {
  return known.find((each) => each === value) ?? "";
}

/**
 * Loads one page of the invoices page. The query narrows the list: `state`
 * is draft, open, overdue, paid or void, `aging` is an aging bucket or all,
 * `month` is an issue month such as 2026-11, and `client` is a client's id.
 * `page` counts from 1. A value the page does not know is ignored. It has a
 * route's signature, so an app's route passes its own req and res.
 *
 * @server
 */
export default function load(req: Request, res: Response): InvoicesData {
  authorize(AccountingInvoicesAction.Read);

  const options = accountingInvoicesOptions();
  const today = todayOn();
  const query = req.query ?? {};

  const filter: InvoicesFilter = {
    state: chosen(query.state, STATES),
    aging: chosen(query.aging, ["all", ...AGING_BUCKETS] as const),
    month: typeof query.month === "string" && MONTH.test(query.month) ? query.month : "",
    client: typeof query.client === "string" && ID.test(query.client) ? query.client : "",
  };

  const list = listInvoicesPage(
    { tab: filter.state, aging: filter.aging, month: filter.month, clientId: filter.client, today },
    Number(query.page ?? 1),
  );

  return {
    title: "Invoices",
    numberPrefix: options.numberPrefix,
    currency: options.currency,
    today,
    aging: aging(today),
    filter,
    clientName: filter.client === "" ? "" : latestBillToName(filter.client) ?? "",
    invoices: list.invoices,
    total: list.total,
    totalCents: list.totalCents,
    balanceCents: list.balanceCents,
    page: list.page,
    pageSize: INVOICES_PAGE,
  };
}
