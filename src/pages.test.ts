import { NotFoundError, Request, Response, test, assert, equal, throws } from "@elements/app";
import { AppInvoice, AppInvoices } from "./app-pages";
import { configure } from "./configure";
import { BUSINESS, LINES, SECRET, draft, newClientId, pay, sent, setUp } from "./fixtures";
import { AgingBucket, InvoiceWithLines, addDays, agingOf, todayOn } from "./models";
import invoiceLoad, { InvoiceLinks } from "./pages/invoice";
import { Invoice } from "./pages/invoice/template";
import invoicesLoad, { InvoicesLinks } from "./pages/invoices";
import { Invoices } from "./pages/invoices/template";
import payLoad from "./pages/pay";
import { Pay } from "./pages/pay/template";
import { updateInvoiceDetails, voidInvoice } from "./services";
import { InvoiceDocument } from "./templates/invoice-document";
import { invoiceToken } from "./tokens";

const RESPONSE = {} as unknown as Response;

/* The links an app's page would pass, with addresses the package could not
   have made up, so a test sees that every link of a page comes from them. */
const LIST_LINKS: InvoicesLinks = {
  invoice: (id) => `/t-app/one/${id}`,
  client: (id) => `/t-app/who/${id}`,
};

const INVOICE_LINKS: InvoiceLinks = {
  invoices: "/t-app/all",
  client: (id) => `/t-app/who/${id}`,
  pay: (token) => `https://t-app.example.test/open/${token}`,
};

/* True for an address that stays on the page the browser is on: a query,
   with or without a place in the page. */
function samePage(link: string): boolean {
  return link.startsWith("?") || link.startsWith("#");
}

function request(params: Record<string, string>, query: Record<string, string> = {}): Request {
  return { params, query } as unknown as Request;
}

/* Every address a page links to, in the order of the page. */
function hrefs(page: string): string[] {
  return [...page.matchAll(/href='([^']*)'/g)].map((match) => match[1].replace(/&amp;/g, "&"));
}

/* The page without the comments the renderer leaves between pieces of text. */
function plain(page: string): string {
  return page.replace(/<!--.*?-->/g, "");
}

function has(page: string, text: string): void {
  assert(plain(page).includes(text), `the page has "${text}"`);
}

function hasNot(page: string, text: string): void {
  assert(!plain(page).includes(text), `the page does not have "${text}"`);
}

function number(invoice: InvoiceWithLines, prefix: string = "INV-"): string {
  return `${prefix}${String(invoice.number).padStart(4, "0")}`;
}

/* The page of one invoice as an app's page draws it, with the test's links. */
function shown(id: string): string {
  return new Invoice({ data: invoiceLoad(request({ id }), RESPONSE), links: INVOICE_LINKS }).toHtml();
}

/* The invoices of one client on the list page, with a query. */
function listed(clientId: string, query: Record<string, string> = {}): number[] {
  return invoicesLoad(request({}, { client: clientId, ...query }), RESPONSE).invoices.map((each) => each.number);
}

test("pages", () => {
  test("the invoices load function returns the options, the aging and every invoice", () => {
    setUp({}, { numberPrefix: "HL-", currency: "USD" });

    const made = sent(todayOn());
    const data = invoicesLoad(request({}), RESPONSE);

    equal(data.title, "Invoices");
    equal(data.numberPrefix, "HL-");
    equal(data.currency, "USD");
    equal(data.today, todayOn());
    equal(data.filter, { state: "", aging: "", month: "", client: "" });
    assert(data.invoices.some((each) => each.id === made.id), "the invoice is listed");
    assert(data.aging.currentCents >= 175000, "its balance is in the current bucket");
  });

  test("the invoices load function narrows the list by the state in the query", () => {
    setUp();

    const clientId = newClientId();
    const today = todayOn();
    const made = draft(LINES, clientId);
    const open = sent(today, addDays(today, 30), clientId);
    const partly = sent(today, addDays(today, 30), clientId);
    const overdue = sent(addDays(today, -40), addDays(today, -12), clientId);
    const paid = sent(today, addDays(today, 30), clientId);
    const voided = voidInvoice(sent(today, addDays(today, 30), clientId).id);

    pay(partly.id, 5000, today);
    pay(paid.id, 175000, today);

    equal(listed(clientId).length, 6);
    equal(listed(clientId, { state: "draft" }), [made.number]);
    equal(listed(clientId, { state: "open" }), [partly.number, open.number]);
    equal(listed(clientId, { state: "overdue" }), [overdue.number]);
    equal(listed(clientId, { state: "paid" }), [paid.number]);
    equal(listed(clientId, { state: "void" }), [voided.number]);
    equal(listed(clientId, { state: "everything" }).length, 6, "a state the page does not know is ignored");
  });

  test("the invoices load function narrows the list by aging bucket, month and client", () => {
    setUp();

    const clientId = newClientId();
    const today = todayOn();
    const current = sent(addDays(today, -5), addDays(today, 10), clientId);
    const late = sent(addDays(today, -40), addDays(today, -12), clientId);
    const older = sent(addDays(today, -80), addDays(today, -45), clientId);
    const oldest = sent(addDays(today, -200), addDays(today, -170), clientId);

    draft(LINES, clientId);
    pay(sent(addDays(today, -40), addDays(today, -12), clientId).id, 175000, today);

    equal(listed(clientId, { aging: AgingBucket.Current }), [current.number]);
    equal(listed(clientId, { aging: AgingBucket.Days1to30 }), [late.number]);
    equal(listed(clientId, { aging: AgingBucket.Days31to60 }), [older.number]);
    equal(listed(clientId, { aging: AgingBucket.Over60 }), [oldest.number]);
    equal(listed(clientId, { aging: "all" }), [oldest.number, older.number, late.number, current.number]);
    equal(listed(clientId, { aging: "ancient" }).length, 6, "an aging value the page does not know is ignored");

    const other = newClientId();
    const march = sent("2001-03-31", undefined, other);

    sent("2001-04-01", undefined, other);
    sent("2001-02-28", undefined, other);

    equal(listed(other, { month: "2001-03" }), [march.number]);
    equal(listed(other, { month: "March" }).length, 3, "a month the page cannot read is ignored");

    const data = invoicesLoad(request({}, { client: other, month: "2001-03" }), RESPONSE);

    equal(data.filter, { state: "", aging: "", month: "2001-03", client: other });
    equal(data.clientName, "Northwind Outfitters");
    equal(invoicesLoad(request({}, { client: "northwind" }), RESPONSE).filter.client, "");
  });

  test("every link of the invoices page is one of its links or a query on the same page", () => {
    setUp({}, { numberPrefix: "HL-" });

    const clientId = newClientId();
    const today = todayOn();
    const late = sent(addDays(today, -40), addDays(today, -12), clientId);
    const made = draft(LINES, clientId);
    const data = invoicesLoad(request({}, { client: clientId }), RESPONSE);
    const page = new Invoices({ data, links: LIST_LINKS }).toHtml();
    const links = hrefs(page);

    has(page, ">Invoices</h1>");
    has(page, number(late, "HL-"));
    has(page, "12 days overdue");
    has(page, "Draft");
    has(page, "Total outstanding");
    has(page, "1 to 30 days");
    has(page, "Over 60 days");
    has(page, "$1,750.00");
    has(page, "Northwind Outfitters");
    has(page, "Remove the filter Northwind Outfitters");
    assert(links.includes(`/t-app/one/${late.id}`), "the number links to the invoice");
    assert(links.includes(`/t-app/one/${made.id}`), "the draft links to the invoice");
    assert(links.includes(`/t-app/who/${clientId}`), "the client links to the client page");
    assert(links.includes(`?state=overdue&client=${clientId}#accounting-invoices-list`), "a tab keeps the client filter");
    assert(links.includes(`?aging=days1to30&client=${clientId}#accounting-invoices-list`), "an aging figure filters the list");
    assert(links.includes(`?aging=all&client=${clientId}#accounting-invoices-list`), "the total filters the list");
    assert(links.includes("?#accounting-invoices-list"), "the chip removes the client filter");

    for (const link of links) {
      assert(link.startsWith("/t-app/one/") || link.startsWith("/t-app/who/") || samePage(link), `${link} is not from links`);
    }
  });

  test("the foot of the invoices page adds no draft and no void invoice to the balance, and equals the aging of the same invoices", () => {
    setUp();

    const clientId = newClientId();
    const today = todayOn();

    draft([{ description: "Design review", quantity: 1, unitPriceCents: 11100 }], clientId);
    voidInvoice(sent(today, addDays(today, 30), clientId).id);
    pay(sent(today, addDays(today, 30), clientId).id, 75000, today);

    const data = invoicesLoad(request({}, { client: clientId }), RESPONSE);
    const foot = plain(new Invoices({ data, links: LIST_LINKS }).toHtml()).split("<tfoot")[1];

    equal(data.balanceCents, 100000);
    equal(data.balanceCents, agingOf(data.invoices, today).totalCents);
    equal(data.totalCents, 175000 + 11100);
    has(foot, "3 invoices");
    has(foot, "$1,861.00");
    has(foot, "$1,000.00");
  });

  test("the invoices page shows the filters that are set as chips that remove them", () => {
    setUp();

    const clientId = newClientId();

    sent("2001-03-31", "2001-04-30", clientId);

    const data = invoicesLoad(request({}, { client: clientId, month: "2001-03", aging: "over60" }), RESPONSE);
    const page = new Invoices({ data, links: LIST_LINKS }).toHtml();
    const links = hrefs(page);

    equal(data.invoices.length, 1);
    has(page, "Issued in March 2001");
    has(page, "Remove the filter Over 60 days");
    assert(links.includes(`?month=2001-03&client=${clientId}#accounting-invoices-list`), "the aging chip removes the aging filter");
    assert(links.includes(`?aging=over60&client=${clientId}#accounting-invoices-list`), "the month chip removes the month filter");
    assert(links.includes("?aging=over60&month=2001-03#accounting-invoices-list"), "the client chip removes the client filter");
  });

  test("the invoices page says what to do when nothing is listed", () => {
    setUp();

    const clientId = newClientId();
    const none = new Invoices({
      data: invoicesLoad(request({}, { client: clientId }), RESPONSE),
      links: LIST_LINKS,
    }).toHtml();

    has(none, "No invoices match.");
    has(none, "Show every invoice");

    const data = invoicesLoad(request({}), RESPONSE);
    const empty = new Invoices({ data: { ...data, invoices: [] }, links: LIST_LINKS }).toHtml();

    has(empty, "No invoices yet.");
  });

  test("the invoice load function returns the invoice, the business, the token and whether the app sends it", () => {
    setUp({}, { numberPrefix: "HL-" });

    const made = sent();
    const data = invoiceLoad(request({ id: made.id }), RESPONSE);

    equal(data.title, `Invoice ${number(made, "HL-")}`);
    equal(data.invoice, made);
    equal(data.business, BUSINESS);
    equal(data.token, invoiceToken(made.id));
    equal(data.emails, false);
    equal(data.today, todayOn());

    setUp({ sendInvoice: () => true });
    equal(invoiceLoad(request({ id: made.id }), RESPONSE).emails, true);

    configure({ business: BUSINESS }, { authorize: () => true });
    equal(invoiceLoad(request({ id: made.id }), RESPONSE).token, "", "with no tokenSecret there is no token");

    assert(throws(() => invoiceLoad(request({ id: "42" }), RESPONSE)) instanceof NotFoundError, "a bad id");
    assert(throws(() => invoiceLoad(request({}), RESPONSE)) instanceof NotFoundError, "no id");
  });

  test("the page of a draft has Send, Delete draft and the form for its lines", () => {
    setUp();

    const made = updateInvoiceDetails(draft().id, { notes: "Pay by bank transfer." });
    const page = shown(made.id);
    const links = hrefs(page);

    has(page, `Invoice ${number(made)}`);
    has(page, "Send");
    has(page, "Delete draft");
    has(page, "Add line");
    has(page, "Save details");
    has(page, "Design review");
    has(page, "Pay by bank transfer.");
    hasNot(page, "Record payment");
    hasNot(page, "Copy link");
    hasNot(page, ">Print<");
    equal(links.sort(), ["/t-app/all", `/t-app/who/${made.clientId}`], "the list and the client, both from links");
  });

  test("every address on the page of a sent invoice is one of its links", () => {
    setUp();

    const made = sent();
    const page = shown(made.id);
    const link = `https://t-app.example.test/open/${invoiceToken(made.id)}`;

    equal(hrefs(page).sort(), ["/t-app/all", `/t-app/who/${made.clientId}`]);
    has(page, `${made.billToName}</a>,`);
    has(page, `value='${link}'`);
    equal(plain(page).split("/open/").length, 2, "the link to copy is written once, as links.pay gave it");
    hasNot(page, "localhost");
  });

  test("with no client link the invoices page writes the client's name as text", () => {
    setUp();

    const made = sent();
    const data = invoicesLoad(request({}, { client: made.clientId }), RESPONSE);
    const page = new Invoices({ data, links: { ...LIST_LINKS, client: null } }).toHtml();

    has(page, `<span>${made.billToName}</span>`);
    assert(hrefs(page).includes(`/t-app/one/${made.id}`), "the number still links to the invoice");

    for (const link of hrefs(page)) {
      assert(link.startsWith("/t-app/one/") || samePage(link), `${link} is not the invoice or the same page`);
    }
  });

  test("with no client link the page of one invoice writes the client's name as text", () => {
    setUp();

    const made = sent();
    const data = invoiceLoad(request({ id: made.id }), RESPONSE);
    const page = new Invoice({ data, links: { ...INVOICE_LINKS, client: null } }).toHtml();

    has(page, `<span>${made.billToName}</span>,`);
    equal(hrefs(page), ["/t-app/all"], "the list is the one address");
    has(page, "Copy link");
  });

  test("with no pay link the page of a sent invoice shows no link to copy", () => {
    setUp();

    const made = sent();
    const data = invoiceLoad(request({ id: made.id }), RESPONSE);
    const page = new Invoice({ data, links: { ...INVOICE_LINKS, pay: null } }).toHtml();

    hasNot(page, "Copy link");
    hasNot(page, "name='link'");
    hasNot(page, invoiceToken(made.id));
    hasNot(page, "Send again gives the client the link");
    has(page, "Record payment");
    has(page, ">Print<");
    equal(hrefs(page).sort(), ["/t-app/all", `/t-app/who/${made.clientId}`]);
  });

  test("an app's page writes the links where it places the template", () => {
    setUp();

    const made = sent();
    const list = new AppInvoices({ data: invoicesLoad(request({}, { client: made.clientId }), RESPONSE) }).toHtml();

    const one = new AppInvoice({
      data: invoiceLoad(request({ id: made.id }), RESPONSE),
      appUrl: "https://books.example.test",
    }).toHtml();

    assert(hrefs(list).includes(`/b/invoices/${made.id}`), "the list links to the invoice");
    assert(hrefs(list).includes(`/b/clients/${made.clientId}`), "the list links to the client");
    equal(hrefs(one).sort(), ["/b/clients/" + made.clientId, "/b/invoices"]);
    has(one, `https://books.example.test/pay/${invoiceToken(made.id)}`);
  });

  test("the page of a sent invoice has Record payment, Send again, Void, Print and the link to copy", () => {
    setUp();

    const made = sent();
    const page = shown(made.id);

    has(page, "Record payment");
    has(page, "Send again");
    has(page, "Void");
    has(page, "Print");
    has(page, "Copy link");
    has(page, `https://t-app.example.test/open/${invoiceToken(made.id)}`);
    hasNot(page, "Delete draft");
    hasNot(page, "Add line");
    hasNot(page, "cannot be made void");
  });

  test("the page of a sent invoice has the link to copy when the app has a sendInvoice hook too", () => {
    setUp({ sendInvoice: () => true });

    const made = sent();
    const page = shown(made.id);

    has(page, "Send again");
    has(page, "Copy link");
    has(page, `https://t-app.example.test/open/${invoiceToken(made.id)}`);
  });

  test("a draft's sheet states the terms it is sent with, its total as the balance due, and the field says the same", () => {
    setUp({}, { termsDays: 45 });

    const page = shown(draft().id);

    has(page, "45 days after it is sent");
    has(page, "Empty is 45 days after the invoice is sent.");
    has(page, "Quantity");
    hasNot(page, "Hours or units");
    hasNot(page, "On receipt");
    hasNot(page, "$0.00");
  });

  test("the page of an invoice with a payment has Void disabled with the reason", () => {
    setUp();

    const today = todayOn();
    const made = sent(today, addDays(today, 30));

    pay(made.id, 5000, today);

    const page = shown(made.id);

    has(page, ">This invoice has a payment, so it cannot be made void.</p>");
    has(page, "Partly paid");
    has(page, "Record payment");
  });

  test("the page of a paid invoice has Print and the link, and no other action", () => {
    setUp();

    const made = sent();

    pay(made.id, 175000, "2026-11-28");

    const page = shown(made.id);

    has(page, "Print");
    has(page, "Copy link");
    has(page, "Paid on Nov 28, 2026");
    hasNot(page, "Send again");
    hasNot(page, ">Void<");
    hasNot(page, "Delete draft");
  });

  test("the page of a void invoice has Print and nothing else", () => {
    setUp();

    const made = voidInvoice(sent().id);
    const page = shown(made.id);

    has(page, "Print");
    has(page, "This invoice is void.");
    hasNot(page, "Copy link");
    hasNot(page, "Record payment");
    hasNot(page, "Send again");
    hasNot(page, "Delete draft");
  });

  test("the invoice document prints the business, the bill-to, the lines, the payments and the balance", () => {
    setUp();

    const made = sent("2026-11-02");
    const paid = pay(made.id, 75000, "2026-11-20");

    const page = new InvoiceDocument({
      invoice: paid,
      business: BUSINESS,
      numberPrefix: "HL-",
      today: "2026-11-25",
    }).toHtml();

    has(page, "Harbor Ledger Studio");
    has(page, "18 Quay Street");
    has(page, "billing@harborledger.test");
    has(page, "207 555 0142");
    has(page, number(made, "HL-"));
    has(page, "Nov 2, 2026");
    has(page, "Dec 2, 2026");
    has(page, "Bill to");
    has(page, "Northwind Outfitters");
    has(page, "400 Mill Road");
    has(page, "Burlington, VT 05401");
    has(page, "Design review");
    has(page, "10.00");
    has(page, "$150.00");
    has(page, "$1,500.00");
    has(page, "1.00");
    has(page, "$250.00");
    has(page, "Subtotal");
    has(page, "$1,750.00");
    has(page, "Payment, Nov 20, 2026, bank transfer");
    has(page, "-$750.00");
    has(page, "Balance due");
    has(page, "$1,000.00");
    hasNot(page, "accounting-invoices-document-mark");
    equal(hrefs(page), [], "the document links nowhere");
  });

  test("the invoice document is stamped Draft, Void, Paid with its day, or how late it is", () => {
    setUp();

    function stamped(invoice: InvoiceWithLines, today: string): string {
      return new InvoiceDocument({ invoice, business: BUSINESS, today }).toHtml();
    }

    const made = draft();
    const late = sent("2026-11-02");

    has(stamped(made, "2026-11-25"), "Draft");
    has(stamped(made, "2026-11-25"), "Not issued");
    has(stamped(late, "2026-12-14"), "12 days overdue");
    has(stamped(pay(sent("2026-11-02").id, 175000, "2026-11-28"), "2026-12-14"), "Paid on Nov 28, 2026");
    has(stamped(voidInvoice(sent("2026-11-02").id), "2026-12-14"), "Void");
    has(stamped(draft([]), "2026-11-25"), "This invoice has no lines yet.");
  });

  test("the invoice document writes amounts in a currency it is given", () => {
    setUp();

    const page = new InvoiceDocument({
      invoice: sent("2026-11-02"),
      business: BUSINESS,
      today: "2026-11-25",
      currency: "EUR",
    }).toHtml();

    has(page, "€1,750.00");
  });

  test("the pay load function finds a sent invoice by its token without asking the authorize hook", () => {
    setUp();

    const made = sent();

    configure({ tokenSecret: SECRET, business: BUSINESS, numberPrefix: "HL-" });

    const data = payLoad(request({ token: invoiceToken(made.id) }), RESPONSE);

    equal(data.invoice.number, made.number);
    equal(data.invoice.lines.length, 2);
    equal(data.title, `Invoice ${number(made, "HL-")} from Harbor Ledger Studio`);
    equal(data.business, BUSINESS);
    equal(data.today, todayOn());
  });

  test("the pay load function throws not found for a bad token, a missing token and a draft", () => {
    setUp();

    const made = sent();
    const token = invoiceToken(made.id);
    const unsent = draft();

    assert(throws(() => payLoad(request({ token: `${token}x` }), RESPONSE)) instanceof NotFoundError, "a bad token");
    assert(throws(() => payLoad(request({ token: made.id }), RESPONSE)) instanceof NotFoundError, "an id alone");
    assert(throws(() => payLoad(request({}), RESPONSE)) instanceof NotFoundError, "no token");

    assert(
      throws(() => payLoad(request({ token: invoiceToken(unsent.id) }), RESPONSE)) instanceof NotFoundError,
      "a draft",
    );
  });

  test("the pay page says what is due, and has the invoice and no link into the app", () => {
    setUp();

    const today = todayOn();
    const made = sent(today, addDays(today, 30));
    const page = new Pay({ data: payLoad(request({ token: invoiceToken(made.id) }), RESPONSE) }).toHtml();

    has(page, `Invoice ${number(made)} from Harbor Ledger Studio`);
    has(page, "$1,750.00 is due on");
    has(page, "Print");
    has(page, "Balance due");
    has(page, "Design review");
    hasNot(page, "Record payment");
    equal(hrefs(page), []);
  });

  test("the pay page thanks a client who has paid, and says when an invoice was voided or is late", () => {
    setUp();

    const today = todayOn();
    const paid = sent(today, addDays(today, 30));
    const late = sent(addDays(today, -40), addDays(today, -12));
    const voided = voidInvoice(sent(today).id);

    pay(paid.id, 175000, today);

    function opened(id: string): string {
      return new Pay({ data: payLoad(request({ token: invoiceToken(id) }), RESPONSE) }).toHtml();
    }

    has(opened(paid.id), "Paid, thank you.");
    has(opened(voided.id), "This invoice was voided.");
    has(opened(late.id), "12 days overdue.");
  });
});
