import { createHmac, timingSafeEqual } from "#crypto";
import { accountingInvoicesOptions, tokenSecret } from "./configure";
import { InvoiceWithLines } from "./models";
import { findInvoice } from "./services";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* The HMAC-SHA256 of an invoice id with the app's secret, in base64url. */
function signature(id: string): string {
  return createHmac("sha256", tokenSecret()).update(id.toLowerCase()).digest("base64url");
}

/**
 * The token in the public link of an invoice: the invoice's id, a dot, and
 * the HMAC-SHA256 of the id with the `tokenSecret` option. Nobody without
 * the secret can make the token of another invoice. It throws while the app
 * has passed no `tokenSecret`.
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

/**
 * The absolute public link of an invoice, which a client opens without
 * signing in: the `appUrl` option, the `payPath` option and the token.
 *
 * @server
 */
export function invoiceUrl(id: string): string {
  const options = accountingInvoicesOptions();

  return `${options.appUrl.replace(/\/+$/, "")}${options.payPath}/${invoiceToken(id)}`;
}
