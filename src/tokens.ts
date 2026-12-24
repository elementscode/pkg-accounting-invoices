import { createHmac, timingSafeEqual } from "#crypto";
import { tokenSecret } from "./configure";
import { InvoiceWithLines } from "./models";
import { findInvoice } from "./services";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/*
 * What a signature is for, signed with the id. A value signed with the
 * same secret for any other purpose, in this package or in the app, is
 * therefore never the token of an invoice's public page.
 */
const PURPOSE = "@elements/accounting-invoices:pay:";

/* The length of a token: an id of 36 characters, a dot, and a signature of 43. */
const TOKEN_LENGTH = 80;

/* The HMAC-SHA256 of the purpose and an invoice id with the app's secret, in base64url. */
function signature(id: string): string {
  return createHmac("sha256", tokenSecret()).update(PURPOSE + id.toLowerCase()).digest("base64url");
}

/**
 * The token in the public link of an invoice: the invoice's id, a dot, and
 * the HMAC-SHA256 of a fixed purpose and the id with the `tokenSecret`
 * option. Nobody without
 * the secret can make the token of another invoice. The app joins it to
 * the route it gave the public page, so the link is the app's to build:
 * `${getAppUrl()}/pay/${invoiceToken(id)}` for a route `/pay/:token`. It
 * throws while the app has passed no `tokenSecret`.
 *
 * @server
 */
export function invoiceToken(id: string): string {
  return `${id}.${signature(id)}`;
}

/**
 * The invoice a token names, or null when the token was not made by
 * `invoiceToken` with the app's secret, or its invoice no longer exists. The
 * signatures are compared in constant time.
 *
 * @server
 */
export function findInvoiceByToken(token: string): InvoiceWithLines | null {
  // No token is longer than TOKEN_LENGTH, so longer text is read no further.
  if (typeof token !== "string" || token.length > TOKEN_LENGTH) {
    return null;
  }

  const dot = token.indexOf(".");
  const id = token.slice(0, dot);

  if (dot === -1 || !ID.test(id)) {
    return null;
  }

  const sent = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(signature(id));

  if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
    return null;
  }

  try {
    return findInvoice(id);
  }
  catch {
    return null;
  }
}