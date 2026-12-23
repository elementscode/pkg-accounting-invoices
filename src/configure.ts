import { ForbiddenError } from "@elements/app";
import { AccountingInvoicesAction, BillTo, Business, Invoice, InvoiceWithLines, Line, Payment } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.accountingInvoices`.
 */
export interface AccountingInvoicesOptions {
  /** The path the app routes the invoices pages under. Links in the pages start with it. */
  path?: string;

  /** The path the app routes the public invoice page under. The page of one invoice is `${payPath}/${token}`. */
  payPath?: string;

  /** The path of the app's client pages. A client's name links to `${clientPath}/${clientId}`. */
  clientPath?: string;

  /** The app's own address, with no path. The link sent to a client starts with it. */
  appUrl?: string;

  /** The ISO 4217 code of the currency a new invoice bills in, such as "USD". */
  currency?: string;

  /** Written before an invoice's number: "INV-" and the number 42 show as INV-0042. */
  numberPrefix?: string;

  /** The days from the issue day to the due day of an invoice that names no due day. */
  termsDays?: number;

  /**
   * Signs the public link of an invoice. Keep it out of the browser and out
   * of the repository. A function that needs a link throws while it is empty.
   */
  tokenSecret?: string;

  /** The sender printed at the top of every invoice. */
  business?: Business;
}

/**
 * Functions the app passes to the package. A name starting with `on` is an
 * event the package reports, called inside the package's own `db.tx()`, so
 * the hook's writes commit with the package's write and a throw rolls back
 * both. A plain verb is a function the app supplies. Any hook may return a
 * promise, as a function that reads the app's database does.
 */
export interface AccountingInvoicesHooks {
  /**
   * Decides whether the current session may take the action. It returns
   * true to allow it. Any other answer refuses: false, nothing, or no
   * `authorize` passed. It may also throw to refuse, such as an AuthError
   * that sends a signed-out person to sign in, and that error is thrown on
   * unchanged. Every page's `load` and every `@rpc` function calls it first
   * with the action the function performs, and waits for a promise it
   * returns. The public invoice page is the one exception: the signed token
   * in its path is the permission.
   */
  authorize?: (action: AccountingInvoicesAction) => boolean | Promise<boolean>;

  /**
   * The client's current name and address. With it, `issueInvoice` copies
   * the answer onto the invoice when it is issued, so a draft made last
   * week goes out with today's address. Null keeps what the draft has.
   */
  billTo?: (clientId: string) => BillTo | null | Promise<BillTo | null>;

  /** A draft was issued. The app debits accounts receivable and credits revenue. */
  onIssued?: (invoice: InvoiceWithLines) => unknown;

  /**
   * A payment was recorded, in part or in full. `invoice` already counts
   * it. The app debits the bank and credits accounts receivable.
   */
  onPaid?: (payment: Payment, invoice: InvoiceWithLines) => unknown;

  /** A sent invoice was made void. The app reverses the entry of the issue and releases the billed time. */
  onVoided?: (invoice: InvoiceWithLines) => unknown;

  /**
   * A line was removed from a draft, or is a line of a draft that was
   * deleted. The app releases the time the line billed.
   */
  onLineRemoved?: (line: Line, invoice: Invoice) => unknown;

  /**
   * Sends the client the link to the invoice, by email or any other way.
   * It is called after the issue has committed, and a promise it returns is
   * waited for. `invoiceEmail(invoice, url)` writes the message for an app
   * that sends through @elements/email. A hook that did not send, such as
   * for an invoice with no billing email, answers false. With no hook, or
   * after false, the invoice page shows the link with a Copy link button.
   */
  sendInvoice?: (invoice: InvoiceWithLines, url: string) => unknown;
}

const DEFAULTS: Required<AccountingInvoicesOptions> = {
  path: "/invoices",
  payPath: "/pay",
  clientPath: "/clients",
  appUrl: "http://localhost:4000",
  currency: "USD",
  numberPrefix: "INV-",
  termsDays: 30,
  tokenSecret: "",
  business: { name: "", lines: [] },
};

let options: Required<AccountingInvoicesOptions> = DEFAULTS;

let hooks: AccountingInvoicesHooks = {};

/**
 * Sets the options and hooks. Call it in the app's setup/packages.ts, which
 * the web server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: AccountingInvoicesOptions, fns?: AccountingInvoicesHooks): void {
  options = { ...DEFAULTS, ...opts };
  hooks = { ...fns };
}

/** @server */
export function accountingInvoicesOptions(): Required<AccountingInvoicesOptions> {
  return options;
}

/** @server */
export function accountingInvoicesHooks(): AccountingInvoicesHooks {
  return hooks;
}

/**
 * Throws unless the app's `authorize` hook returns true for the action.
 * The package decides: no hook, false, nothing or any other answer is a
 * ForbiddenError. The hook's promise is waited for, and an error the hook
 * throws is thrown on unchanged.
 *
 * @server
 */
export function authorize(action: AccountingInvoicesAction): void {
  if (settle(hooks.authorize?.(action)) !== true) {
    throw new ForbiddenError(
      "@elements/accounting-invoices: pass an authorize function that returns true to accountingInvoices.configure() to allow access.",
    );
  }
}

/**
 * The secret that signs public links. It throws while the app has passed
 * none, so a link is never signed with an empty secret.
 *
 * @server
 */
export function tokenSecret(): string {
  if (options.tokenSecret === "") {
    throw new Error(
      "@elements/accounting-invoices: pass tokenSecret to accountingInvoices.configure() to make the public link of an invoice.",
    );
  }

  return options.tokenSecret;
}

/**
 * Returns the value of a hook that may be async. The build awaits this
 * call, so the functions that call hooks are written like the rest of the
 * package, without `await`.
 *
 * @redirect to=settleAsync
 */
export function settle<T>(value: T | Promise<T>): T {
  return value as T;
}

export async function settleAsync<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}
