import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { toISODate } from '@/domain/time';
import { Card, PageHeader } from '@/components/ui';
import { requireSession } from '@/lib/auth';
import { env, orderOpen } from '@/lib/env';
import { fmtDate } from '@/lib/format';
import { orderOf, ORDER_DAYS, ownersOf, peopleOf, termsVersion } from '@/lib/orders';
import { trialOf } from '@/lib/trial';
import { OrderForm } from './OrderForm';

export const metadata: Metadata = { title: 'Fairhours bestellen' };
export const dynamic = 'force-dynamic';

/** From the trial to the contract. */
export default async function OrderPage() {
  const s = await requireSession('admin');
  const db = await getDb();
  const [trial, order] = [trialOf(s.org), await orderOf(db, s.org.id)];
  if (!trial && !order) redirect('/admin/einstellungen');
  const day = (at: string) => fmtDate(toISODate(at, s.org.time_zone));
  const owner = s.user.role === 'owner';
  const contact = (
    <a className="underline font-medium" href={`mailto:${env.operatorEmail}?subject=${encodeURIComponent(`Fairhours für ${s.org.name}`)}`}>
      {env.operatorEmail}
    </a>
  );
  return (
    <div className="max-w-xl">
      <PageHeader title={order ? 'Deine Bestellung' : 'Fairhours bestellen'} subtitle={trial ? `Testphase ${trial.over ? 'zu Ende seit' : 'bis'} ${day(trial.endsAt)}` : undefined} />
      {order && (
        <Card className="mb-4">
          <p role="status" className="text-sm mb-4" data-testid="order-state">
            {trial ? (trial.over ? <>Deine Bestellung vom {day(order.orderedAt)} ist noch nicht bestätigt. Bitte schreib an {contact}.</> : `Bestellt am ${day(order.orderedAt)}. Wir prüfen die Angaben und bestätigen sie per E-Mail. Eintragen geht bis dahin weiter, auf jeden Fall bis ${day(trial.endsAt)}.`) : `Bestätigt${order.confirmedAt ? ` am ${day(order.confirmedAt)}` : ''}. Es gibt kein Enddatum mehr.`}
          </p>
          <dl className="grid sm:grid-cols-[9rem_1fr] gap-x-4 gap-y-1 text-sm [overflow-wrap:anywhere]">
            {[
              ['Firma', order.company],
              ['Anschrift', order.address],
              ['UID-Nummer', order.uid ?? 'keine angegeben'],
              ['Rechnung an', order.billingEmail],
              ['Preis', order.price],
              ['Bestellt von', order.orderedBy],
            ].map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="mb-2 sm:mb-0">{v}</dd>
              </div>
            ))}
          </dl>
          {!trial && <p className="text-sm text-muted mt-4">Hat sich etwas geändert? Bitte schreib an {contact}.</p>}
        </Card>
      )}
      {trial &&
        (!orderOpen() ? (
          !order && (
            <Card>
              <p className="text-sm">Zum Weiterarbeiten nach der Testphase schreib an {contact}.</p>
            </Card>
          )
        ) : owner ? (
          <OrderForm
            again={!!order}
            initial={order ? { company: order.company, address: order.address, uid: order.uid ?? '', billingEmail: order.billingEmail } : { company: s.org.legal_name || s.org.name, address: s.org.address ?? '', uid: s.org.uid_number ?? '', billingEmail: s.user.email ?? '' }}
            price={order?.price ?? env.priceText}
            terms={order?.terms ?? termsVersion()}
            people={await peopleOf(db, s.org.id)}
            days={ORDER_DAYS}
            termsUrl={env.signupTermsUrl}
            dpaUrl={env.signupDpaUrl}
          />
        ) : (
          !order && (
            <Card>
              <p className="text-sm">
                {env.priceText} Bestellen kann nur die Inhaberin oder der Inhaber: {(await ownersOf(db, s.org.id)).map((o) => o.name).join(', ')}.
              </p>
            </Card>
          )
        ))}
    </div>
  );
}
