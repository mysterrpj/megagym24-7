import { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query } from 'firebase/firestore';
import { addDays, format, parseISO, startOfDay, startOfWeek } from 'date-fns';
import { es } from 'date-fns/locale';
import { CalendarClock, ChevronLeft, ChevronRight, Copy, Dumbbell, ExternalLink, Plus, UsersRound } from 'lucide-react';
import { db } from '@/lib/firebase';
import { formatClassTimeRange } from '@/lib/classReservations';
import { Button } from '@/components/ui/button';
import { ClassAdminDialog, type AdminClass } from '@/components/classes/ClassAdminDialog';
import { ClassReservationDialog, type ReservationBooking, type ReservationMember } from '@/components/classes/ClassReservationDialog';
import { ClassPaymentSettingsCard } from '@/components/classes/ClassPaymentSettingsCard';

interface PersonalizedClass extends AdminClass { serviceType: 'personalized' }
const weekdayIndex = (date: Date) => (date.getDay() + 6) % 7;
const activeBooking = (booking: ReservationBooking) => !['cancelled', 'canceled'].includes(booking.status || 'confirmed');

function normalize(raw: Record<string, any>, id: string): PersonalizedClass {
    const legacyDay = Number(raw.day ?? 1);
    const day = Number(raw.dayIndex ?? raw.weekday ?? (legacyDay >= 1 && legacyDay <= 7 ? legacyDay - 1 : legacyDay));
    return {
        id, name: raw.name || 'Entrenamiento personalizado', instructor: raw.instructor || 'Por definir',
        day: Math.min(6, Math.max(0, Number.isFinite(day) ? day : 0)), time: String(raw.time || '07:00').replace(/^(\d):/, '0$1:'),
        duration: Number(raw.duration) || 60, capacity: 5, price: 8, status: raw.status || 'active',
        publicBookingEnabled: raw.publicBookingEnabled === true, paymentInstructions: raw.paymentInstructions || '', serviceType: 'personalized',
    };
}

export function PersonalTrainingPage() {
    const today = useMemo(() => startOfDay(new Date()), []);
    const [week, setWeek] = useState(today);
    const [selectedDate, setSelectedDate] = useState(format(today, 'yyyy-MM-dd'));
    const [classes, setClasses] = useState<PersonalizedClass[]>([]);
    const [bookings, setBookings] = useState<ReservationBooking[]>([]);
    const [members, setMembers] = useState<ReservationMember[]>([]);
    const [loaded, setLoaded] = useState({ classes: false, bookings: false, members: false });
    const [error, setError] = useState('');
    const [editing, setEditing] = useState<PersonalizedClass | null>(null);
    const [editingDate, setEditingDate] = useState('');
    const [showReservations, setShowReservations] = useState(false);
    const [creating, setCreating] = useState(false);
    const [copyStatus, setCopyStatus] = useState('');

    useEffect(() => {
        const fail = () => setError('No se pudieron cargar los horarios y reservas. Revisa tu conexión y permisos.');
        const stopClasses = onSnapshot(query(collection(db, 'classes')), (snapshot) => {
            setClasses(snapshot.docs.filter((item) => item.data().serviceType === 'personalized').map((item) => normalize(item.data(), item.id)));
            setLoaded((old) => ({ ...old, classes: true })); setError('');
        }, fail);
        const stopBookings = onSnapshot(query(collection(db, 'bookings')), (snapshot) => {
            setBookings(snapshot.docs.map((item) => ({ ...item.data(), id: item.id } as ReservationBooking)));
            setLoaded((old) => ({ ...old, bookings: true }));
        }, fail);
        const stopMembers = onSnapshot(query(collection(db, 'members')), (snapshot) => {
            setMembers(snapshot.docs.map((item) => ({ id: item.id, name: item.data().name || 'Sin nombre', phone: item.data().phone || '' })));
            setLoaded((old) => ({ ...old, members: true }));
        }, fail);
        return () => { stopClasses(); stopBookings(); stopMembers(); };
    }, []);

    const start = startOfWeek(week, { weekStartsOn: 1 });
    const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDays(start, index)), [start.getTime()]);
    const activeClasses = classes.filter((item) => item.status === 'active').sort((a, b) => a.time.localeCompare(b.time));
    const selected = parseISO(selectedDate);
    const selectedClasses = activeClasses.filter((item) => item.day === weekdayIndex(selected));
    const classIds = new Set(classes.map((item) => item.id));
    const personalizedBookings = bookings.filter((booking) => classIds.has(booking.classId) && activeBooking(booking));
    const bookingsFor = (classId: string, date: string) => personalizedBookings.filter((booking) => booking.classId === classId && booking.date === date);
    const weekOccurrences = days.flatMap((day) => activeClasses.filter((item) => item.day === weekdayIndex(day)).map((item) => ({ item, date: format(day, 'yyyy-MM-dd') })));
    const weekBookingItems = weekOccurrences.flatMap((occurrence) => bookingsFor(occurrence.item.id, occurrence.date));
    const weekBookings = weekBookingItems.length;
    const pending = weekBookingItems.filter((booking) => booking.paymentStatus === 'pending' || !booking.paymentStatus).length;
    const ready = loaded.classes && loaded.bookings && loaded.members;
    const publicUrl = `${window.location.origin}/entrenamiento-personalizado`;

    const open = (item: PersonalizedClass, date = selectedDate) => { setEditing(item); setEditingDate(date); setShowReservations(false); };
    const copyLink = async () => {
        try { await navigator.clipboard.writeText(publicUrl); setCopyStatus('Enlace copiado'); }
        catch { setCopyStatus('No se pudo copiar; abre el enlace y cópialo desde el navegador.'); }
    };
    const shiftWeek = (direction: -1 | 1) => {
        setWeek((current) => addDays(current, direction * 7));
        setSelectedDate((current) => format(addDays(parseISO(current), direction * 7), 'yyyy-MM-dd'));
    };

    return <div className="space-y-5 text-white">
        <header className="flex flex-wrap items-start justify-between gap-3">
            <div><div className="flex items-center gap-2"><div className="grid h-9 w-9 place-items-center rounded-lg bg-emerald-500/15 text-emerald-400"><Dumbbell className="h-5 w-5" /></div><div><h1 className="text-xl font-bold tracking-tight sm:text-2xl">Entrenamiento personalizado</h1><p className="text-xs text-neutral-500 sm:text-sm">Horarios independientes · 5 cupos · S/8 por sesión</p></div></div></div>
            <Button disabled={!ready} onClick={() => setCreating(true)} className="h-10 bg-emerald-600 font-semibold hover:bg-emerald-500"><Plus className="mr-1.5 h-4 w-4" />Nuevo horario</Button>
        </header>

        <ClassPaymentSettingsCard serviceType="personalized" />

        <section className="flex flex-col gap-3 rounded-xl border border-emerald-400/15 bg-emerald-400/[0.045] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div><p className="text-sm font-semibold text-emerald-200">Enlace público de reservas</p><p className="mt-1 truncate text-xs text-neutral-500">{publicUrl}</p>{copyStatus && <p role="status" className="mt-1 text-xs text-emerald-400">{copyStatus}</p>}</div>
            <div className="flex gap-2"><Button variant="outline" onClick={() => void copyLink()} className="border-white/10 bg-transparent text-neutral-200"><Copy className="mr-1.5 h-4 w-4" />Copiar</Button><a href={publicUrl} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center rounded-md bg-emerald-500 px-4 text-sm font-semibold text-neutral-950"><ExternalLink className="mr-1.5 h-4 w-4" />Abrir</a></div>
        </section>

        {error && <p role="alert" className="rounded-lg border border-rose-400/20 bg-rose-400/10 p-4 text-sm text-rose-200">{error}</p>}
        {!ready && !error && <p role="status" className="text-sm text-neutral-400">Cargando entrenamiento personalizado…</p>}

        {ready && <>
            <div className="grid grid-cols-3 divide-x divide-white/[0.07] rounded-xl border border-white/10 bg-neutral-900 py-3">
                <div className="px-3"><p className="text-xs text-neutral-500">Horarios / semana</p><p className="mt-1 text-2xl font-bold tabular-nums">{weekOccurrences.length}</p></div>
                <div className="px-3"><p className="text-xs text-neutral-500">Reservas / semana</p><p className="mt-1 text-2xl font-bold tabular-nums">{weekBookings}</p></div>
                <div className="px-3"><p className="text-xs text-neutral-500">Pagos pendientes</p><p className={`mt-1 text-2xl font-bold tabular-nums ${pending ? 'text-amber-300' : 'text-white'}`}>{pending}</p></div>
            </div>

            <section className="overflow-hidden rounded-xl border border-white/10 bg-neutral-900">
                <div className="flex items-center justify-between border-b border-white/[0.08] p-3">
                    <button type="button" onClick={() => shiftWeek(-1)} className="grid h-9 w-9 place-items-center rounded-lg text-neutral-400 hover:bg-white/5" aria-label="Semana anterior"><ChevronLeft className="h-5 w-5" /></button>
                    <div className="text-center"><p className="text-xs font-semibold capitalize text-neutral-300">{format(days[0], 'd MMM', { locale: es })} – {format(days[6], 'd MMM yyyy', { locale: es })}</p><button type="button" onClick={() => { setWeek(today); setSelectedDate(format(today, 'yyyy-MM-dd')); }} className="mt-1 text-[10px] font-bold uppercase tracking-wide text-emerald-400">Ir a hoy</button></div>
                    <button type="button" onClick={() => shiftWeek(1)} className="grid h-9 w-9 place-items-center rounded-lg text-neutral-400 hover:bg-white/5" aria-label="Semana siguiente"><ChevronRight className="h-5 w-5" /></button>
                </div>
                <div className="overflow-x-auto p-3 [scrollbar-width:none]"><div className="flex min-w-max gap-2">{days.map((day) => { const date = format(day, 'yyyy-MM-dd'); const active = date === selectedDate; const count = activeClasses.filter((item) => item.day === weekdayIndex(day)).length; return <button key={date} type="button" onClick={() => setSelectedDate(date)} className={`w-16 rounded-xl border py-2.5 text-center ${active ? 'border-emerald-400 bg-emerald-400 text-neutral-950' : 'border-white/10 bg-neutral-950 text-neutral-400'}`}><span className="block text-[9px] font-bold uppercase">{format(day, 'EEE', { locale: es })}</span><strong className="mt-0.5 block text-lg tabular-nums">{format(day, 'd')}</strong><span className="block text-[9px]">{count} turno{count !== 1 ? 's' : ''}</span></button>; })}</div></div>

                <div className="border-t border-white/[0.08]">
                    {selectedClasses.length === 0 ? <div className="grid min-h-44 place-items-center p-6 text-center"><div><CalendarClock className="mx-auto h-7 w-7 text-neutral-700" /><p className="mt-2 text-sm font-semibold text-neutral-300">Sin horarios este día</p><p className="mt-1 text-xs text-neutral-600">Crea un turno recurrente para este día de la semana.</p></div></div> : selectedClasses.map((item) => {
                        const occurrence = bookingsFor(item.id, selectedDate); const occupied = occurrence.length; const full = occupied >= 5; const last = occupied === 4;
                        return <button key={item.id} type="button" onClick={() => open(item)} className="grid min-h-24 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b border-white/[0.07] px-4 py-3 text-left last:border-b-0 hover:bg-white/[0.025]">
                            <div className={`grid h-11 w-11 place-items-center rounded-xl ${full ? 'bg-rose-400/10 text-rose-300' : last ? 'bg-amber-300/10 text-amber-200' : 'bg-emerald-400/10 text-emerald-300'}`}><UsersRound className="h-5 w-5" /></div>
                            <div className="min-w-0"><p className="truncate font-semibold">{item.name}</p><p className="mt-1 text-xs text-neutral-500">{formatClassTimeRange(item.time, item.duration)} · {item.instructor}</p><p className={`mt-1 text-[10px] font-semibold ${full ? 'text-rose-300' : last ? 'text-amber-300' : 'text-emerald-300'}`}>{full ? 'Completo' : last ? 'Último cupo' : `${5 - occupied} cupos disponibles`}</p></div>
                            <div className="text-right"><p className="text-lg font-bold tabular-nums">{occupied}<span className="text-sm text-neutral-600">/5</span></p><p className="text-[9px] text-neutral-600">reservas</p></div>
                        </button>;
                    })}
                </div>
            </section>
        </>}

        {editing && editingDate && (showReservations
            ? <ClassReservationDialog classItem={editing} occurrenceDate={editingDate} bookings={bookingsFor(editing.id, editingDate)} members={members} backLabel="← Datos del horario" onClose={() => setShowReservations(false)} />
            : <ClassAdminDialog classItem={editing} occurrenceDate={editingDate} serviceType="personalized" onReservations={() => setShowReservations(true)} onClose={() => { setEditing(null); setEditingDate(''); }} />)}
        {creating && <ClassAdminDialog serviceType="personalized" onClose={() => setCreating(false)} />}
    </div>;
}
