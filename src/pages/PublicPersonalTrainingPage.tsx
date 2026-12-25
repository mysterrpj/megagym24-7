import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ArrowLeft, CalendarDays, Check, ChevronRight, Clock3, Copy, Dumbbell, Flame, Hash,
    Loader2, MessageCircle, RefreshCw, ShieldCheck, Target, UserRound, UsersRound,
} from 'lucide-react';
import { ClassPaymentQuote, PublicReceipt, PublicSchedule, PublicScheduleClass, PublicSession, formatClassTimeRange, reservationCall, reservationError } from '@/lib/classReservations';

import { auth } from '@/lib/firebase';
import { forgetReservation, morningDays, readProfile, refreshReservations, saveReservation, sessionStart, type ReservationResult, type UpcomingReservation } from '@/lib/personalTraining';

interface Selection { date: string; classItem: PublicScheduleClass; session: PublicSession; spotNumber: number }
type Step = 'schedule' | 'form' | 'success';

const objectives = [
    { value: 'Bajar grasa', icon: Flame },
    { value: 'Aumentar masa muscular', icon: Dumbbell },
    { value: 'Mejorar condición física', icon: Target },
    { value: 'Otro objetivo', icon: UserRound },
];
const fieldClass = 'mt-1.5 h-12 w-full rounded-xl border border-white/10 bg-neutral-900 px-4 text-sm text-white placeholder:text-neutral-600 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/15';
const limaDate = (value: string) => new Date(`${value}T12:00:00-05:00`);
const dayName = (value: string, long = false) => limaDate(value).toLocaleDateString('es-PE', { weekday: long ? 'long' : 'short', timeZone: 'America/Lima' }).replace('.', '');
const fullDate = (value: string) => limaDate(value).toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Lima' });

function requestId() {
    if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
    return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
}

function CapacityMarks({ occupied }: { occupied: number }) {
    return <span className="flex gap-1" aria-hidden="true">{Array.from({ length: 5 }, (_, index) => <i key={index} className={`h-2 w-2 rounded-full ${index < occupied ? 'bg-emerald-400' : 'bg-white/15'}`} />)}</span>;
}

function YapePayment({ quote }: { quote: ClassPaymentQuote }) {
    const [notice, setNotice] = useState('');
    const number = quote.paymentCollector?.yapePhone.replace(/\D/g, '').replace(/^51/, '') || '';
    const copy = async () => {
        try { await navigator.clipboard.writeText(number); setNotice('Número copiado'); }
        catch { setNotice('Mantén pulsado el número para copiarlo.'); }
    };
    return <section className="rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.06] p-4">
        <div className="flex items-center justify-between gap-3">
            <h2 className="font-bold text-emerald-300">Paga por Yape</h2>
            <strong className="text-2xl text-amber-300">S/ {quote.amount.toFixed(2)}</strong>
        </div>
        {number ? <>
            <p className="mt-3 select-all text-center text-3xl font-black tracking-wide tabular-nums">{number.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')}</p>
            <p className="mt-1 text-center text-sm font-semibold">Titular: {quote.paymentCollector?.name}</p>
            <button type="button" onClick={() => void copy()} className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-300 px-3 text-sm font-black text-neutral-950"><Copy className="h-4 w-4" />Copiar número de Yape</button>
            <p role="status" className="mt-2 text-center text-sm text-emerald-200">{notice}</p>
        </> : <p>{quote.paymentInstructions}</p>}
        <p className="mt-2 text-xs leading-5 text-neutral-300">Verifica el titular antes de pagar. Luego ingresa el código de operación para que el entrenador revise tu pago.</p>
    </section>;
}

const countLabel = (count: number) => count ? `${count} horario${count === 1 ? '' : 's'}` : 'Sin turnos';
function scheduleChat(phone?: string) {
    const digits = phone?.replace(/\D/g, '') || '';
    const number = digits.length === 9 ? `51${digits}` : digits;
    const contact = /^519\d{8}$/.test(number) && number !== '51907935299' ? number : '51951296572';
    return `https://wa.me/${contact}?text=` + encodeURIComponent('Hola, quisiera consultar los horarios de entrenamiento personalizado.');
}

export function PublicPersonalTrainingPage() {
    const [step, setStep] = useState<Step>('schedule');
    const [schedule, setSchedule] = useState<PublicSchedule | null>(null);
    const [selectedDate, setSelectedDate] = useState('');
    const [selection, setSelection] = useState<Selection | null>(null);
    const [reservation, setReservation] = useState<ReservationResult | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [profile] = useState(readProfile);
    const [remember, setRemember] = useState(true);
    const [name, setName] = useState(profile?.name || '');
    const [dni, setDni] = useState(profile?.dni || '');
    const [phone, setPhone] = useState(profile?.phone || '');
    const [objective, setObjective] = useState(profile?.objective || objectives[0].value);
    const [upcoming, setUpcoming] = useState<UpcomingReservation[]>([]);
    const [receiptError, setReceiptError] = useState(false);
    const [now, setNow] = useState(Date.now);
    const [lookupName, setLookupName] = useState('');
    const refreshId = useRef<symbol | null>(null);
    const activeDay = useRef<HTMLButtonElement>(null);
    const [operationCode, setOperationCode] = useState('');
    const [accepted, setAccepted] = useState(false);
    const [paymentQuote, setPaymentQuote] = useState<ClassPaymentQuote | null>(null);
    const mutationId = useRef(requestId());

    useEffect(() => {
        if (step !== 'form' || name || !/^\d{8}$/.test(dni)) return;
        if (phone ? !/^(51)?9\d{8}$/.test(phone.replace(/\D/g, '')) : !auth.currentUser?.phoneNumber) return;
        let active = true;
        const timer = window.setTimeout(async () => {
            try {
                const result = await reservationCall<{ matched: false } | { matched: true; name: string; phone: string }>('lookupPersonalTrainingMember', { dni, phone });
                if (active && result.matched) {
                    setPhone(result.phone);
                    setLookupName(result.name);
                    setName(result.name);
                }
            } catch { /* A lookup must never block manual registration. */ }
        }, 300);
        return () => { active = false; window.clearTimeout(timer); };
    }, [step, dni, phone, name]);

    const clearIdentity = () => {
        if (lookupName || (profile && name === profile.name)) setName('');
        setLookupName('');
    };

    const loadSchedule = useCallback(async () => {
        const id = Symbol();
        refreshId.current = id;
        setLoading(true); setError('');
        void refreshReservations(data => reservationCall<PublicReceipt>('getPublicClassReservation', data)).then(result => {
            if (refreshId.current !== id) return;
            setUpcoming(result.upcoming); setReceiptError(result.failed);
        });
        try {
            const result = await reservationCall<PublicSchedule>('getPublicClassSchedule', { serviceType: 'personalized' });
            if (refreshId.current !== id) return;
            setNow(Date.now()); setSchedule(result);
            setSelectedDate('');
        } catch (cause) { if (refreshId.current === id) setError(reservationError(cause)); }
        finally { if (refreshId.current === id) setLoading(false); }
    }, []);

    useEffect(() => {
        if (step !== 'schedule') return;
        void loadSchedule();
        const refresh = () => { if (!document.hidden) void loadSchedule(); };
        const tick = window.setInterval(() => setNow(Date.now()), 30000);
        document.addEventListener('visibilitychange', refresh);
        return () => { refreshId.current = null; window.clearInterval(tick); document.removeEventListener('visibilitychange', refresh); };
    }, [loadSchedule, step]);
    const days = useMemo(() => schedule ? morningDays(schedule, now) : [], [schedule, now]);
    const selectedDay = days.find(day => day.date === selectedDate) || days.find(day => day.open) || days[0];
    const date = selectedDay?.date || '';
    useEffect(() => {
        activeDay.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [date, step]);

    const chooseSlot = async (classItem: PublicScheduleClass) => {
        if (selection?.classItem.id === classItem.id && selection.date === date && paymentQuote) {
            setStep('form'); setError(''); window.scrollTo({ top: 0, behavior: 'smooth' }); return;
        }
        if (!classItem.bookingOpen || classItem.availableSpots < 1 || busy) return;
        setBusy(true); setError('');
        try {
            const session = await reservationCall<PublicSession>('getPublicClassSession', { classId: classItem.id, date, serviceType: 'personalized' });
            // An unconsumed Yape quote temporarily holds a seat before it appears in bookings.
            let held: { spotNumber: number; quote: ClassPaymentQuote } | undefined;
            for (const seat of session.seats) {
                if (!session.bookingOpen || seat.status !== 'available' || seat.spotNumber > 5) continue;
                try {
                    const quote = await reservationCall<ClassPaymentQuote>('createClassPaymentQuote', { classId: classItem.id, date, spotNumber: seat.spotNumber });
                    held = { spotNumber: seat.spotNumber, quote };
                    break;
                } catch (cause) {
                    if ((cause as { code?: string })?.code !== 'functions/already-exists') throw cause;
                }
            }
            if (!held) throw new Error('Todos los cupos están reservados o en proceso de pago. Elige otro turno o vuelve a intentarlo en unos minutos.');
            setSelection({ date, classItem, session, spotNumber: held.spotNumber });
            setPaymentQuote(held.quote);
            setOperationCode('');
            setAccepted(false);
            mutationId.current = requestId();
            setStep('form');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (cause) { void loadSchedule(); setError(reservationError(cause)); }
        finally { setBusy(false); }
    };

    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!selection || !paymentQuote || !accepted || busy) return;
        if (!/^\d{8}$/.test(dni)) return setError('Ingresa un DNI válido de 8 dígitos.');
        if (!/^(?:\+?51[ -]?)?9[0-9 -]{8,12}$/.test(phone)) return setError('Ingresa un WhatsApp peruano válido.');
        setBusy(true); setError('');
        try {
            const result = await reservationCall<ReservationResult>('createPublicClassReservation', {
                classId: selection.classItem.id, date: selection.date, spotNumber: selection.spotNumber,
                name: name.trim(), dni, phone: phone.trim(), objective,
                paymentMethod: 'Yape', operationCode: operationCode.trim(),
                quoteId: paymentQuote.quoteId, quoteToken: paymentQuote.quoteToken,
                serviceType: 'personalized', requestId: mutationId.current,
            });
            setSelection((current) => current ? { ...current, spotNumber: result.spotNumber } : current);
            setReservation(result);
            saveReservation(result, remember ? { name: name.trim(), dni, phone: phone.trim(), objective } : null);
            setStep('success');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (cause) { setError(reservationError(cause)); }
        finally { setBusy(false); }
    };

    const notifyCollector = (reservation: ReservationResult | null) => {
        if (!reservation?.verifierToken || !reservation.whatsappPhone || !reservation.notification) return;
        const details = reservation.notification;
        const verificationUrl = `${window.location.origin}/confirmar-pago/${encodeURIComponent(reservation.bookingId)}?token=${encodeURIComponent(reservation.verifierToken)}`;
        const message = [
            '🟡 Pago de entrenamiento por verificar',
            `Cliente: ${details.memberName}`,
            `${details.className} — ${details.date} — ${details.time}`,
            `Cupo ${details.spotNumber}/5 — Yape S/ ${Number(details.amount).toFixed(2)}`,
            `Operación: ${details.operationCode}`,
            '',
            'Revisa tu Yape antes de confirmar:',
            verificationUrl,
        ].join('\n');
        const phoneDigits = reservation.whatsappPhone.replace(/\D/g, '');
        window.open(`https://wa.me/${phoneDigits}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
    };

    const cancelReservation = async (reservation: ReservationResult | null) => {
        if (!reservation || busy || !window.confirm('¿Cancelar esta reserva y liberar el cupo? La cancelación no devuelve el Yape automáticamente.')) return;
        setBusy(true); setError('');
        try {
            const { bookingId, accessToken } = reservation;
            await reservationCall('cancelPublicClassReservation', { bookingId, accessToken });
            forgetReservation(reservation);
            setUpcoming(previous => previous.filter(item => item.bookingId !== bookingId));
            setReservation(null); setSelection(null); setPaymentQuote(null); setStep('schedule');
            if (step === 'schedule') await loadSchedule();
        } catch (cause) { setError(reservationError(cause)); }
        finally { setBusy(false); }
    };

    if (loading && !schedule) return <main className="grid min-h-screen place-items-center bg-[#090b0a] text-neutral-300"><div role="status" className="flex items-center gap-3 text-sm"><Loader2 className="h-5 w-5 animate-spin text-emerald-400" />Buscando horarios disponibles…</div></main>;

    if (step === 'success' && selection) return <main lang="es" className="min-h-screen bg-[#090b0a] px-4 py-8 text-white">
        <section className="mx-auto flex min-h-[calc(100dvh-4rem)] max-w-md flex-col justify-center">
            <div className="rounded-3xl border border-emerald-400/20 bg-[#111512] p-6 text-center shadow-2xl shadow-black/30">
                <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-emerald-400 text-neutral-950"><Check className="h-8 w-8" strokeWidth={3} /></div>
                <p className="mt-5 text-xs font-black uppercase tracking-[0.24em] text-amber-300">Pago por verificar</p>
                <h1 className="mt-2 text-3xl font-black tracking-tight">¡Solicitud recibida!</h1>
                <p className="mt-2 text-sm leading-6 text-neutral-400">{name.split(' ')[0]}, el cupo quedó separado mientras {reservation?.collectorName || 'el encargado'} verifica tu Yape.</p>
                <div className="mt-6 overflow-hidden rounded-2xl border border-white/10 bg-neutral-950 text-left">
                    <div className="border-b border-white/10 p-4"><p className="text-xs text-neutral-500">Fecha</p><p className="mt-1 font-bold capitalize">{fullDate(selection.date)}</p></div>
                    <div className="grid grid-cols-2 divide-x divide-white/10">
                        <div className="p-4"><p className="text-xs text-neutral-500">Hora</p><p className="mt-1 text-xl font-black tabular-nums">{formatClassTimeRange(selection.classItem.time, selection.classItem.duration)}</p></div>
                        <div className="p-4"><p className="text-xs text-neutral-500">Cupo</p><p className="mt-1 text-xl font-black tabular-nums">{selection.spotNumber}/5</p></div>
                    </div>
                    <div className="flex items-center justify-between border-t border-white/10 p-4"><span className="text-sm text-neutral-400">Precio por sesión</span><strong className="text-xl text-amber-300">S/8</strong></div>
                </div>
                <p className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3 text-xs leading-5 text-amber-100">El código de operación no confirma el pago automáticamente. El encargado debe comprobar que el abono llegó a su Yape.</p>
                {reservation?.verifierToken && reservation.whatsappPhone && reservation.notification && <button type="button" onClick={() => notifyCollector(reservation)} className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] text-sm font-black text-neutral-950 hover:bg-[#20bd5a]"><MessageCircle className="h-5 w-5" />Avisar mi pago por WhatsApp</button>}
                {error && <p role="alert" className="mt-4 rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200">{error}</p>}
                <button type="button" onClick={() => { setStep('schedule'); setSelection(null); setPaymentQuote(null); }} className="mt-4 h-12 w-full rounded-xl bg-emerald-500 text-sm font-black text-neutral-950 transition-colors hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300">Ver más horarios</button>
                <button type="button" disabled={busy || !reservation} onClick={() => void cancelReservation(reservation)} className="mt-2 h-10 w-full text-xs font-semibold text-rose-300 hover:text-rose-200 disabled:opacity-40">Cancelar y liberar mi cupo</button>
            </div>
        </section>
    </main>;

    if (step === 'form' && selection) {
        const occupied = 5 - selection.session.seats.filter((seat) => seat.status === 'available' && seat.spotNumber <= 5).length;
        return <main lang="es" className="min-h-screen bg-[#090b0a] text-white">
            <div className="mx-auto max-w-lg px-4 pb-8 pt-[max(1rem,env(safe-area-inset-top))]">
                <header className="flex items-center gap-3 py-2"><button type="button" onClick={() => { setStep('schedule'); setError(''); }} className="grid h-10 w-10 place-items-center rounded-full border border-white/10 text-neutral-300 hover:bg-white/5" aria-label="Volver a horarios"><ArrowLeft className="h-5 w-5" /></button><div><p className="text-[10px] font-black uppercase tracking-[0.22em] text-emerald-400">Entrenamiento personalizado</p><h1 className="text-lg font-black">Completa tu reserva</h1></div></header>
                <section className="mt-4 rounded-2xl border border-white/10 bg-[#121512] p-4">
                    <div className="flex items-start justify-between gap-4"><div><p className="text-sm font-bold capitalize">{fullDate(selection.date)}</p><p className="mt-1 text-3xl font-black tabular-nums">{formatClassTimeRange(selection.classItem.time, selection.classItem.duration)}</p></div><span className="rounded-lg bg-amber-300 px-3 py-2 text-sm font-black text-neutral-950">S/8</span></div>
                    <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-4"><div className="flex items-center gap-2 text-xs text-neutral-400"><CapacityMarks occupied={occupied} /><span>{occupied}/5 cupos</span></div><span className="text-xs font-bold text-emerald-300">Cupo {selection.spotNumber} disponible</span></div>
                </section>
                <form onSubmit={submit} className="mt-6 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-lg font-bold">Tus datos</h2>
                        <button type="button" className="py-2 text-xs font-bold text-emerald-300" onClick={() => {
                            setName(''); setPhone(''); setDni(''); setLookupName(''); setObjective(objectives[0].value);
                            setAccepted(false); setOperationCode(''); setError('');
                        }}>Reservar para otra persona</button>
                    </div>
                    <p className="text-xs leading-5 text-neutral-400">Si eres alumno, ingresa tu DNI y el WhatsApp registrado para completar tu nombre. Si vienes por primera vez, escribe tus datos y continúa.</p>
                    <label className="block text-sm font-semibold text-neutral-300">DNI<input required inputMode="numeric" pattern="[0-9]{8}" minLength={8} maxLength={8} value={dni} onChange={(event) => { clearIdentity(); setDni(event.target.value.replace(/\D/g, '').slice(0, 8)); }} placeholder="8 dígitos" className={fieldClass} /></label>
                    <label className="block text-sm font-semibold text-neutral-300">WhatsApp<input required inputMode="tel" autoComplete="tel" value={phone} onChange={(event) => { clearIdentity(); setPhone(event.target.value); }} placeholder="987 654 321" className={fieldClass} /></label>
                    <label className="block text-sm font-semibold text-neutral-300">Nombre completo<input required minLength={2} maxLength={100} autoComplete="name" value={name} onChange={(event) => { setLookupName(''); setName(event.target.value); }} placeholder="Tu nombre y apellidos" className={fieldClass} /></label>
                    {lookupName && <p role="status" className="text-xs text-emerald-300">Datos completados. Puedes editarlos.</p>}
                    <fieldset><legend className="text-sm font-semibold text-neutral-300">Tu objetivo principal</legend><div className="mt-2 grid grid-cols-2 gap-2">{objectives.map(({ value, icon: Icon }) => <button key={value} type="button" aria-pressed={objective === value} onClick={() => setObjective(value)} className={`min-h-24 rounded-xl border p-3 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-400 ${objective === value ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200' : 'border-white/10 bg-neutral-900 text-neutral-400 hover:border-white/20'}`}><Icon className="h-5 w-5" /><span className="mt-3 block text-xs font-bold leading-4">{value}</span></button>)}</div></fieldset>
                    <label className="flex items-center gap-2 text-xs text-neutral-300"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} className="h-4 w-4 accent-emerald-400" />Recordar mis datos y objetivo en este navegador</label>
                    {paymentQuote && <YapePayment quote={paymentQuote} />}
                    <label className="relative block text-sm font-semibold text-neutral-300">Código de operación de Yape<Hash className="pointer-events-none absolute left-3 top-11 h-4 w-4 text-neutral-500" /><input required minLength={4} maxLength={40} pattern="[A-Za-z0-9\-]+" autoCapitalize="characters" autoComplete="off" value={operationCode} onChange={(event) => setOperationCode(event.target.value)} placeholder="Ej. 12345678" className={`${fieldClass} pl-10`} /></label>
                    {error && <p role="alert" className="rounded-xl border border-rose-400/20 bg-rose-400/10 px-4 py-3 text-sm text-rose-200">{error}</p>}
                    <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-white/[0.035] p-3 text-xs leading-5 text-neutral-400"><input type="checkbox" required checked={accepted} onChange={(event) => setAccepted(event.target.checked)} className="mt-0.5 h-4 w-4 accent-emerald-500" /><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /><span>Autorizo usar mis datos para gestionar la reserva y entiendo que el encargado verificará el pago antes de confirmarlo.</span></label>
                    <button disabled={busy || !paymentQuote || !accepted} className="flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 text-base font-black text-neutral-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50">{busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Check className="h-5 w-5" />}Enviar pago y reservar</button>
                </form>
            </div>
        </main>;
    }

    return <main lang="es" className="min-h-screen bg-[#090b0a] text-white">
        <div className="mx-auto max-w-lg pb-10">
            <header className="relative overflow-hidden border-b border-white/10 bg-[#111512] px-4 pb-6 pt-[max(1rem,env(safe-area-inset-top))]">
                <div className="absolute -right-16 -top-16 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl" />
                <div className="relative flex items-center justify-between">
                    <span className="text-xs font-black tracking-[0.24em] text-emerald-400">MEGAGYM</span>
                    <button type="button" onClick={() => void loadSchedule()} aria-label="Actualizar horarios" className="grid h-10 w-10 place-items-center rounded-full border border-white/10 text-neutral-400 hover:bg-white/5">
                        <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                    </button>
                </div>
                <div className="relative mt-6"><div className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-emerald-400 text-neutral-950"><Dumbbell className="h-6 w-6" /></div><h1 className="max-w-sm text-3xl font-black leading-9 tracking-tight">Entrenamiento<br /><span className="text-emerald-400">Personalizado</span></h1><p className="mt-3 max-w-md text-sm leading-6 text-neutral-400">Sesiones de mañana para alumnos de MegaGym y clientes externos. No necesitas membresía.</p></div>
                <div className="relative mt-5 grid grid-cols-3 divide-x divide-white/10 rounded-xl border border-white/10 bg-black/20 py-3 text-center"><div><UsersRound className="mx-auto h-4 w-4 text-emerald-400" /><p className="mt-1 text-[10px] text-neutral-400">Máx. 5</p></div><div><Clock3 className="mx-auto h-4 w-4 text-emerald-400" /><p className="mt-1 text-[10px] text-neutral-400">60 min</p></div><div><span className="block text-sm font-black text-amber-300">S/8</span><p className="mt-0.5 text-[10px] text-neutral-400">por sesión</p></div></div>
            </header>

            {receiptError && <p role="alert" className="mx-4 mt-4 text-sm text-amber-200">No se pudo consultar alguna de tus reservas. Actualiza antes de volver a pagar.</p>}
            {upcoming.filter(item => sessionStart(item.date, item.time) > now).map((item, index) => {
                const paid = item.status === 'confirmed' && item.paymentStatus === 'paid';
                return <section key={item.bookingId} className="mx-4 mt-4 rounded-2xl border border-emerald-400/25 bg-[#111b16] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="font-black">{index === 0 ? 'Tu próxima reserva' : 'Otra reserva'}</h2>
                        <span className={`rounded-md px-2 py-1 text-xs font-bold ${paid ? 'bg-emerald-300/10 text-emerald-200' : 'bg-amber-300/10 text-amber-200'}`}>{paid ? 'Confirmada' : 'Pago por verificar'}</span>
                    </div>
                    <p className="mt-3 text-sm capitalize text-neutral-300">{fullDate(item.date)}</p>
                    <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-lg font-bold tabular-nums">{formatClassTimeRange(item.time.padStart(5, '0'))}</p><span className="text-sm">Cupo {item.spotNumber}/5</span></div>
                    {item.notification?.memberName && <p className="mt-1 text-sm text-neutral-300">{item.notification.memberName}</p>}
                    {!paid && item.notification && item.whatsappPhone && item.verifierToken && <button type="button" onClick={() => notifyCollector(item)} className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-400 text-sm font-bold text-neutral-950"><MessageCircle className="h-5 w-5" />Avisar mi pago por WhatsApp</button>}
                    <button type="button" disabled={busy || loading} onClick={() => void cancelReservation(item)} className="mt-2 min-h-11 w-full text-sm font-semibold text-rose-300 disabled:opacity-50">Cancelar y liberar mi cupo</button>
                </section>;
            })}

            <section className="px-4 pt-6">
                <div className="flex items-end justify-between"><div><p className="text-[10px] font-black uppercase tracking-[0.2em] text-emerald-400">Reserva tu sesión</p><h2 className="mt-1 text-xl font-black">Selecciona tu día</h2></div><CalendarDays className="h-5 w-5 text-neutral-600" /></div>
                <nav aria-label="Días disponibles" className="-mx-4 mt-4 overflow-x-auto px-4 pb-2 [scrollbar-width:none]">
                    <div className="flex min-w-max gap-2">{days.map(day => {
                        const active = day.date === date;
                        return <button key={day.date} ref={active ? activeDay : undefined} type="button" disabled={busy} onClick={() => { setSelectedDate(day.date); setError(''); }} aria-pressed={active}
                            className={`flex h-24 w-20 flex-col items-center justify-center rounded-xl border transition-colors focus-visible:ring-2 focus-visible:ring-emerald-300 ${active ? 'border-emerald-400 bg-emerald-400 text-neutral-950' : 'border-white/10 bg-neutral-900 text-neutral-300'}`}>
                            <span className="text-xs font-bold uppercase">{dayName(day.date)}</span>
                            <span className="mt-1 text-lg font-black tabular-nums">{day.date.slice(-2)} <span className="text-xs">{limaDate(day.date).toLocaleDateString('es-PE', { month: 'short', timeZone: 'America/Lima' }).replace('.', '')}</span></span>
                            <span className={`mt-1 text-[11px] font-semibold ${!active && day.open ? 'text-emerald-300' : ''}`}>{countLabel(day.open)}</span>
                        </button>;
                    })}</div>
                </nav>
                <div className="mt-5 flex items-end justify-between"><h2 className="text-lg font-black">Turno mañana</h2><span className="text-xs text-neutral-400">{countLabel(selectedDay?.open || 0)}</span></div>
                {error && <div role="alert" className="mt-4 rounded-xl border border-rose-400/20 bg-rose-400/10 p-3 text-sm text-rose-200">{error}</div>}
                <div className="mt-3 space-y-2.5">{selectedDay?.classes.map((classItem) => {
                    const occupied = Math.max(0, 5 - classItem.availableSpots);
                    const full = classItem.availableSpots === 0 || !classItem.bookingOpen;
                    const last = classItem.availableSpots === 1 && classItem.bookingOpen;
                    return <button key={classItem.id} type="button" disabled={full || busy} onClick={() => void chooseSlot(classItem)} className={`flex min-h-[5.1rem] w-full items-center gap-3 rounded-2xl border px-4 text-left transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-300 ${full ? 'cursor-not-allowed border-white/5 bg-neutral-900/45 opacity-65' : last ? 'border-amber-300/35 bg-amber-300/[0.055] hover:bg-amber-300/10' : 'border-white/10 bg-neutral-900 hover:border-emerald-400/35 hover:bg-emerald-400/[0.045]'}`}><div className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${full ? 'bg-white/5 text-neutral-600' : 'bg-emerald-400/10 text-emerald-400'}`}><Clock3 className="h-5 w-5" /></div><div className="min-w-0 flex-1"><p className="text-sm font-black tabular-nums text-white">{formatClassTimeRange(classItem.time, classItem.duration)}</p><div className="mt-1 flex items-center gap-2"><CapacityMarks occupied={occupied} /><span className="text-[11px] text-neutral-500">{occupied}/5 cupos</span></div></div><div className="text-right"><span className={`inline-flex rounded-md px-2 py-1 text-[9px] font-black uppercase tracking-wide ${full ? 'bg-rose-400/10 text-rose-300' : last ? 'bg-amber-300/15 text-amber-200' : 'bg-emerald-400/10 text-emerald-300'}`}>{full ? classItem.availableSpots ? 'Cerrado' : 'Completo' : last ? 'Último cupo' : 'Disponible'}</span>{!full && <ChevronRight className="ml-auto mt-2 h-4 w-4 text-neutral-600" />}</div></button>;
                })}</div>
                {!loading && !selectedDay?.open && <div className="mt-4 rounded-2xl border border-white/10 bg-neutral-900 p-5 text-center">
                    <p className="font-bold">{days.some(day => day.open) ? 'No quedan turnos para este día' : 'No hay turnos disponibles por ahora'}</p>
                    <a href={scheduleChat(schedule?.whatsappPhone)} target="_blank" rel="noopener noreferrer" className="mt-4 flex min-h-12 items-center justify-center gap-2 rounded-xl bg-emerald-400 text-sm font-bold text-neutral-950"><MessageCircle className="h-5 w-5" />Consultar por WhatsApp</a>
                    <button type="button" onClick={() => void loadSchedule()} className="mt-2 inline-flex h-10 items-center gap-2 px-4 text-xs font-bold"><RefreshCw className="h-3.5 w-3.5" />Actualizar</button>
                </div>}
                <div className="mt-7 flex items-start gap-3 rounded-2xl border border-white/10 bg-neutral-900/60 p-4"><MessageCircle className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" /><div><p className="text-sm font-bold">Entrena con atención real</p><p className="mt-1 text-xs leading-5 text-neutral-500">Rutinas según tu objetivo, corrección técnica y seguimiento de tu progreso.</p></div></div>
            </section>
        </div>
    </main>;
}
