import { ValidationError, db, test, assert, equal, throws } from "@elements/app";
import { invoiceEmailData } from "./email";
import { BILL_TO, LINES, draft, newClientId, setUp } from "./fixtures";
import { InvoiceEmailData, isMailbox } from "./models";
import { sendInvoice } from "./rpc";
import { createInvoice, findInvoice, issueInvoice } from "./services";

/* Billing emails that are not one mailbox. */
const NOT_ONE = [
  "a@x.test, b@evil.test",
  "a@x.test;b@evil.test",
  "a@x.test\nBcc: b@evil.test",
  "a@x.test\r\nBcc: b@evil.test",
  "Ada <a@x.test>",
  "a@x.test b@evil.test",
  "a@x.test\u0000",
  "a@@x.test",
  "a@",
  "@x.test",
  "no-at-sign",
  `${"a".repeat(250)}@x.test`,
  `a@${".".repeat(200000)}@`,
];

function invoiceCount(clientId: string): number {
  return db.query<{ n: number }>`
    select count(*)::int as n
    from accountingInvoices.invoices
    where clientId = ${clientId}
  `.firstOrThrow().n;
}

test("billing email", () => {
  test("isMailbox is true for one address of at most 254 characters and for nothing else", () => {
    equal(isMailbox("ap@northwind.test"), true);
    equal(isMailbox(`${"a".repeat(245)}@x.test`), true, "254 characters");
    equal(isMailbox(null), false);
    equal(isMailbox(42), false);

    for (const email of NOT_ONE) {
      equal(isMailbox(email), false, JSON.stringify(email.slice(0, 40)));
    }
  });

  test("createInvoice refuses a billing email that is not one mailbox, and stores no invoice", () => {
    setUp();

    for (const email of NOT_ONE) {
      const clientId = newClientId();
      const err = throws(() => createInvoice({ clientId, billTo: { ...BILL_TO, email }, lines: LINES }));

      assert(err instanceof ValidationError, `${JSON.stringify(email.slice(0, 40))} threw ${err}`);
      equal(invoiceCount(clientId), 0);
    }

    equal(createInvoice({ clientId: newClientId(), billTo: { ...BILL_TO, email: " ap@northwind.test " }, lines: LINES }).billToEmail, "ap@northwind.test");
    equal(createInvoice({ clientId: newClientId(), billTo: { ...BILL_TO, email: "" }, lines: LINES }).billToEmail, null);
  });

  test("an invoice is not issued or sent with a billTo hook's email of two addresses", () => {
    const sentTo: InvoiceEmailData[] = [];

    setUp({
      billTo: () => {
        return { ...BILL_TO, email: "a@x.test, b@evil.test" };
      },
      sendInvoice: (data) => {
        sentTo.push(data);

        return true;
      },
    });

    const made = draft(LINES);

    assert(throws(() => issueInvoice(made.id)) instanceof ValidationError, "issueInvoice");
    assert(throws(() => sendInvoice(made.id)) instanceof ValidationError, "sendInvoice");

    const now = findInvoice(made.id);

    equal([now.status, now.billToEmail], ["draft", BILL_TO.email]);
    equal(sentTo.length, 0);
  });

  test("the email data of a stored invoice whose billing email is two addresses has no recipient", () => {
    setUp();

    const made = draft(LINES);

    // A row written before the check, or by SQL of the app's own.
    db.query`
      update accountingInvoices.invoices
      set billToEmail = 'a@x.test, b@evil.test'
      where id = ${made.id}
    `;

    equal(invoiceEmailData(findInvoice(made.id)).to, null);
  });
});
