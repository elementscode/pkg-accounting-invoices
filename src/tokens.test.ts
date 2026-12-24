import { NotFoundError, Request, Response, ValidationError, test, assert, equal, throws } from "@elements/app";
import { createHmac } from "#crypto";
import { configure } from "./configure";
import { SECRET, draft, sent, setUp } from "./fixtures";
import { InvoiceStatus, PaymentMethod } from "./models";
import payLoad from "./pages/pay";
import { Pay } from "./pages/pay/template";
import { addPayment, voidSentInvoice } from "./rpc";
import { findInvoice } from "./services";
import { findInvoiceByToken, invoiceToken } from "./tokens";

const RESPONSE = {} as unknown as Response;

/* A request for the public page of the invoice a token names. */
function request(token: string): Request {
  return { params: { token }, query: {}, headers: {} } as unknown as Request;
}

/* The same token with one character of its signature changed. */
function tampered(token: string): string {
  const last = token.slice(-1) === "A" ? "B" : "A";

  return token.slice(0, -1) + last;
}

test("public link", () => {
  test("a token is the invoice id and a signature, and it finds its invoice", () => {
    setUp();

    const made = sent();
    const token = invoiceToken(made.id);

    assert(token.startsWith(`${made.id}.`), "the token starts with the id");
    equal(token.length, made.id.length + 1 + 43, "an HMAC-SHA256 in base64url is 43 characters");
    equal(findInvoiceByToken(token)?.id, made.id);
    equal(findInvoiceByToken(token)?.lines.length, 2);
    equal(invoiceToken(made.id), token, "the same id and secret make the same token");
  });

  test("a tampered token finds nothing", () => {
    setUp();

    const made = sent();
    const other = sent();
    const token = invoiceToken(made.id);
    const signature = token.slice(token.indexOf(".") + 1);

    equal(findInvoiceByToken(tampered(token)), null);
    equal(findInvoiceByToken(`${other.id}.${signature}`), null, "a signature does not open another invoice");
    equal(findInvoiceByToken(made.id), null);
    equal(findInvoiceByToken(`${made.id}.`), null);
    equal(findInvoiceByToken(`${made.id}.${signature}x`), null);
    equal(findInvoiceByToken(`.${signature}`), null);
    equal(findInvoiceByToken("not-a-token"), null);
    equal(findInvoiceByToken(""), null);
    equal(findInvoiceByToken(`${token}${"A".repeat(200000)}`), null, "a token of 200,000 characters more");
    equal(findInvoiceByToken(`${"a".repeat(200000)}.${signature}`), null);
  });

  test("the signature is over a fixed purpose and the id, so a signature of the id alone opens nothing", () => {
    setUp();

    const made = sent();
    const ofIdAlone = createHmac("sha256", SECRET).update(made.id).digest("base64url");
    const ofPurpose = createHmac("sha256", SECRET).update(`@elements/accounting-invoices:pay:${made.id}`).digest("base64url");
    const ofOtherPurpose = createHmac("sha256", SECRET).update(`@elements/email:unsubscribe:${made.id}`).digest("base64url");

    equal(findInvoiceByToken(`${made.id}.${ofIdAlone}`), null, "the id signed for no purpose");
    equal(findInvoiceByToken(`${made.id}.${ofOtherPurpose}`), null, "the id signed for another purpose");
    equal(invoiceToken(made.id), `${made.id}.${ofPurpose}`);
    equal(findInvoiceByToken(`${made.id}.${ofPurpose}`)?.id, made.id);
    assert(throws(() => payLoad(request(`${made.id}.${ofIdAlone}`), RESPONSE)) instanceof NotFoundError, "the pay page");
  });

  test("the link of a void invoice shows it as void with nothing due, and the invoice takes no payment", () => {
    setUp();

    const made = sent();
    const token = invoiceToken(made.id);

    voidSentInvoice(made.id);

    const data = payLoad(request(token), RESPONSE);
    const page = new Pay({ data }).toHtml();

    equal(data.invoice.status, InvoiceStatus.Void);
    equal(data.invoice.balanceCents, 0);
    assert(page.includes("This invoice was voided. Nothing is due."), "the page says it was voided");
    assert(/accounting-invoices-document-mark[^>]*>\s*Void\s*</.test(page), "the sheet is stamped Void");
    assert(!page.includes("<form") && !page.includes("<input"), "the page has no form");

    const refused = throws(() => addPayment({ invoiceId: made.id, amountCents: 100, method: PaymentMethod.Card }));

    assert(refused instanceof ValidationError, `addPayment threw ${refused}`);
    equal(findInvoice(made.id).payments.length, 0);
  });

  test("a token signed with another secret finds nothing", () => {
    setUp();

    const made = sent();
    const token = invoiceToken(made.id);

    setUp({}, { tokenSecret: "another-secret" });

    equal(findInvoiceByToken(token), null);
    equal(findInvoiceByToken(invoiceToken(made.id))?.id, made.id);
  });

  test("a good token for an invoice that was deleted finds nothing", () => {
    setUp();

    equal(findInvoiceByToken(invoiceToken("00000000-0000-4000-8000-000000000000")), null);
  });

  test("a token finds a draft too, and the page that shows it decides what to do", () => {
    setUp();

    const made = draft();

    equal(findInvoiceByToken(invoiceToken(made.id))?.id, made.id);
  });

  test("a token is one path segment with no address in it, for the app to join to its route", () => {
    setUp();

    const token = invoiceToken(sent().id);

    equal(encodeURIComponent(token), token);
    assert(!token.includes("/"), "no slash");
  });

  test("with no tokenSecret, a token is refused with a message that names the option", () => {
    configure({}, { authorize: () => true });

    const id = "00000000-0000-4000-8000-000000000000";

    assert(throws(() => invoiceToken(id)).message.includes("tokenSecret"), "invoiceToken");
    assert(throws(() => findInvoiceByToken(`${id}.abc`)).message.includes("tokenSecret"), "findInvoiceByToken");
    equal(SECRET.length > 0, true);
  });

  test("with no tokenSecret, or one of only spaces, a token signed with that key opens no invoice", () => {
    setUp();

    const made = sent();

    for (const tokenSecret of ["", "   ", undefined]) {
      const signed = `@elements/accounting-invoices:pay:${made.id}`;
      const forged = `${made.id}.${createHmac("sha256", tokenSecret ?? "").update(signed).digest("base64url")}`;
      const name = `tokenSecret ${JSON.stringify(tokenSecret)}`;

      configure({ tokenSecret }, { authorize: () => true });

      assert(throws(() => invoiceToken(made.id)).message.includes("tokenSecret"), `invoiceToken with ${name}`);
      assert(throws(() => findInvoiceByToken(forged)).message.includes("tokenSecret"), `findInvoiceByToken with ${name}`);
      assert(throws(() => payLoad(request(forged), RESPONSE)).message.includes("tokenSecret"), `the pay page with ${name}`);
      assert(throws(() => findInvoiceByToken(`${made.id}.`)).message.includes("tokenSecret"), "an empty signature");
      equal(findInvoiceByToken(""), null);

      // The same token opens nothing once the app has a secret, and the
      // invoice's own token still opens it.
      setUp();

      equal(findInvoiceByToken(forged), null);
      assert(throws(() => payLoad(request(forged), RESPONSE)) instanceof NotFoundError, "the pay page is not found");
      equal(payLoad(request(invoiceToken(made.id)), RESPONSE).invoice.number, made.number);
    }
  });
});
