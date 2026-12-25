import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { balanceAfterPayment, concept, getDirectYapeImage, listDirectYape, prices, reviewDirectYape, type PendingYape } from '@/lib/directYape';

function Proof({ item }: { item: PendingYape }) {
    const [image, setImage] = useState(item.image);
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState(false);

    async function showProof() {
        if (image || loading) return;
        setLoading(true);
        setFailed(false);
        try {
            const { data } = await getDirectYapeImage({ id: item.id });
            if (!data.image) throw new Error();
            setImage(data.image);
        } catch {
            setFailed(true);
        } finally {
            setLoading(false);
        }
    }

    return (
        <details onToggle={event => { if (event.currentTarget.open) void showProof(); }}>
            <summary className="cursor-pointer text-purple-300">Ver captura</summary>
            {loading && <p>Cargando captura…</p>}
            {failed && <p role="alert">No se pudo abrir la captura.</p>}
            {image && <img src={image} alt="Comprobante de Yape" referrerPolicy="no-referrer" className="mt-2 w-full max-w-lg" onError={() => { setImage(undefined); setFailed(true); }} />}
        </details>
    );
}

export function DirectYapeReview() {
    const [items, setItems] = useState<PendingYape[]>([]);
    const [refresh, setRefresh] = useState(0);
    const [loading, setLoading] = useState(true);
    const [reviewing, setReviewing] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    useEffect(() => {
        let active = true;
        listDirectYape({}).then(({ data }) => {
            if (active) setItems(data.items);
        }).catch(() => {
            if (active) setError('No se pudieron consultar los pagos. Vuelve a actualizar.');
        }).finally(() => {
            if (active) setLoading(false);
        });
        return () => { active = false; };
    }, [refresh]);

    const [amounts, setAmounts] = useState<Record<string, string>>({});
    const [rejecting, setRejecting] = useState('');
    const [reason, setReason] = useState('');
    const defaultReason = 'No pudimos validar el abono en nuestra cuenta de Yape';

    async function review(item: PendingYape, approve: boolean, receivedAmount: number, balance: number | null) {
        if (reviewing || (approve && balance === null)) return;
        const description = `S/ ${(approve ? receivedAmount : item.amount).toFixed(2)} de ${item.name || item.phone} · ${concept(item.months)}`;
        if (approve && !window.confirm(`¿Verificaste el abono en Yape y deseas confirmar ${description}?\nSaldo pendiente: S/ ${balance?.toFixed(2)}`)) return;
        setReviewing(item.id);
        setNotice('');
        setError('');
        try {
            const { data } = await reviewDirectYape({ id: item.id, approve, ...(approve ? { receivedAmount } : { rejectionReason: reason.trim() || defaultReason }) });
            setItems(current => current.filter(row => row.id !== item.id));
            if (!approve) {
                setRejecting('');
                if (data.rejectionSent) setNotice('Reporte rechazado. Aviso enviado a WhatsApp para entrega.');
                else setError(`Reporte rechazado. No se pudo confirmar el envío por WhatsApp a ${item.phone}. Revisa Mensajes.`);
            } else setNotice(data.voucherSent ? 'Pago confirmado. Voucher enviado por WhatsApp.' : 'Pago confirmado. No se envió el voucher; reenvíalo desde Pagos.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'No se pudo revisar el pago. Actualiza la lista.');
        } finally {
            setReviewing('');
        }
    }

    return (
        <section className="max-h-[45dvh] shrink-0 overflow-y-auto rounded-lg border border-white/10 bg-neutral-900 px-3 text-sm text-neutral-300">
            <div className="sticky top-0 bg-neutral-900 py-2">
                <div className="flex items-center justify-between gap-2">
                    <h2 className="font-semibold text-amber-300">Pago por verificar · Yape {loading ? '…' : !error && `(${items.length})`}</h2>
                    <button type="button" aria-label="Actualizar pagos por verificar" className="p-1" disabled={loading || !!reviewing} onClick={() => {
                        setNotice(''); setError(''); setLoading(true); setRefresh(refresh + 1);
                    }}><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
                </div>
                {notice && <p role="status" className="text-green-300">{notice}</p>}
                {error && <p role="alert" className="text-red-300">{error}</p>}
            </div>
            {items.map(item => {
                const total = item.months ? prices[item.months] : (item.total ?? item.amount);
                const value = amounts[item.id] ?? item.amount.toFixed(2);
                const balance = balanceAfterPayment(total, Number(value));
                return <article key={item.id} className="space-y-2 break-words border-t border-white/10 py-3">
                    <p><strong className="text-white">{item.name || 'Socio'} · {item.phone}</strong> · {new Date(item.createdAt).toLocaleString('es-PE', { timeZone: 'America/Lima' })}</p>
                    <p>{concept(item.months)} · <strong className="text-white">S/ {total.toFixed(2)}</strong> · Reportado: S/ {item.amount.toFixed(2)} · Código: {item.code || 'Sin código'}</p>
                    {(item.hasImage || item.image) && <Proof item={item} />}
                    <div className="flex flex-wrap items-center gap-3">
                        <label className="flex flex-wrap items-center gap-2">Monto recibido (S/)
                            <Input className="w-32 bg-neutral-800 text-white" type="number" min="0.01" max={total} step="0.01" inputMode="decimal"
                                disabled={loading || !!reviewing} value={value} aria-invalid={balance === null}
                                onChange={event => setAmounts({ ...amounts, [item.id]: event.target.value })} />
                        </label>
                        {balance === null ? <span role="alert" className="text-red-300">Ingresa entre S/ 0.01 y S/ {total.toFixed(2)}, con hasta dos decimales.</span>
                            : <span className="text-amber-300">Saldo pendiente: S/ {balance.toFixed(2)}</span>}
                    </div>
                    {rejecting === item.id ? <form className="space-y-2" onSubmit={event => { event.preventDefault(); void review(item, false, item.amount, null); }}>
                        <label className="block">Motivo del rechazo (opcional, se enviará al socio)
                            <textarea autoFocus maxLength={300} rows={3} disabled={!!reviewing} className="mt-1 block w-full rounded-md border border-neutral-700 bg-neutral-800 p-2 text-white" value={reason} placeholder={defaultReason} onChange={event => setReason(event.target.value)} />
                        </label>
                        <div className="flex flex-wrap gap-2">
                            <Button type="submit" size="sm" disabled={loading || !!reviewing} className="bg-red-800 text-white hover:bg-red-700">{reviewing ? 'Procesando…' : 'Rechazar y avisar por WhatsApp'}</Button>
                            <Button type="button" size="sm" disabled={!!reviewing} variant="outline" onClick={() => setRejecting('')}>Cancelar</Button>
                        </div>
                    </form> : <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={loading || !!reviewing || balance === null} className="bg-green-700 hover:bg-green-600" onClick={() => review(item, true, Number(value), balance)}>
                            {reviewing === item.id ? 'Procesando…' : item.months ? 'Confirmar y renovar' : 'Confirmar pago de deuda'}
                        </Button>
                        <Button size="sm" disabled={loading || !!reviewing} className="bg-red-950 text-red-200 hover:bg-red-900" onClick={() => { setReason(''); setRejecting(item.id); }}>Rechazar</Button>
                    </div>}
                </article>;
            })}
        </section>
    );
}
