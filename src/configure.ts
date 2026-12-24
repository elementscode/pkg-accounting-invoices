import { AuthError, ForbiddenError, session } from "@elements/app";
import {
  AccountingInvoicesAction,
  BillTo,
  Business,
  Invoice,
  InvoiceEmailData,
  InvoiceWithLines,
  Line,
  Payment,
} from "./models";

/**
 * Plain values from the app's config.jsoc, passed as
 * `config.accountingInvoices`. None is a path or an address: the app's
 * index.ts routes the pages, and each page's template takes its links.
 */
export interface AccountingInvoicesOptions {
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
   * `authorize` passed. It may also throw to refuse, and that error is
   * thrown on unchanged. Every page's `load` and every `@rpc` function asks
   * it first with the action the function performs, and waits for a promise
   * it returns. It is asked only about a signed-in user: with nobody signed
   * in, the package refuses and does not call it. The public invoice page
   * is the one exception: the signed token in its path is the permission.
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
   * Sends the client the email of an invoice. It is given what the email
   * says and the invoice's `token`. The app builds the link to its public
   * invoice page from `getAppUrl()`, its own route and the token, and
   * sends its own `@email` template, which gives `<InvoiceBody>` the data
   * and the link. It is called after the issue has committed, and a
   * promise it returns is waited for. It returns true when it sent the
   * email. Any other answer means it did not, such as false for an invoice
   * with no billing email (`data.to` is null). With no hook, or after any
   * answer but true, the invoice page shows the link with a Copy link
   * button.
   */
  sendInvoice?: (data: InvoiceEmailData) => boolean | Promise<boolean>;
}

const DEFAULTS: Required<AccountingInvoicesOptions> = {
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

/* What a function says when it is called and not the async one its
   `@redirect` build tag names. The build sends every call to the async one. */
function redirected(name: string): Error {
  return new Error(`@elements/accounting-invoices: ${name}() is called through ${name}Async().`);
}

/*
 * The actions the hook is asked about when nobody is signed in. There is
 * none: every action reads or changes the business's invoices, so each
 * needs a user. The one page a person opens without signing in is the
 * public page of an invoice (pages/pay). It takes no action and calls no
 * authorize: the token in its address, signed with the tokenSecret option,
 * is the permission, and it shows that one invoice and writes nothing.
 */
const PUBLIC_ACTIONS: readonly AccountingInvoicesAction[] = [];

/**
 * Throws unless the app's `authorize` hook returns true for the action.
 * The package decides: no hook, false, nothing or any other answer is a
 * ForbiddenError. With nobody signed in it is an AuthError before the hook
 * is called, the error that sends a person to sign in. An error the hook
 * throws is thrown on unchanged. A call
 * of `authorize(action)` runs authorizeAsync, which the build awaits, so a
 * hook that reads the user's roles from the database refuses before
 * anything is loaded or written.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: AccountingInvoicesAction): void {
  throw redirected("authorize");
}

/**
 * Waits for the app's `authorize` hook and throws unless it returned true.
 *
 * @server
 */
export async function authorizeAsync(action: AccountingInvoicesAction): Promise<void> {
  // The hook never decides for nobody: a hook that allows everything, or
  // one that compares two ids that are both null, still opens nothing.
  // Nobody is AuthError, which an app turns into its sign-in page.
  // ForbiddenError is for a signed-in user who may not.
  if (!session.isLoggedIn() && !PUBLIC_ACTIONS.includes(action)) {
    throw new AuthError();
  }

  // The one message kept says what an app with no hook has to do.
  if (!hooks.authorize) {
    throw new ForbiddenError(
      "@elements/accounting-invoices: pass an authorize function to accountingInvoices.configure() to allow access.",
    );
  }

  if ((await hooks.authorize(action)) !== true) {
    throw new ForbiddenError();
  }
}

/**
 * The client's current name and address from the app's `billTo` hook, or
 * null when the app passed none or the hook answers null.
 *
 * @server
 * @redirect to=currentBillToAsync
 */
export function currentBillTo(clientId: string): BillTo | null {
  throw redirected("currentBillTo");
}

/** @server */
export async function currentBillToAsync(clientId: string): Promise<BillTo | null> {
  return hooks.billTo ? await hooks.billTo(clientId) : null;
}

/**
 * Calls the app's `onIssued` hook, when one was passed. issueInvoice calls
 * it inside its transaction, so a throw from the hook leaves the draft a
 * draft.
 *
 * @server
 * @redirect to=reportIssuedAsync
 */
export function reportIssued(invoice: InvoiceWithLines): void {
  throw redirected("reportIssued");
}

/** @server */
export async function reportIssuedAsync(invoice: InvoiceWithLines): Promise<void> {
  if (hooks.onIssued) {
    await hooks.onIssued(invoice);
  }
}

/**
 * Calls the app's `onPaid` hook, when one was passed, inside the
 * transaction that records the payment.
 *
 * @server
 * @redirect to=reportPaidAsync
 */
export function reportPaid(payment: Payment, invoice: InvoiceWithLines): void {
  throw redirected("reportPaid");
}

/** @server */
export async function reportPaidAsync(payment: Payment, invoice: InvoiceWithLines): Promise<void> {
  if (hooks.onPaid) {
    await hooks.onPaid(payment, invoice);
  }
}

/**
 * Calls the app's `onVoided` hook, when one was passed, inside the
 * transaction that makes the invoice void.
 *
 * @server
 * @redirect to=reportVoidedAsync
 */
export function reportVoided(invoice: InvoiceWithLines): void {
  throw redirected("reportVoided");
}

/** @server */
export async function reportVoidedAsync(invoice: InvoiceWithLines): Promise<void> {
  if (hooks.onVoided) {
    await hooks.onVoided(invoice);
  }
}

/**
 * Calls the app's `onLineRemoved` hook, when one was passed, inside the
 * transaction that removes the line.
 *
 * @server
 * @redirect to=reportLineRemovedAsync
 */
export function reportLineRemoved(line: Line, invoice: Invoice): void {
  throw redirected("reportLineRemoved");
}

/** @server */
export async function reportLineRemovedAsync(line: Line, invoice: Invoice): Promise<void> {
  if (hooks.onLineRemoved) {
    await hooks.onLineRemoved(line, invoice);
  }
}

/**
 * True when the app passed a `sendInvoice` hook.
 *
 * @server
 */
export function hasSendHook(): boolean {
  return hooks.sendInvoice !== undefined;
}

/**
 * Gives the data of an invoice's email to the app's `sendInvoice` hook and
 * returns whether the hook sent it: true only when the hook returned true.
 * With no hook nothing is sent.
 *
 * @server
 * @redirect to=askToSendAsync
 */
export function askToSend(data: InvoiceEmailData): boolean {
  throw redirected("askToSend");
}

/** @server */
export async function askToSendAsync(data: InvoiceEmailData): Promise<boolean> {
  if (!hooks.sendInvoice) {
    return false;
  }

  return (await hooks.sendInvoice(data)) === true;
}

/**
 * The secret that signs public links. It throws while the app has passed
 * none, so a link is never signed with an empty secret.
 *
 * @server
 */
export function tokenSecret(): string {
  if (typeof options.tokenSecret !== "string" || options.tokenSecret.trim() === "") {
    throw new Error(
      "@elements/accounting-invoices: pass tokenSecret to accountingInvoices.configure() to make the public link of an invoice.",
    );
  }

  return options.tokenSecret;
}
