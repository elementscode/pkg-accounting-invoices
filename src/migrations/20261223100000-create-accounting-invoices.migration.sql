-- create accounting invoices
--
-- The invoices a business sends to its clients, in their own schema.
-- accountingInvoices.invoices is one row per invoice, its
-- accountingInvoices.lines are what it bills, and
-- accountingInvoices.payments are the payments received against it. Money
-- is whole cents. No total is stored: an invoice's total is the sum of its
-- lines, what was paid is the sum of its payments, and the balance is the
-- difference.
--
-- Every statement can run twice without error, and names only the
-- accountingInvoices schema.

create schema if not exists accountingInvoices;

-- What payments cannot tell about an invoice. draft is an invoice a person
-- is still writing. sent is an invoice that was issued to the client. void
-- is an issued invoice that was cancelled. Paid is not here: an invoice is
-- paid when its payments add up to its total.
do $$
begin
  create type accountingInvoices.invoiceStatus as enum ('draft', 'sent', 'void');
exception
  when duplicate_object then null;
end;
$$;

-- How a payment arrived.
do $$
begin
  create type accountingInvoices.paymentMethod as enum ('bankTransfer', 'check', 'card', 'cash', 'other');
exception
  when duplicate_object then null;
end;
$$;

create or replace function accountingInvoices.touchUpdatedAt()
returns trigger
language plpgsql
as $$
begin
  new.updatedAt = now();
  return new;
end;
$$;

create sequence if not exists accountingInvoices.invoiceNumbers;

create table if not exists accountingInvoices.invoices (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),

  -- Shown with the app's prefix and padded to four digits: INV-0042.
  number bigint not null default nextval('accountingInvoices.invoiceNumbers'),

  -- The app's row for the client, such as a workClients.clients.id. It is
  -- another package's row, so it has no foreign key.
  clientId uuid not null,

  -- An issued invoice is a legal document, so the client's name and address
  -- are COPIED onto it when it is issued and do not change when the client's
  -- address later changes. A part of the address the client does not have
  -- is null.
  billToName text not null,
  billToEmail text,
  billToLine1 text,
  billToLine2 text,
  billToCity text,
  billToRegion text,
  billToPostalCode text,
  billToCountry text,

  -- The day the invoice was issued. Null while it is a draft.
  issuedOn date,

  -- The day payment is due. A draft may have none yet.
  dueOn date,
  status accountingInvoices.invoiceStatus not null default 'draft',
  sentAt timestamptz,
  voidedAt timestamptz,

  -- An ISO 4217 code such as USD.
  currency text not null,

  -- Text printed at the foot of the invoice, such as how to pay.
  notes text,

  constraint invoicesNumber unique (number),
  constraint invoicesBillToNameGiven check (btrim(billToName) <> ''),

  constraint invoicesBillToGiven check (
    billToEmail <> ''
    and billToLine1 <> ''
    and billToLine2 <> ''
    and billToCity <> ''
    and billToRegion <> ''
    and billToPostalCode <> ''
    and billToCountry <> ''
  ),

  constraint invoicesNotesGiven check (notes <> ''),
  constraint invoicesCurrency check (currency ~ '^[A-Z]{3}$'),
  constraint invoicesDueAfterIssued check (dueOn >= issuedOn),

  -- A draft has no issue day, and an issued invoice has one and a due day.
  constraint invoicesIssued check ((status = 'draft') = (issuedOn is null)),
  constraint invoicesDue check (status = 'draft' or dueOn is not null),

  -- Only a sent invoice becomes void, so sentAt is set on every invoice that
  -- is not a draft, and voidedAt on every void invoice and no other.
  constraint invoicesSent check ((status = 'draft') = (sentAt is null)),
  constraint invoicesVoided check ((status = 'void') = (voidedAt is not null)),
  constraint invoicesVoidedAfterSent check (voidedAt >= sentAt)
);

create index if not exists invoicesClientId on accountingInvoices.invoices (clientId);

create index if not exists invoicesStatus on accountingInvoices.invoices (status);

create index if not exists invoicesIssuedOn on accountingInvoices.invoices (issuedOn);

create index if not exists invoicesDueOn on accountingInvoices.invoices (dueOn);

create or replace trigger invoicesTouchUpdatedAt
  before update on accountingInvoices.invoices
  for each row execute function accountingInvoices.touchUpdatedAt();

create table if not exists accountingInvoices.lines (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  invoiceId uuid not null references accountingInvoices.invoices (id) on delete cascade,

  -- The place of the line on the invoice, from 1.
  position integer not null,
  description text not null,

  -- Hours or units.
  quantity numeric(12, 2) not null,

  -- The price of one hour or one unit.
  unitPriceCents bigint not null,
  amountCents bigint generated always as ((round(quantity * unitPriceCents))::bigint) stored,

  -- What the line bills, in the app's words: source is the kind of record,
  -- such as 'task', and sourceId is that record's id. Both are null for a
  -- line a person wrote.
  source text,
  sourceId text,

  -- The index of this constraint also serves every query by invoiceId.
  constraint linesPosition unique (invoiceId, position),
  constraint linesPositionFromOne check (position > 0),
  constraint linesDescriptionGiven check (btrim(description) <> ''),
  constraint linesQuantity check (quantity > 0),
  constraint linesUnitPrice check (unitPriceCents >= 0),
  constraint linesSourcePair check ((source is null) = (sourceId is null)),
  constraint linesSourceGiven check (source <> '' and sourceId <> '')
);

create index if not exists linesInvoiceId on accountingInvoices.lines (invoiceId);

create index if not exists linesSource on accountingInvoices.lines (source, sourceId);

create or replace trigger linesTouchUpdatedAt
  before update on accountingInvoices.lines
  for each row execute function accountingInvoices.touchUpdatedAt();

create table if not exists accountingInvoices.payments (
  id uuid primary key default uuidGenerateV7(),
  createdAt timestamptz not null default now(),
  updatedAt timestamptz not null default now(),
  invoiceId uuid not null references accountingInvoices.invoices (id) on delete restrict,

  -- The day the money arrived.
  paidOn date not null,
  amountCents bigint not null,
  method accountingInvoices.paymentMethod not null,

  -- A check number, a bank reference or any other words about the payment.
  note text,

  constraint paymentsAmount check (amountCents > 0),
  constraint paymentsNoteGiven check (note <> '')
);

create index if not exists paymentsInvoiceId on accountingInvoices.payments (invoiceId);

create index if not exists paymentsPaidOn on accountingInvoices.payments (paidOn);

create or replace trigger paymentsTouchUpdatedAt
  before update on accountingInvoices.payments
  for each row execute function accountingInvoices.touchUpdatedAt();

-- Holds what an issued invoice is. A new invoice is a draft. A status only
-- moves forward: draft to sent, sent to void. An invoice is sent with at
-- least one line and a total above zero, and is made void only while it has
-- no payment. Once an invoice is not a draft, its number, client, bill-to
-- copy, currency and issue day cannot change, and it cannot be deleted.
create or replace function accountingInvoices.guardInvoice()
returns trigger
language plpgsql
as $$
declare
  totalCents bigint;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      raise exception 'A new invoice is a draft.'
        using errcode = 'check_violation';
    end if;

    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Invoice % was issued, so it cannot be deleted.', old.number
        using errcode = 'check_violation';
    end if;

    return old;
  end if;

  if old.status = 'void' and new.status <> 'void' then
    raise exception 'Invoice % is void, and a void invoice stays void.', old.number
      using errcode = 'check_violation';
  end if;

  if old.status = 'sent' and new.status = 'draft' then
    raise exception 'Invoice % was sent, so it cannot be a draft again.', old.number
      using errcode = 'check_violation';
  end if;

  if old.status = 'draft' and new.status = 'void' then
    raise exception 'Invoice % is a draft. Only a sent invoice is made void.', old.number
      using errcode = 'check_violation';
  end if;

  if old.status <> 'draft' and (
    new.number is distinct from old.number
    or new.clientId is distinct from old.clientId
    or new.billToName is distinct from old.billToName
    or new.billToEmail is distinct from old.billToEmail
    or new.billToLine1 is distinct from old.billToLine1
    or new.billToLine2 is distinct from old.billToLine2
    or new.billToCity is distinct from old.billToCity
    or new.billToRegion is distinct from old.billToRegion
    or new.billToPostalCode is distinct from old.billToPostalCode
    or new.billToCountry is distinct from old.billToCountry
    or new.currency is distinct from old.currency
    or new.issuedOn is distinct from old.issuedOn
  ) then
    raise exception 'Invoice % was issued, so its number, client, bill-to, currency and issue day cannot change.', old.number
      using errcode = 'check_violation';
  end if;

  if old.status = 'draft' and new.status = 'sent' then
    select coalesce(sum(l.amountCents), 0)
    into totalCents
    from accountingInvoices.lines l
    where l.invoiceId = new.id;

    if totalCents <= 0 then
      raise exception 'Invoice % has no amount to bill, so it cannot be sent.', old.number
        using errcode = 'check_violation';
    end if;
  end if;

  if old.status = 'sent' and new.status = 'void' then
    if exists (
      select 1
      from accountingInvoices.payments p
      where p.invoiceId = new.id
    ) then
      raise exception 'Invoice % has payments, so it cannot be made void.', old.number
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

create or replace trigger invoicesGuard
  before insert or update or delete on accountingInvoices.invoices
  for each row execute function accountingInvoices.guardInvoice();

-- Refuses a line added to, changed on or removed from an invoice that is not
-- a draft. The invoice row is locked while it is read, so a line cannot be
-- written while another session sends the invoice. When a draft is deleted
-- its lines are deleted with it: the invoice row is gone by then, no row is
-- found, and the delete goes ahead.
create or replace function accountingInvoices.guardLine()
returns trigger
language plpgsql
as $$
declare
  checked uuid[];
  parent record;
begin
  if tg_op = 'INSERT' then
    checked := array[new.invoiceId];
  elsif tg_op = 'DELETE' then
    checked := array[old.invoiceId];
  else
    checked := array[old.invoiceId, new.invoiceId];
  end if;

  for parent in
    select
      i.number,
      i.status
    from accountingInvoices.invoices i
    where i.id = any(checked)
    for share
  loop
    if parent.status <> 'draft' then
      raise exception 'Invoice % was issued, so its lines cannot change.', parent.number
        using errcode = 'check_violation';
    end if;
  end loop;

  if tg_op = 'DELETE' then
    return old;
  end if;

  return new;
end;
$$;

create or replace trigger linesGuard
  before insert or update or delete on accountingInvoices.lines
  for each row execute function accountingInvoices.guardLine();

-- Refuses a payment on an invoice that is not sent, and a payment that
-- would take the invoice's payments over its total. The invoice row is
-- locked first, so two payments written at once are checked one after the
-- other.
create or replace function accountingInvoices.guardPayment()
returns trigger
language plpgsql
as $$
declare
  parent record;
  totalCents bigint;
  paidCents bigint;
begin
  select
    i.number,
    i.status
  into parent
  from accountingInvoices.invoices i
  where i.id = new.invoiceId
  for no key update;

  -- No invoice has the id. The foreign key refuses the row.
  if not found then
    return new;
  end if;

  if parent.status <> 'sent' then
    raise exception 'Invoice % is not a sent invoice, so it takes no payment.', parent.number
      using errcode = 'check_violation';
  end if;

  select coalesce(sum(l.amountCents), 0)
  into totalCents
  from accountingInvoices.lines l
  where l.invoiceId = new.invoiceId;

  select coalesce(sum(p.amountCents), 0)
  into paidCents
  from accountingInvoices.payments p
  where
    p.invoiceId = new.invoiceId
    and p.id <> new.id;

  if paidCents + new.amountCents > totalCents then
    raise exception 'A payment of % cents is more than the % cents invoice % still owes.',
      new.amountCents, totalCents - paidCents, parent.number
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

create or replace trigger paymentsGuard
  before insert or update on accountingInvoices.payments
  for each row execute function accountingInvoices.guardPayment();
