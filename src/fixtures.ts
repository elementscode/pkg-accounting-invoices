import { session } from "@elements/app";
import { configure, AccountingInvoicesHooks, AccountingInvoicesOptions } from "./configure";
import { BillTo, InvoiceWithLines, NewLine, PaymentMethod } from "./models";
import { createInvoice, issueInvoice, recordPayment } from "./services";

/** The business the tests print at the top of an invoice. */
export const BUSINESS = {
  name: "Harbor Ledger Studio",
  lines: ["18 Quay Street", "Portland, ME 04101"],
  email: "billing@harborledger.test",
  phone: "207 555 0142",
};

/** The secret the tests sign public links with. */
export const SECRET = "a-test-secret-of-some-length";

/** A client's name and address. */
export const BILL_TO: BillTo = {
  name: "Northwind Outfitters",
  email: "ap@northwind.test",
  line1: "400 Mill Road",
  line2: "Suite 12",
  city: "Burlington",
  region: "VT",
  postalCode: "05401",
  country: "United States",
};

/** Ten hours at $150.00 and one fixed fee of $250.00: a total of $1,750.00. */
export const LINES: NewLine[] = [
  { description: "Design review", quantity: 10, unitPriceCents: 15000, source: "task", sourceId: "task-1" },
  { description: "Hosting setup", quantity: 1, unitPriceCents: 25000 },
];

/** The id of the user the tests sign in as. */
export const USER = "0190b000-0000-7000-8000-000000000001";

/** Signs the test's session in, so the package asks the authorize hook. */
export function signIn(): void {
  session.login(USER);
}

/**
 * Configures the package for a test and signs the test in: every action
 * allowed, and the hooks a test passes.
 */
export function setUp(hooks: AccountingInvoicesHooks = {}, options: AccountingInvoicesOptions = {}): void {
  signIn();

  configure(
    { tokenSecret: SECRET, business: BUSINESS, ...options },
    { authorize: () => true, ...hooks },
  );
}

/** The id of a client no other test uses. */
export function newClientId(): string {
  return crypto.randomUUID();
}

/** A draft for a new client, with the two lines above unless others are given. */
export function draft(lines: NewLine[] = LINES, clientId: string = newClientId()): InvoiceWithLines {
  return createInvoice({ clientId, billTo: BILL_TO, lines });
}

/** A draft issued on a day, due 30 days later unless a due day is given. */
export function sent(issuedOn: string = "2026-11-02", dueOn?: string, clientId?: string): InvoiceWithLines {
  const made = createInvoice({ clientId: clientId ?? newClientId(), billTo: BILL_TO, lines: LINES, dueOn });

  return issueInvoice(made.id, issuedOn);
}

/** Records a bank transfer against an invoice and returns the invoice. */
export function pay(invoiceId: string, amountCents: number, paidOn: string = "2026-11-20"): InvoiceWithLines {
  return recordPayment({ invoiceId, amountCents, paidOn, method: PaymentMethod.BankTransfer });
}
