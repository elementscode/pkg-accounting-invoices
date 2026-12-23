import { test, equal } from "@elements/app";
import {
  AGING_BUCKETS,
  AgingBucket,
  Invoice,
  InvoiceState,
  InvoiceStatus,
  addDays,
  addressLines,
  agingBucket,
  agingBucketName,
  agingOf,
  daysBetween,
  daysOverdue,
  formatDay,
  formatMoney,
  formatMonth,
  formatQuantity,
  invoiceNumber,
  invoiceState,
  invoiceStateName,
  isDay,
  parseCents,
  receivablesOf,
} from "./models";

const TODAY = "2026-12-23";

/* A sent invoice of $1,000.00 due on a day, with an amount already paid. */
function invoice(dueOn: string, paidCents: number = 0, status: InvoiceStatus = InvoiceStatus.Sent): Invoice {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    number: 42,
    clientId: "00000000-0000-4000-8000-000000000002",
    billToName: "Northwind Outfitters",
    billToEmail: null,
    billToLine1: null,
    billToLine2: null,
    billToCity: null,
    billToRegion: null,
    billToPostalCode: null,
    billToCountry: null,
    issuedOn: status === InvoiceStatus.Draft ? null : "2026-11-01",
    dueOn,
    status,
    sentAt: null,
    voidedAt: null,
    currency: "USD",
    notes: null,
    totalCents: 100000,
    paidCents,
    balanceCents: status === InvoiceStatus.Void ? 0 : 100000 - paidCents,
    paidOn: null,
  };
}

test("models", () => {
  test("an invoice number is the prefix and the number padded to four digits", () => {
    equal(invoiceNumber(42, "INV-"), "INV-0042");
    equal(invoiceNumber(7, ""), "0007");
    equal(invoiceNumber(12345, "A"), "A12345");
  });

  test("a draft is Draft whatever its due day", () => {
    equal(invoiceState(invoice("2026-01-01", 0, InvoiceStatus.Draft), TODAY), InvoiceState.Draft);
  });

  test("a void invoice is Void whatever its due day", () => {
    equal(invoiceState(invoice("2026-01-01", 0, InvoiceStatus.Void), TODAY), InvoiceState.Void);
  });

  test("a sent invoice with nothing paid and a due day of today or later is Open", () => {
    equal(invoiceState(invoice(TODAY), TODAY), InvoiceState.Open);
    equal(invoiceState(invoice("2027-01-05"), TODAY), InvoiceState.Open);
  });

  test("a sent invoice with part paid that is not late is PartlyPaid", () => {
    equal(invoiceState(invoice(TODAY, 40000), TODAY), InvoiceState.PartlyPaid);
  });

  test("a sent invoice whose payments reach its total is Paid, even after its due day", () => {
    equal(invoiceState(invoice("2026-01-01", 100000), TODAY), InvoiceState.Paid);
  });

  test("a sent invoice with a balance is Overdue from the day after its due day", () => {
    equal(invoiceState(invoice("2026-12-22"), TODAY), InvoiceState.Overdue);
    equal(invoiceState(invoice("2026-12-22", 40000), TODAY), InvoiceState.Overdue);
  });

  test("the words for a state say how late an overdue invoice is", () => {
    equal(invoiceStateName(invoice("2026-12-11"), TODAY), "12 days overdue");
    equal(invoiceStateName(invoice("2026-12-22"), TODAY), "1 day overdue");
    equal(invoiceStateName(invoice(TODAY), TODAY), "Open");
    equal(invoiceStateName(invoice(TODAY, 100), TODAY), "Partly paid");
    equal(invoiceStateName(invoice(TODAY, 100000), TODAY), "Paid");
    equal(invoiceStateName(invoice(TODAY, 0, InvoiceStatus.Draft), TODAY), "Draft");
    equal(invoiceStateName(invoice(TODAY, 0, InvoiceStatus.Void), TODAY), "Void");
  });

  test("an aging bucket changes at 1, 31 and 61 days late", () => {
    equal(agingBucket(addDays(TODAY, 5), TODAY), AgingBucket.Current);
    equal(agingBucket(TODAY, TODAY), AgingBucket.Current);
    equal(agingBucket(addDays(TODAY, -1), TODAY), AgingBucket.Days1to30);
    equal(agingBucket(addDays(TODAY, -30), TODAY), AgingBucket.Days1to30);
    equal(agingBucket(addDays(TODAY, -31), TODAY), AgingBucket.Days31to60);
    equal(agingBucket(addDays(TODAY, -60), TODAY), AgingBucket.Days31to60);
    equal(agingBucket(addDays(TODAY, -61), TODAY), AgingBucket.Over60);
    equal(agingBucket("2020-01-01", TODAY), AgingBucket.Over60);
  });

  test("every aging bucket has a name", () => {
    equal(AGING_BUCKETS.map(agingBucketName), ["Current", "1 to 30 days", "31 to 60 days", "Over 60 days"]);
  });

  test("aging adds each balance to the bucket of its due day and leaves out what is not owed", () => {
    const aging = agingOf([
      invoice(TODAY),
      invoice(addDays(TODAY, -1), 25000),
      invoice(addDays(TODAY, -30)),
      invoice(addDays(TODAY, -31)),
      invoice(addDays(TODAY, -61)),
      invoice(addDays(TODAY, -90), 100000),
      invoice(addDays(TODAY, -90), 0, InvoiceStatus.Void),
      invoice(addDays(TODAY, -90), 0, InvoiceStatus.Draft),
    ], TODAY);

    equal(aging, {
      currentCents: 100000,
      days1to30Cents: 175000,
      days31to60Cents: 100000,
      over60Cents: 100000,
      totalCents: 475000,
    });
  });

  test("receivables count what is owed and what of it is overdue", () => {
    const receivables = receivablesOf([
      invoice(TODAY),
      invoice(addDays(TODAY, -1), 25000),
      invoice(addDays(TODAY, -90), 100000),
      invoice(addDays(TODAY, -90), 0, InvoiceStatus.Void),
    ], TODAY);

    equal(receivables, { outstandingCents: 175000, overdueCents: 75000, invoices: 2, overdueInvoices: 1 });
  });

  test("days are added, counted and checked without a time zone", () => {
    equal(addDays("2026-12-23", 30), "2027-01-22");
    equal(addDays("2026-03-01", -1), "2026-02-28");
    equal(daysBetween("2026-12-11", "2026-12-23"), 12);
    equal(daysBetween("2026-12-23", "2026-12-11"), -12);
    equal(daysOverdue("2026-12-25", "2026-12-23"), 0);
    equal(isDay("2026-12-23"), true);
    equal(isDay("2026-13-40"), false);
    equal(isDay("12/23/2026"), false);
    equal(isDay(undefined), false);
  });

  test("money, quantities, days and months are written for a person", () => {
    equal(formatMoney(175000, "USD"), "$1,750.00");
    equal(formatMoney(5, "USD"), "$0.05");
    equal(formatQuantity(7.5), "7.50");
    equal(formatQuantity(10), "10.00");
    equal(formatDay("2026-11-30"), "Nov 30, 2026");
    equal(formatMonth("2026-11"), "November 2026");
  });

  test("an address is printed street first, then city, region and postal code, then country", () => {
    equal(addressLines({
      name: "Northwind Outfitters",
      email: null,
      line1: "400 Mill Road",
      line2: null,
      city: "Burlington",
      region: "VT",
      postalCode: "05401",
      country: "United States",
    }), ["400 Mill Road", "Burlington, VT 05401", "United States"]);
  });

  test("a typed amount is read as whole cents, and other text is refused", () => {
    equal(parseCents("1,250.50"), 125050);
    equal(parseCents("$40"), 4000);
    equal(parseCents("0.5"), 50);
    equal(parseCents("12.345"), null);
    equal(parseCents("forty"), null);
    equal(parseCents(""), null);
  });
});
