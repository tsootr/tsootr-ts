import { isNull, lt, Repository, sql } from '@tsootr/database'
import { type Invoice, type InvoiceLine, invoiceLines, invoices } from './tables'

/** Queries on `invoices`. */
export class InvoiceRepository extends Repository(invoices) {
  /** The latest invoices first. */
  latest(): Promise<Invoice[]> {
    return this.query().orderBy('createdAt', 'desc').all()
  }

  /** Sent invoices due before `today` (`YYYY-MM-DD`) that have not been reminded yet. */
  overdue(today: string): Promise<Invoice[]> {
    return this.where({ status: 'sent', dueOn: lt(today), remindedAt: isNull() }).all()
  }

  /** The next number of `year` (`INV-2027-0001`). Call it in the transaction that uses it: the counter row stays locked. */
  async nextNumber(year: number): Promise<string> {
    const { last } = await this.db.one<{ last: number }>(
      sql`insert into invoice_numbers (year, last) values (${year}, 1)
        on conflict (year) do update set last = invoice_numbers.last + 1 returning last`,
    )
    return `INV-${year}-${String(last).padStart(4, '0')}`
  }
}

/** Queries on `invoice_lines`. */
export class InvoiceLineRepository extends Repository(invoiceLines) {
  /** The lines of an invoice, in order. */
  of(invoiceId: string): Promise<InvoiceLine[]> {
    return this.where({ invoiceId }).orderBy('position').all()
  }
}
