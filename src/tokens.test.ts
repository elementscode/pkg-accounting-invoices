import { test, assert, equal, throws } from "@elements/app";
import { configure } from "./configure";
import { SECRET, draft, sent, setUp } from "./fixtures";
import { findInvoiceByToken, invoiceToken, invoiceUrl } from "./tokens";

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

  test("the public link is the app's address, the pay path and the token", () => {
    setUp({}, { appUrl: "https://books.example.test/", payPath: "/i" });

    const made = sent();

    equal(invoiceUrl(made.id), `https://books.example.test/i/${invoiceToken(made.id)}`);

    setUp();

    equal(invoiceUrl(made.id), `http://localhost:4000/pay/${invoiceToken(made.id)}`);
  });

  test("with no tokenSecret, a token is refused with a message that names the option", () => {
    configure({}, { authorize: () => true });

    const id = "00000000-0000-4000-8000-000000000000";

    assert(throws(() => invoiceToken(id)).message.includes("tokenSecret"), "invoiceToken");
    assert(throws(() => invoiceUrl(id)).message.includes("tokenSecret"), "invoiceUrl");
    assert(throws(() => findInvoiceByToken(`${id}.abc`)).message.includes("tokenSecret"), "findInvoiceByToken");
    equal(SECRET.length > 0, true);
  });
});
