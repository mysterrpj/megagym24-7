import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { balanceAfterPayment, concept, getDirectYape, prices, submitDirectYape, type Collector, type Months } from '@/lib/directYape';

const field = 'mt-1 border-zinc-700 bg-zinc-800 text-white';

async function readProof(file: File) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 600 * 1024) {
        throw new Error('Elige una captura JPG, PNG o WebP de hasta 600 KB.');
    }
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('No se pudo leer la captura.'));
        reader.readAsDataURL(file);
    });
}

export function DirectYapeCheckout({ months: initialMonths, onBack }: { months: Months; onBack?: () => void }) {
    const [params] = useSearchParams();
    const [months, setMonths] = useState(initialMonths);
    const memberId = params.get('memberId') || undefined;
    const [phone, setPhone] = useState((params.get('phone') || '').replace(/\D/g, ''));
    const [collector, setCollector] = useState<Collector & { debt?: number }>();
    const [retry, setRetry] = useState(0);
    const [failed, setFailed] = useState(false);
    const [copyStatus, setCopyStatus] = useState('');
    const [error, setError] = useState('');
    const [sending, setSending] = useState(false);
    const [sent, setSent] = useState(false);
    const validPhone = /^(?:51)?9\d{8}$/.test(phone);
    const [debt, setDebt] = useState(() => params.get('paymentType') === 'debt_payment' && Number(params.get('amount')) > 0
        ? (Number(params.get('amount')) / 100).toFixed(2) : '');
    const amount = months === 0 ? Number(debt) : prices[months];
    const [payment, setPayment] = useState(() => amount.toFixed(2));
    const balance = balanceAfterPayment(amount, months ? Number(payment) : amount);

    useEffect(() => {
        if (!validPhone) return;
        let active = true;
        const timer = window.setTimeout(async () => {
            try {
                const { data } = await getDirectYape({ phone, memberId });
                if (!data.number || !data.holder) throw new Error();
                if (active) {
                    setCollector(data);
                    if (initialMonths === 0 && data.debt) setDebt(data.debt.toFixed(2));
                }
            } catch {
                if (active) setFailed(true);
            }
        }, 300);
        return () => { active = false; window.clearTimeout(timer); };
    }, [phone, validPhone, memberId, retry, initialMonths]);

    async function copyNumber(number: string) {
        try {
            await navigator.clipboard.writeText(number.replace(/\D/g, ''));
            setCopyStatus('Número copiado');
        } catch {
            setCopyStatus('Mantén pulsado el número para copiarlo.');
        }
    }

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (sending || !validPhone || !collector || balance === null) return;
        const form = new FormData(event.currentTarget);
        const code = String(form.get('code') || '').trim();
        const name = String(form.get('name') || '').trim();
        const file = form.get('proof');
        const proof = file instanceof File && file.name ? file : null;
        if (!code && !proof) return setError('Ingresa el código de operación o adjunta una captura.');
        if (code && !/^(?=.*\d)[a-zA-Z0-9-]{4,32}$/.test(code)) {
            return setError('El código debe tener de 4 a 32 caracteres, al menos un número y solo letras, números o guiones.');
        }
        setSending(true);
        setError('');
        try {
            const image = proof ? await readProof(proof) : undefined;
            await submitDirectYape({ phone, memberId, months, ...(months ? { reportedAmount: Number(payment) } : { amount }), name: name || undefined, code: code || undefined, image });
            setSent(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'No se pudo enviar. Intenta nuevamente.');
        } finally {
            setSending(false);
        }
    }

    return (
        <main className="flex min-h-screen items-center justify-center bg-black p-4 text-white">
            <section className="w-full max-w-md space-y-4 rounded-xl border border-zinc-800 bg-zinc-900 p-5 text-sm">
                <header className="text-center">
                    <p className="font-black tracking-tight"><span className="text-yellow-500">MEGA</span>GYM</p>
                    <h1 className="text-2xl font-bold">{sent ? 'Pago por verificar' : 'Pagar con Yape directo'}</h1>
                </header>
                {months !== 0 && !sent ? <fieldset disabled={sending}>
                    <legend className="mb-2 font-semibold">Elige tu plan</legend>
                    <div className="grid grid-cols-3 gap-2">
                        {([1, 2, 3] as const).map(plan => <button key={plan} type="button" aria-pressed={months === plan}
                            className="rounded-lg border border-zinc-700 bg-zinc-800 px-1 py-3 text-zinc-200 aria-pressed:border-yellow-400 aria-pressed:bg-yellow-400/10 aria-pressed:text-yellow-400"
                            onClick={() => {
                                if (months === plan) return;
                                setMonths(plan);
                                setPayment(prices[plan].toFixed(2));
                                setError('');
                            }}>
                            <span className="block">{concept(plan)}</span>
                            <strong className="text-lg">S/ {prices[plan]}</strong>
                        </button>)}
                    </div>
                </fieldset> : <div className="flex items-center justify-between rounded-lg bg-zinc-800 p-3">
                    {concept(months)}
                    <strong className="text-xl text-yellow-400">{amount > 0 && `S/ ${amount.toFixed(2)}`}</strong>
                </div>}
                {sent ? <p role="status">Recibimos tu comprobante. El gimnasio revisará el abono antes de confirmar tu pago. No vuelvas a pagar.</p> : <>
                    <label className="block">WhatsApp del socio
                        <Input className={field} type="tel" value={phone} autoComplete="tel" disabled={sending} maxLength={15} onChange={event => {
                            setPhone(event.target.value.replace(/\D/g, ''));
                            setCollector(undefined);
                            setFailed(false);
                            setCopyStatus('');
                            setError('');
                        }} />
                    </label>
                    {months === 0 && <label className="block">Monto de la deuda en soles
                        <Input className={field} type="number" inputMode="decimal" min="0.01" step="0.01" placeholder="0.00" value={debt} disabled={sending} onChange={event => setDebt(event.target.value)} />
                    </label>}
                    {!validPhone ? <p>Ingresa tu celular peruano registrado (9 dígitos).</p> : failed ? (
                        <p role="alert">No se pudieron consultar los datos de pago. <button className="underline" onClick={() => { setFailed(false); setRetry(retry + 1); }}>Reintentar</button></p>
                    ) : !collector ? <p role="status">Consultando datos de pago…</p> : !amount || amount <= 0 || Number(amount.toFixed(2)) !== amount ? (
                        <p>Ingresa el monto pendiente con un máximo de dos decimales.</p>
                    ) : (
                        <form onSubmit={submit}>
                            <fieldset disabled={sending} className="min-w-0 space-y-4">
                                {months !== 0 && <div className="space-y-1">
                                    <label className="block">Monto que estás yapeando hoy (S/)
                                        <Input className={field} type="number" inputMode="decimal" min="0.01" step="0.01" max={amount} required
                                            value={payment} onChange={event => setPayment(event.target.value)} />
                                    </label>
                                    {balance === null ? <p role="alert" className="text-red-300">Indica un abono de hasta S/ {amount.toFixed(2)} con máximo dos decimales.</p>
                                        : <p className="text-yellow-400">Saldo pendiente si se confirma: S/ {balance.toFixed(2)}</p>}
                                </div>}
                                <div className="rounded-lg border border-purple-400/30 bg-purple-500/10 p-4 text-center">
                                    <p>Yapea a <strong className="break-words">{collector.holder}</strong></p>
                                    <p className="select-all text-2xl font-bold tracking-wide">{collector.number.replace(/^(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3')}</p>
                                    <Button type="button" className="mt-2 bg-purple-700 hover:bg-purple-600" onClick={() => copyNumber(collector.number)}><Copy className="mr-2 h-4 w-4" />Copiar número</Button>
                                    <p role="status" className="text-xs">{copyStatus}</p>
                                </div>
                                <label className="block">Nombre del socio (opcional)<Input className={field} name="name" defaultValue={params.get('name') || ''} autoComplete="name" maxLength={80} /></label>
                                <label className="block">Código de operación<Input className={field} name="code" placeholder="Ej. 12345678" autoComplete="off" maxLength={32} /></label>
                                <label className="block">O adjunta una captura (JPG, PNG o WebP, máx. 600 KB)
                                    <Input className={`${field} file:text-purple-200`} name="proof" type="file" accept="image/jpeg,image/png,image/webp" />
                                </label>
                                {error && <p role="alert" className="text-red-300">{error}</p>}
                                <Button className="w-full bg-yellow-500 font-bold text-black hover:bg-yellow-400">{sending ? 'Enviando…' : 'Enviar para verificación'}</Button>
                                <p className="text-center text-xs text-zinc-400">Nunca envíes tu clave ni códigos de seguridad. El gimnasio verificará el abono manualmente.</p>
                            </fieldset>
                        </form>
                    )}
                    {onBack && <button disabled={sending} className="w-full text-zinc-300 underline" onClick={onBack}>Volver a Culqi</button>}
                </>}
            </section>
        </main>
    );
}
