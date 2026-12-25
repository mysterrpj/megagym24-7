import { useState, useRef, useEffect } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Search, UserPlus, Mail, Phone, MoreHorizontal, ChevronLeft, ChevronRight, X, CreditCard, Edit, Trash, Loader2, Banknote, Dumbbell, ExternalLink, ToggleLeft, ToggleRight, AlertTriangle, CheckCircle2, Receipt } from 'lucide-react';
import { cn } from '@/lib/utils';
import { httpsCallable } from 'firebase/functions';
import { functions, db } from '@/lib/firebase';
import { collection, onSnapshot, query, orderBy, where, updateDoc, doc, deleteDoc, getDoc, getDocs, serverTimestamp, arrayUnion, writeBatch } from 'firebase/firestore';
import { formatPaymentReceipt, type ReceiptSnapshot } from '../../../functions/src/utils/paymentReceipt';
import { notifySavedPaymentVoucher, sendDashboardWhatsAppMessage } from '@/lib/dashboardWhatsApp';
import { buildManualReminder } from '../../../functions/src/utils/dashboardMessages';

// Type definitions
interface Member {
    id: string;
    name: string;
    dni: string;
    email: string;
    phone: string;
    plan: string;
    joinDate: string;
    membershipStartDate?: string;
    membershipStartDateInput?: string;
    status: 'active' | 'overdue' | 'inactive';
    avatarColor: string;
    amountPaid?: number;
    planPrice?: number;
    debt?: number;
    futureDebt?: number;
    futureDebtStartDate?: string;
    futureDebtPlan?: string;
    futureDebtPlanPrice?: number;
    expirationDate?: string;
    rawJoinDate?: any;
    expirationDateObj?: Date;
    membershipHistory?: MembershipPeriod[];
    adminNotes?: string;
    diet?: string;
}

interface MembershipPaymentRecord {
    paymentGroupId?: string;
    paymentId?: string;
    membershipPeriodId?: string;
    orderId?: string;
    chargeId?: string;
    receiptSnapshot?: ReceiptSnapshot;
    amount: number;
    method: string;
    date: string;
    type: string;
}

interface MembershipPeriod {
    id: string;
    plan: string;
    startDate: string;
    endDate: string;
    planPrice: number;
    amountPaid: number;
    debt: number;
    status: 'active' | 'closed' | 'future';
    payments: MembershipPaymentRecord[];
    createdAt: string;
}

interface RegistrationVoucher {
    deliveryMessage?: string;
    receiptSnapshot: ReceiptSnapshot;
    memberName: string;
    phone: string;
    plan: string;
    amount: number;
    method: string;
    date: Date;
    invoice: string;
    debt: number;
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
    efectivo: 'Efectivo',
    transferencia: 'Transferencia',
    yape: 'Yape / Plin'
};

const PLAN_OPTIONS = [
    { name: 'Plan Interdiario', price: 50, days: 30 },
    { name: 'Plan Mensual', price: 70, days: 30 },
    { name: 'Plan Bimestral', price: 120, days: 60 },
    { name: 'Plan Trimestral', price: 150, days: 90 },
];

const formatLocalDateInput = (date: Date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const parseLocalDateInput = (value?: string) => {
    if (!value) return null;
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return null;
    const date = new Date(year, month - 1, day);
    return isNaN(date.getTime()) ? null : date;
};

const normalizePlanName = (planName?: string) => {
    const normalized = String(planName || '').trim().toLowerCase();
    if (normalized.includes('interdiario')) return 'Plan Interdiario';
    if (normalized.includes('trimestral') || normalized.includes('3 meses') || normalized.includes('3 mes')) return 'Plan Trimestral';
    if (normalized.includes('bimestral') || normalized.includes('2 meses') || normalized.includes('2 mes')) return 'Plan Bimestral';
    if (normalized.includes('mensual') || normalized.includes('1 mes')) return 'Plan Mensual';
    return 'Plan Mensual';
};

const getPlanOption = (planName: string) => PLAN_OPTIONS.find(plan => plan.name === normalizePlanName(planName));

const getPlanPrice = (planName: string, fallback = 70) => getPlanOption(planName)?.price ?? fallback;

const getPlanDays = (planName: string) => getPlanOption(planName)?.days ?? 30;

const normalizeDni = (value?: string) => String(value || '').replace(/\D/g, '');

const normalizePhone = (value?: string) => {
    let digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('51')) digits = digits.slice(2);
    return digits;
};

const getWhatsAppNumber = (value?: string) => {
    const digits = String(value || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('51') && digits.length === 11) return digits;
    return digits.length === 9 ? `51${digits}` : digits;
};

const getMemberFinancials = (member: Member) => {
    const planPrice = Math.max(0, Number(member.planPrice) || 0);
    const amountPaid = Math.max(0, Number(member.amountPaid) || 0);
    const storedDebt = Math.max(0, Number(member.debt) || 0);
    const calculatedDebt = Math.max(0, planPrice - amountPaid);
    const futureDebt = Math.max(0, Number(member.futureDebt) || 0);
    // Some future renewals already project their plan/paid fields onto the member.
    // In that case the calculated balance is this same futureDebt, not another debt.
    const displayedPlanIsFuture = futureDebt > 0 && Boolean(member.futureDebtStartDate)
        && member.membershipStartDateInput === member.futureDebtStartDate
        && member.plan === member.futureDebtPlan;
    const currentDebt = displayedPlanIsFuture ? storedDebt : Math.max(storedDebt, calculatedDebt);

    return {
        planPrice,
        amountPaid,
        currentDebt,
        futureDebt,
        totalDebt: currentDebt + futureDebt
    };
};

function WhatsAppIcon({ className = '' }: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
            <path d="M12.04 2a9.84 9.84 0 0 0-8.45 14.88L2.05 22l5.25-1.5A9.93 9.93 0 1 0 12.04 2Zm0 17.98a8.1 8.1 0 0 1-4.13-1.13l-.3-.18-3.11.89.91-3.03-.2-.31a8.06 8.06 0 1 1 6.83 3.76Zm4.43-6.04c-.24-.12-1.44-.71-1.66-.79-.22-.08-.38-.12-.54.12-.16.24-.62.79-.76.95-.14.16-.28.18-.52.06-.24-.12-1.02-.38-1.95-1.2a7.3 7.3 0 0 1-1.35-1.68c-.14-.24-.01-.37.11-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.54-1.3-.74-1.78-.2-.47-.4-.4-.54-.41h-.46c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2s.86 2.32.98 2.48c.12.16 1.7 2.59 4.11 3.63.57.25 1.02.4 1.37.51.58.18 1.1.16 1.51.1.46-.07 1.44-.59 1.64-1.16.2-.57.2-1.06.14-1.16-.06-.1-.22-.16-.46-.28Z" />
        </svg>
    );
}

const formatRegistrationVoucher = (voucher: RegistrationVoucher) => formatPaymentReceipt(voucher.receiptSnapshot);

const findDuplicateIdentity = <T extends { id: string; dni?: string; phone?: string }>(
    records: T[],
    dni?: string,
    phone?: string,
    excludedId?: string
) => {
    const normalizedDni = normalizeDni(dni);
    const normalizedPhone = normalizePhone(phone);

    return records.find((record) => {
        if (record.id === excludedId) return false;
        const sameDni = normalizedDni.length === 8 && normalizeDni(record.dni) === normalizedDni;
        const samePhone = normalizedPhone.length >= 7 && normalizePhone(record.phone) === normalizedPhone;
        return sameDni || samePhone;
    });
};

const normalizeMembershipHistory = (history: any): MembershipPeriod[] => {
    return Array.isArray(history) ? history.map((item) => ({
        id: String(item.id || `${item.startDate || 'inicio'}_${item.endDate || 'fin'}`),
        plan: String(item.plan || 'Membresía'),
        startDate: String(item.startDate || ''),
        endDate: String(item.endDate || ''),
        planPrice: Number(item.planPrice) || 0,
        amountPaid: Number(item.amountPaid) || 0,
        debt: Math.max(0, Number(item.debt) || 0),
        status: (item.status === 'closed' || item.status === 'future') ? item.status : 'active',
        payments: Array.isArray(item.payments) ? item.payments.filter((payment: any) => Number(payment?.amount) > 0).map((payment: any) => ({
            amount: Number(payment.amount) || 0,
            method: String(payment.method || 'Efectivo'),
            date: String(payment.date || ''),
            type: String(payment.type || 'payment'),
            ...(payment.paymentId ? { paymentId: payment.paymentId } : {}),
            ...(payment.membershipPeriodId ? { membershipPeriodId: payment.membershipPeriodId } : {}),
            ...(payment.orderId ? { orderId: payment.orderId } : {}),
            ...(payment.chargeId ? { chargeId: payment.chargeId } : {}),
            ...(payment.paymentGroupId ? { paymentGroupId: payment.paymentGroupId } : {}),
            ...(payment.receiptSnapshot ? { receiptSnapshot: payment.receiptSnapshot } : {})
        })) : [],
        createdAt: String(item.createdAt || item.startDate || '')
    })) : [];
};

const buildLegacyMembershipPeriod = (member: Member, debt: number): MembershipPeriod => {
    const planPrice = Number(member.planPrice) || getPlanPrice(member.plan);
    const amountPaid = Math.max(0, planPrice - debt);
    return {
        id: `legacy_${member.id}_${member.membershipStartDateInput || Date.now()}`,
        plan: member.plan || 'Membresía',
        startDate: member.membershipStartDateInput || '',
        endDate: member.expirationDateObj ? formatLocalDateInput(member.expirationDateObj) : '',
        planPrice,
        amountPaid,
        debt,
        status: debt > 0 ? 'active' : 'closed',
        payments: [],
        createdAt: new Date().toISOString()
    };
};

const getMembershipStatus = (expirationDate: Date, storedStatus?: string): Member['status'] => {
    if (storedStatus === 'inactive') return 'inactive';

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const expiration = new Date(expirationDate);
    expiration.setHours(0, 0, 0, 0);

    if (expiration >= today) return 'active';

    const daysOverdue = Math.floor((today.getTime() - expiration.getTime()) / (1000 * 60 * 60 * 24));
    return daysOverdue > 30 ? 'inactive' : 'overdue';
};

const TRAINING_TEMPLATES = [
    { value: '', label: 'Sin perfil' },
    { value: 'perdida_peso', label: '🔥 Pérdida de peso', objetivo: 'Pérdida de peso', nivel: 'Principiante', diasSemana: 3 },
    { value: 'ganancia_muscular', label: '💪 Ganancia muscular', objetivo: 'Ganancia muscular', nivel: 'Intermedio', diasSemana: 4 },
    { value: 'tonificacion', label: '✨ Tonificación', objetivo: 'Tonificación', nivel: 'Principiante', diasSemana: 3 },
    { value: 'resistencia', label: '🏃 Resistencia', objetivo: 'Resistencia', nivel: 'Avanzado', diasSemana: 5 },
];

// Stats Card Component
function StatsCard({ title, value, color }: { title: string; value: number; color: string }) {
    return (
        <Card className="bg-neutral-900 border-neutral-800">
            <CardContent className="p-6">
                <p className="text-gray-400 text-sm font-medium mb-1">{title}</p>
                <h3 className={cn("text-3xl font-bold", color)}>{value}</h3>
            </CardContent>
        </Card>
    );
}

// Member Modal Component (Create & Edit)
function MemberModal({
    member, // If provided, we are in Edit mode
    existingMembers,
    onClose,
    onSubmit,
    onUseExisting,
    onCancelFutureRenewal
}: {
    member?: Member;
    existingMembers: Member[];
    onClose: () => void;
    onSubmit: (data: any) => Promise<boolean>;
    onUseExisting: (member: Member, action: 'edit' | 'renew') => void;
    onCancelFutureRenewal?: () => Promise<void>;
}) {
    const [name, setName] = useState(member?.name || '');
    const [dni, setDni] = useState(member?.dni || '');
    const [email, setEmail] = useState(member?.email || '');
    const [phone, setPhone] = useState(member?.phone || '');
    const [plan, setPlan] = useState(normalizePlanName(member?.plan));
    const [status, setStatus] = useState<Member['status']>(member?.status || 'active');

    // Training profile
    const [showProfile, setShowProfile] = useState(!!(member as any)?.trainingProfile?.objetivo);
    const [trainingTemplate, setTrainingTemplate] = useState('');
    const [objetivo, setObjetivo] = useState((member as any)?.trainingProfile?.objetivo || '');
    const [nivel, setNivel] = useState((member as any)?.trainingProfile?.nivel || '');
    const [diasSemana, setDiasSemana] = useState((member as any)?.trainingProfile?.diasSemana?.toString() || '');
    const [limitaciones, setLimitaciones] = useState((member as any)?.trainingProfile?.limitaciones || '');
    const [notasTrainer, setNotasTrainer] = useState((member as any)?.trainingProfile?.notasTrainer || '');
    const [adminNotes, setAdminNotes] = useState(member?.adminNotes || '');
    const [diet, setDiet] = useState(member?.diet || '');
    const [cancellingFutureRenewal, setCancellingFutureRenewal] = useState(false);
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const closeWhenIdle = () => { if (!savingRef.current && !cancellingFutureRenewal) onClose(); };

    // Payment fields
    const [planPrice, setPlanPrice] = useState(member?.planPrice?.toString() || '70');
    const [amountPaid, setAmountPaid] = useState(member?.amountPaid?.toString() || '70');
    const [paymentMethod, setPaymentMethod] = useState('efectivo');

    // Join Date State (New)
    const [joinDate, setJoinDate] = useState(() => {
        if (member?.rawJoinDate?.toDate) {
            return formatLocalDateInput(member.rawJoinDate.toDate());
        } else if (member?.joinDate && member.joinDate !== 'Reciente') {
            // Try to parse '16 feb 2026' back to date? Tricky with locale. 
            // Better strictly use rawJoinDate if available, or Today.
            // If we are editing but no raw date (shouldn't happen), assume today or leave blank?
            // Let's assume Today for new, and safe fallback.
            return formatLocalDateInput(new Date());
        }
        return formatLocalDateInput(new Date());
    });

    const [membershipStartDate, setMembershipStartDate] = useState(() => {
        if (member?.membershipStartDateInput) return member.membershipStartDateInput;
        if (member?.rawJoinDate?.toDate) return formatLocalDateInput(member.rawJoinDate.toDate());
        return formatLocalDateInput(new Date());
    });

    const [expirationDate, setExpirationDate] = useState(() => {
        if (member?.expirationDateObj) {
            return formatLocalDateInput(member.expirationDateObj);
        }
        // Default: Next Month
        const d = new Date();
        d.setMonth(d.getMonth() + 1);
        return formatLocalDateInput(d);
    });
    const [expirationEditedManually, setExpirationEditedManually] = useState(false);
    const skipInitialExpirationCalculation = useRef(!!member);

    // Update expiration date if plan changes (only if not editing an existing member initially to avoid overwrite, 
    // BUT user asked for auto-calc. Let's make it recalculate on plan change).
    // We need to differentiate "initial load" from "user changed plan".

    // Apply training template
    useEffect(() => {
        if (!trainingTemplate) return;
        const t = TRAINING_TEMPLATES.find(t => t.value === trainingTemplate);
        if (t && t.value) {
            setObjetivo(t.objetivo || '');
            setNivel(t.nivel || '');
            setDiasSemana(t.diasSemana?.toString() || '');
            setShowProfile(true);
        }
    }, [trainingTemplate]);

    // Auto-update expiration date based on plan and current membership start date.
    useEffect(() => {
        if (skipInitialExpirationCalculation.current) {
            skipInitialExpirationCalculation.current = false;
            return;
        }
        if (expirationEditedManually) return;
        if (!membershipStartDate || membershipStartDate.length < 10) return;
        const baseDate = parseLocalDateInput(membershipStartDate);
        if (!baseDate) return;

        const newDate = new Date(baseDate);
        // Membership ranges are inclusive: a 30-day plan ends 29 days after its start.
        newDate.setDate(newDate.getDate() + getPlanDays(plan) - 1);

        if (!isNaN(newDate.getTime())) {
            setExpirationDate(formatLocalDateInput(newDate));
        }
    }, [plan, membershipStartDate, expirationEditedManually]);

    // Update price based on plan selection
    useEffect(() => {
        setPlanPrice(getPlanPrice(plan).toString());
    }, [plan]);

    // Auto-update status based on expiration date
    useEffect(() => {
        if (!expirationDate || expirationDate.length < 10) return;
        const expDate = parseLocalDateInput(expirationDate);
        if (!expDate) return;
        if (status === 'inactive') return;
        setStatus(getMembershipStatus(expDate, status));
    }, [expirationDate, status]);

    const debt = Math.max(0, (parseFloat(planPrice) || 0) - (parseFloat(amountPaid) || 0));
    const duplicateMember = findDuplicateIdentity(existingMembers, dni, phone, member?.id);
    const duplicateMatchesDni = !!duplicateMember && normalizeDni(dni).length === 8 && normalizeDni(duplicateMember.dni) === normalizeDni(dni);
    const duplicateMatchesPhone = !!duplicateMember && normalizePhone(phone).length >= 7 && normalizePhone(duplicateMember.phone) === normalizePhone(phone);

    const handleSubmit = async () => {
        if (!name.trim() || !phone.trim() || duplicateMember || savingRef.current) return;
        const parsedPlanPrice = parseFloat(planPrice) || 0;
        const parsedAmountPaid = parseFloat(amountPaid) || 0;
        if (parsedAmountPaid < 0 || parsedAmountPaid > parsedPlanPrice) {
            alert(`El monto pagado debe estar entre S/ 0.00 y S/ ${parsedPlanPrice.toFixed(2)}.`);
            return;
        }
        savingRef.current = true;
        setSaving(true);
        try {
            const saved = await onSubmit({
                id: member?.id,
                name: name.trim(),
                dni: normalizeDni(dni),
                email: email.trim(),
                phone: phone.trim(),
                plan,
                status,
                amountPaid: parseFloat(amountPaid) || 0,
                paymentMethod,
                planPrice: parseFloat(planPrice) || 0,
                expirationDateStr: expirationDate,
                joinDateStr: joinDate,
                membershipStartDateStr: membershipStartDate,
                debt,
                adminNotes,
                diet,
                trainingProfile: objetivo ? { objetivo, nivel, diasSemana: parseInt(diasSemana) || 0, limitaciones, notasTrainer } : null
            });
            if (saved) onClose();
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    const handleCancelFutureRenewal = async () => {
        if (!onCancelFutureRenewal) return;
        if (!confirm('Cancelar la renovacion futura pendiente? La membresia actual y su deuda no cambiaran.')) return;

        setCancellingFutureRenewal(true);
        try {
            await onCancelFutureRenewal();
        } catch (error) {
            console.error('Error cancelling future renewal:', error);
            alert(error instanceof Error ? error.message : 'No se pudo cancelar la renovacion futura.');
        } finally {
            setCancellingFutureRenewal(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-3 sm:items-center sm:p-4" onClick={closeWhenIdle}>
            <div
                className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-xl border border-neutral-800 bg-neutral-900 shadow-2xl sm:max-h-[calc(100dvh-2rem)]"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between p-4 border-b border-neutral-800">
                    <h2 className="text-xl font-bold text-white">{member ? 'Editar Miembro' : 'Nuevo Miembro'}</h2>
                    <button
                        disabled={saving || cancellingFutureRenewal}
                        onClick={closeWhenIdle}
                        className="p-1 hover:bg-neutral-800 rounded-full transition-colors"
                    >
                        <X className="w-5 h-5 text-gray-400" />
                    </button>
                </div>

                {/* Form */}
                <div className="p-4 space-y-4">
                    {/* Name & DNI */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                            <label className="block text-sm text-gray-400 mb-2">Nombre Completo</label>
                            <input
                                type="text"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="Ana Eliazar"
                                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-500 transition-colors"
                            />
                        </div>
                        <div>
                            <label className="block text-sm text-gray-400 mb-2">DNI</label>
                            <input
                                type="text"
                                value={dni}
                                onChange={(e) => setDni(e.target.value.replace(/\D/g, '').slice(0, 8))}
                                placeholder="12345678"
                                inputMode="numeric"
                                maxLength={8}
                                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-500 transition-colors"
                            />
                        </div>
                    </div>

                    {/* Email & Phone */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                            <label className="block text-sm text-gray-400 mb-2">Email</label>
                            <div className="relative">
                                <input
                                    type="email"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    placeholder="ana@mail.com"
                                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg pl-3 pr-9 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-500 transition-colors"
                                />
                                <Mail className="absolute right-3 top-3 h-4 w-4 text-green-500" />
                            </div>
                        </div>
                        <div>
                            <label className="block text-sm text-gray-400 mb-2">Teléfono</label>
                            <div className="relative">
                                <input
                                    type="tel"
                                    value={phone}
                                    onChange={(e) => setPhone(e.target.value)}
                                    placeholder="5007008000"
                                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg pl-3 pr-9 py-2.5 text-white placeholder-gray-500 focus:outline-none focus:border-green-500 transition-colors"
                                />
                                <Phone className="absolute right-3 top-3 h-4 w-4 text-green-500" />
                            </div>
                        </div>
                    </div>

                    {duplicateMember && (
                        <div role="alert" aria-live="polite" className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                            <div className="flex items-start gap-3">
                                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-semibold text-amber-200">Este miembro ya está registrado</p>
                                    <p className="mt-1 text-xs text-amber-100/70">
                                        Coincide el {duplicateMatchesDni && duplicateMatchesPhone ? 'DNI y teléfono' : duplicateMatchesDni ? 'DNI' : 'teléfono'}. No se creará una ficha duplicada.
                                    </p>
                                    <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-white/10 bg-neutral-900/60 p-2.5">
                                        <div className="min-w-0">
                                            <p className="truncate text-sm font-medium text-white">{duplicateMember.name}</p>
                                            <p className="truncate text-xs text-gray-400">
                                                {duplicateMember.dni ? `DNI ${duplicateMember.dni} · ` : ''}{duplicateMember.phone}
                                            </p>
                                        </div>
                                        <span className={cn(
                                            "shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold",
                                            duplicateMember.status === 'active'
                                                ? "border-green-500/25 bg-green-500/10 text-green-400"
                                                : duplicateMember.status === 'overdue'
                                                    ? "border-red-500/25 bg-red-500/10 text-red-400"
                                                    : "border-neutral-600 bg-neutral-700/50 text-gray-300"
                                        )}>
                                            {duplicateMember.status === 'active' ? 'Activo' : duplicateMember.status === 'overdue' ? 'Vencido' : 'Inactivo'}
                                        </span>
                                    </div>
                                    <div className="mt-3 grid grid-cols-2 gap-2">
                                        <button
                                            type="button"
                                            onClick={() => onUseExisting(duplicateMember, 'edit')}
                                            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-neutral-600 bg-neutral-800 px-3 py-2 text-xs font-medium text-gray-200 transition-colors hover:bg-neutral-700 focus:outline-none focus:ring-2 focus:ring-amber-500/50"
                                        >
                                            <Edit className="h-3.5 w-3.5" />
                                            Editar ficha
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onUseExisting(duplicateMember, 'renew')}
                                            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-green-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-green-700 focus:outline-none focus:ring-2 focus:ring-green-500/50"
                                        >
                                            <Banknote className="h-3.5 w-3.5" />
                                            Renovar membresía
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Plan & Status */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                            <label className="block text-sm text-gray-400 mb-2">Plan</label>
                            <select
                                value={plan}
                                onChange={(e) => setPlan(e.target.value)}
                                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:border-green-500 transition-colors appearance-none"
                            >
                                {PLAN_OPTIONS.map(planOption => (
                                    <option key={planOption.name} value={planOption.name}>
                                        {planOption.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-sm text-gray-400 mb-2">Estado</label>
                            <select
                                value={status}
                                onChange={(e) => setStatus(e.target.value as Member['status'])}
                                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:border-green-500 transition-colors appearance-none"
                            >
                                <option value="active">Activo</option>
                                <option value="overdue">Vencido</option>
                                <option value="inactive">Inactivo</option>
                            </select>
                        </div>
                    </div>

                </div>

                {/* Dates */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                        <label className="block text-sm text-gray-400 mb-2">Ingreso al gimnasio</label>
                        <input
                            type="date"
                            value={joinDate}
                            onChange={(e) => setJoinDate(e.target.value)}
                            className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:border-green-500 transition-colors"
                        />
                    </div>
                    <div>
                        <label className="block text-sm text-gray-400 mb-2">Inicio de membresía</label>
                        <input
                            type="date"
                            value={membershipStartDate}
                            onChange={(e) => setMembershipStartDate(e.target.value)}
                            className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:border-green-500 transition-colors"
                        />
                    </div>
                    <div>
                        <label className="block text-sm text-gray-400 mb-2">Vencimiento</label>
                        <input
                            type="date"
                            value={expirationDate}
                            onChange={(e) => {
                                setExpirationEditedManually(true);
                                setExpirationDate(e.target.value);
                            }}
                            className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:border-green-500 transition-colors"
                        />
                    </div>
                </div>

                {/* Payment Info (New for Partial Payments) */}
                <div className="grid grid-cols-2 gap-3 bg-neutral-800/50 p-3 rounded-lg border border-neutral-700/50">
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Costo Plan (S/)</label>
                        <input
                            type="number"
                            value={planPrice}
                            onChange={(e) => setPlanPrice(e.target.value)}
                            className="w-full bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1.5 text-white text-sm focus:outline-none focus:border-green-500"
                        />
                    </div>
                    <div>
                        <label className="block text-xs text-gray-400 mb-1">Monto Pagado (S/)</label>
                        <input
                            type="number"
                            min="0"
                            max={Math.max(0, parseFloat(planPrice) || 0)}
                            step="0.01"
                            value={amountPaid}
                            onChange={(e) => setAmountPaid(e.target.value)}
                            className={cn(
                                "w-full bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1.5 text-white text-sm focus:outline-none focus:border-green-500",
                                debt > 0 ? "border-red-500/50 focus:border-red-500" : "border-green-500/50"
                            )}
                        />
                    </div>
                    {!member && (
                        <div className="col-span-2">
                            <label className="block text-xs text-gray-400 mb-1">Método de pago</label>
                            <select
                                value={paymentMethod}
                                onChange={(e) => setPaymentMethod(e.target.value)}
                                className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-2 py-2 text-sm text-white focus:border-green-500 focus:outline-none"
                            >
                                <option value="efectivo">Efectivo</option>
                                <option value="yape">Yape / Plin</option>
                                <option value="transferencia">Transferencia</option>
                            </select>
                        </div>
                    )}
                    {debt > 0 && (
                        <div className="col-span-2 text-center bg-red-500/10 border border-red-500/20 rounded-md py-1">
                            <p className="text-xs text-red-500 font-bold">⚠️ Deuda Pendiente: S/ {debt.toFixed(2)}</p>
                        </div>
                    )}
                </div>

                {member?.membershipHistory && member.membershipHistory.length > 0 && (
                    <div className="space-y-2">
                        <p className="text-sm text-gray-400">Historial de membresías</p>
                        <div className="max-h-40 overflow-y-auto space-y-2 pr-1">
                            {[...member.membershipHistory].reverse().map((period) => (
                                <div key={period.id} className="rounded-lg border border-neutral-700 bg-neutral-800/40 p-3">
                                    <div className="flex items-start justify-between gap-3">
                                        <div>
                                            <p className="text-sm font-semibold text-white">{period.plan}</p>
                                            <p className="text-xs text-gray-400">{period.startDate || 'Sin inicio'} - {period.endDate || 'Sin vencimiento'}</p>
                                        </div>
                                        <span className={cn(
                                            "rounded-full px-2 py-0.5 text-[10px] font-bold",
                                            period.debt > 0 ? "bg-red-500/15 text-red-400" : "bg-green-500/15 text-green-400"
                                        )}>
                                            {period.debt > 0 ? `Debe S/ ${period.debt.toFixed(2)}` : 'Pagado'}
                                        </span>
                                    </div>
                                    <div className="mt-2 grid grid-cols-3 gap-2 text-[11px] text-gray-400">
                                        <span>Costo S/ {period.planPrice.toFixed(2)}</span>
                                        <span>Pagado S/ {period.amountPaid.toFixed(2)}</span>
                                        <span>{period.payments.length} pago{period.payments.length !== 1 ? 's' : ''}</span>
                                    </div>
                                    {period.payments.length > 0 && (
                                        <div className="mt-2 space-y-1 border-t border-neutral-700 pt-2">
                                            {period.payments.map((payment, index) => (
                                                <p key={`${period.id}-${index}`} className="text-[11px] text-gray-400">
                                                    S/ {payment.amount.toFixed(2)} - {payment.method} - {new Date(payment.date).toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' })}
                                                </p>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {member && Number(member.futureDebt || 0) > 0 && onCancelFutureRenewal && (
                    <div className="border border-yellow-500/30 bg-yellow-500/10 rounded-lg p-3 space-y-2">
                        <p className="text-xs text-yellow-300">
                            {Number(member.futureDebtPlanPrice || 0) > 0 ? 'A cuenta S/ ' + Math.max(0, Number(member.futureDebtPlanPrice) - Number(member.futureDebt || 0)).toFixed(2) + ' · Falta S/ ' + Number(member.futureDebt || 0).toFixed(2) : 'Falta S/ ' + Number(member.futureDebt || 0).toFixed(2)} desde {member.futureDebtStartDate ? String(member.futureDebtStartDate).split('-').reverse().join('/') : 'fecha no registrada'}.
                        </p>
                        <Button
                            type="button"
                            variant="outline"
                            onClick={handleCancelFutureRenewal}
                            disabled={cancellingFutureRenewal}
                            className="w-full border-red-500/40 text-red-400 hover:bg-red-500/10 hover:text-red-300"
                        >
                            {cancellingFutureRenewal ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Trash className="w-4 h-4 mr-2" />}
                            Cancelar renovacion futura
                        </Button>
                    </div>
                )}

                <div className="mt-3">
                    <label className="block text-sm text-gray-400 mb-2">Notas administrativas</label>
                    <textarea
                        value={adminNotes}
                        onChange={(e) => setAdminNotes(e.target.value)}
                        placeholder="Ej. Clienta antigua, dejar entrenar hasta viernes, paga por Yape..."
                        rows={2}
                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-green-500"
                    />
                    <p className="mt-1 text-[11px] text-gray-500">Solo para uso interno. No se muestra al cliente.</p>
                </div>

                {/* Diet Section */}
                <div className="mt-3">
                    <label className="block text-sm text-gray-400 mb-2">Dieta Actual (Para Bot)</label>
                    <textarea
                        value={diet}
                        onChange={(e) => setDiet(e.target.value)}
                        placeholder="Pega aquí el texto de la dieta desde ChatGPT..."
                        rows={4}
                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-green-500"
                    />
                </div>

                {/* Training Profile (optional) */}
                <div className="mt-3">
                    <button
                        type="button"
                        onClick={() => setShowProfile(!showProfile)}
                        className="flex items-center gap-2 text-sm text-gray-400 hover:text-green-400 transition-colors"
                    >
                        <span>{showProfile ? '▼' : '▶'}</span>
                        <span>Perfil de entrenamiento <span className="text-gray-500">(opcional)</span></span>
                    </button>

                    {showProfile && (
                        <div className="mt-3 space-y-3 bg-neutral-800/40 border border-neutral-700/50 rounded-lg p-3">
                            {/* Template selector */}
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">Plantilla rápida</label>
                                <select
                                    value={trainingTemplate}
                                    onChange={(e) => setTrainingTemplate(e.target.value)}
                                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-green-500"
                                >
                                    {TRAINING_TEMPLATES.map(t => (
                                        <option key={t.value} value={t.value}>{t.label}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">Objetivo</label>
                                    <input
                                        type="text"
                                        value={objetivo}
                                        onChange={(e) => setObjetivo(e.target.value)}
                                        placeholder="Pérdida de peso"
                                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-green-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">Nivel</label>
                                    <select
                                        value={nivel}
                                        onChange={(e) => setNivel(e.target.value)}
                                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-green-500"
                                    >
                                        <option value="">Seleccionar</option>
                                        <option>Principiante</option>
                                        <option>Intermedio</option>
                                        <option>Avanzado</option>
                                    </select>
                                </div>
                            </div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">Días/semana</label>
                                    <input
                                        type="number"
                                        min="1" max="7"
                                        value={diasSemana}
                                        onChange={(e) => setDiasSemana(e.target.value)}
                                        placeholder="3"
                                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-green-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">Limitaciones</label>
                                    <input
                                        type="text"
                                        value={limitaciones}
                                        onChange={(e) => setLimitaciones(e.target.value)}
                                        placeholder="Rodilla, lumbar..."
                                        className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-green-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">Notas del trainer</label>
                                <input
                                    type="text"
                                    value={notasTrainer}
                                    onChange={(e) => setNotasTrainer(e.target.value)}
                                    placeholder="Notas especiales..."
                                    className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:border-green-500"
                                />
                            </div>
                        </div>
                    )}
                </div>

                {/* Submit Button */}
                <Button
                    onClick={handleSubmit}
                    disabled={!name.trim() || !phone.trim() || !!duplicateMember || saving}
                    className="w-full bg-green-600 hover:bg-green-700 text-white font-medium py-2.5 mt-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {saving ? 'Guardando...' : duplicateMember ? 'Miembro ya registrado' : member ? 'Guardar Cambios' : 'Crear Miembro'}
                </Button>
            </div>
        </div>
    );
}

// Payment Modal Component
function PaymentModal({
    member,
    onClose
}: {
    member: Member;
    onClose: () => void;
}) {
    const [selectedPlan, setSelectedPlan] = useState(normalizePlanName(member.plan));
    const [amount, setAmount] = useState(getPlanPrice(normalizePlanName(member.plan), member.planPrice || 70).toString());
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        const planOption = getPlanOption(selectedPlan);
        if (planOption) setAmount(planOption.price.toString());
    }, [selectedPlan]);

    const handlePayment = async () => {
        setLoading(true);
        try {
            // Updated to use the new generateCulqiLink microservice if desired, 
            // but keeping Stripe for legacy compatibility if user still wants it here.
            // For consistency with the user request, we are primarily fixing the DISPLAY of members.
            // We will leave the Stripe logic here as it's a separate "Generate Payment" action from the dashboard side.

            const createStripeCheckout = httpsCallable(functions, 'createStripeCheckout');
            const result = await createStripeCheckout({
                planName: selectedPlan,
                price: parseFloat(amount),
                successUrl: window.location.origin + '/dashboard/members?payment_success=true',
                cancelUrl: window.location.origin + '/dashboard/members?payment_canceled=true',
            });

            const { url } = result.data as { url: string };
            if (url) {
                window.location.href = url; // Redirect to Stripe
            }
        } catch (error) {
            console.error("Error creating checkout session:", error);
            alert("Error al iniciar el pago. Por favor intenta de nuevo.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-3 sm:items-center sm:p-4" onClick={onClose}>
            <div
                className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-xl border border-neutral-800 bg-neutral-900 shadow-2xl sm:max-h-[calc(100dvh-2rem)]"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between p-4 border-b border-neutral-800">
                    <h2 className="text-xl font-bold text-white">Generar Pago</h2>
                    <button
                        onClick={onClose}
                        className="p-1 hover:bg-neutral-800 rounded-full transition-colors"
                    >
                        <X className="w-5 h-5 text-gray-400" />
                    </button>
                </div>

                {/* Content */}
                <div className="p-6 space-y-6">

                    {/* Member Info */}
                    <div className="flex items-center gap-3 bg-neutral-800/50 p-3 rounded-lg border border-neutral-800">
                        <div className={cn("w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-white", member.avatarColor)}>
                            {member.name.substring(0, 2).toUpperCase()}
                        </div>
                        <div>
                            <p className="text-white font-medium">{member.name}</p>
                            <p className="text-gray-400 text-xs">{member.email}</p>
                        </div>
                    </div>

                    {/* Plan Selection */}
                    <div>
                        <label className="block text-sm text-gray-400 mb-2">Concepto / Plan</label>
                        <select
                            value={selectedPlan}
                            onChange={(e) => setSelectedPlan(e.target.value)}
                            className="w-full bg-neutral-800 border border-neutral-700 rounded-lg px-3 py-2.5 text-white focus:outline-none focus:border-green-500 transition-colors appearance-none"
                        >
                            {PLAN_OPTIONS.map(planOption => (
                                <option key={planOption.name} value={planOption.name}>
                                    {planOption.name}
                                </option>
                            ))}
                            <option>Clase Individual</option>
                        </select>
                    </div>

                    {/* Amount Input */}
                    <div>
                        <label className="block text-sm text-gray-400 mb-2">Monto a Cobrar (PEN)</label>
                        <div className="relative">
                            <span className="absolute left-3 top-2.5 text-gray-400">S/</span>
                            <input
                                type="number"
                                value={amount}
                                onChange={(e) => setAmount(e.target.value)}
                                className="w-full bg-neutral-800 border border-neutral-700 rounded-lg pl-8 pr-3 py-2.5 text-white font-bold text-lg focus:outline-none focus:border-green-500 transition-colors"
                            />
                        </div>
                    </div>

                    {/* Pay Button */}
                    <Button
                        onClick={handlePayment}
                        disabled={loading || !amount}
                        className="w-full bg-[#635BFF] hover:bg-[#5349E0] text-white font-medium py-3 rounded-lg flex items-center justify-center gap-2 transition-all hover:scale-[1.02]"
                    >
                        {loading ? (
                            <Loader2 className="w-5 h-5 animate-spin" />
                        ) : (
                            <>
                                <CreditCard className="w-5 h-5" />
                                Ir a Pagar con Stripe
                            </>
                        )}
                    </Button>

                    <p className="text-xs text-gray-500 text-center">
                        Serás redirigido a una página segura de Stripe para completar el pago.
                    </p>
                </div>
            </div>
        </div>
    );
}

// Cash Payment Modal Component
function CashPaymentModal({
    member,
    onClose,
    onSubmit,
    startWithRenewal = false
}: {
    member: Member;
    onClose: () => void;
    onSubmit: (amount: number, method: string, renewalData?: { plan: string; planPrice: number; startDate: Date }, combined?: boolean) => Promise<void>;
    startWithRenewal?: boolean;
}) {
    const needsRenewal = member.status === 'overdue' || member.status === 'inactive';
    const debt = getMemberFinancials(member).currentDebt;
    const [combined, setCombined] = useState(false);
    const [amount, setAmount] = useState(debt > 0 ? debt.toString() : '');
    const [method, setMethod] = useState('efectivo');
    const [loading, setLoading] = useState(false);
    const submittingRef = useRef(false);

    // Renewal fields
    const [isRenewing, setIsRenewing] = useState(startWithRenewal || (needsRenewal && debt <= 0));
    const [selectedPlan, setSelectedPlan] = useState(() => {
        const match = PLAN_OPTIONS.find(p => p.name === member.plan);
        return match ? match.name : 'Plan Mensual';
    });
    const [startDateMode, setStartDateMode] = useState<'prev' | 'today' | 'custom'>('prev');
    const [customDate, setCustomDate] = useState(formatLocalDateInput(new Date()));
    const parsedAmount = parseFloat(amount);
    const normalizedAmount = isNaN(parsedAmount) ? 0 : parsedAmount;
    const isZeroRenewal = isRenewing && normalizedAmount === 0;
    const exceedsDebt = !isRenewing && normalizedAmount > debt;
    const planPrice = getPlanPrice(selectedPlan, member.planPrice || 70);
    const combinesDebt = isRenewing && combined && debt > 0;
    const newPlanAmount = Math.round((normalizedAmount - (combinesDebt ? debt : 0)) * 100) / 100;
    const invalidRenewal = isRenewing && ((debt > 0 && !combined) || newPlanAmount < 0 || newPlanAmount > planPrice || (combinesDebt && newPlanAmount <= 0));

    // Auto-update amount when plan changes (only on renewal)
    useEffect(() => {
        if (!isRenewing) return;
        const planOption = getPlanOption(selectedPlan);
        if (planOption) setAmount((planOption.price + (combined ? debt : 0)).toString());
    }, [selectedPlan, isRenewing, combined, debt]);

    const previousRenewalStartDate = (() => {
        if (!member.expirationDateObj) return null;
        const nextDay = new Date(member.expirationDateObj);
        nextDay.setDate(nextDay.getDate() + 1);
        return nextDay;
    })();

    const getStartDate = (): Date => {
        if (startDateMode === 'prev' && previousRenewalStartDate) return new Date(previousRenewalStartDate);
        if (startDateMode === 'custom') {
            return parseLocalDateInput(customDate) || new Date();
        }
        return new Date();
    };

    const previewEndDate = (() => {
        if (!isRenewing) return null;
        const planOption = getPlanOption(selectedPlan);
        const start = getStartDate();
        const end = new Date(start);
        end.setDate(end.getDate() + (planOption?.days ?? getPlanDays(selectedPlan)) - 1);
        return end.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
    })();

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (submittingRef.current) return;
        const parsed = parseFloat(amount);
        if (!Number.isFinite(parsed) || parsed < 0 || invalidRenewal) return;
        if (!isRenewing && parsed <= 0) return;
        if (debt > 0 && !isRenewing && parsed > debt) return;
        submittingRef.current = true;
        setLoading(true);
        let renewalData = undefined;
        if (isRenewing) {
            const planOption = getPlanOption(selectedPlan);
            renewalData = {
                plan: selectedPlan,
                planPrice: planOption?.price || getPlanPrice(selectedPlan, member.planPrice || 70),
                startDate: getStartDate()
            };
        }
        try {
            await onSubmit(parsed, method, renewalData, combinesDebt);
        } catch (error) {
            console.error("Error registering cash payment:", error);
            alert(error instanceof Error ? error.message : 'No se pudo registrar el pago. Intenta nuevamente.');
        } finally {
            submittingRef.current = false;
            setLoading(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-3 sm:items-center sm:p-4">
            <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-sm space-y-5 overflow-y-auto rounded-xl border border-neutral-800 bg-neutral-900 p-4 sm:max-h-[calc(100dvh-2rem)] sm:p-6">
                <div className="flex justify-between items-center">
                    <h2 className="text-white font-semibold text-lg">Registrar Pago en Efectivo</h2>
                    <button type="button" disabled={loading} onClick={() => { if (!submittingRef.current) onClose(); }} aria-label="Cerrar pago" className="text-gray-500 hover:text-white disabled:opacity-40"><X className="w-5 h-5" /></button>
                </div>
                <p className="text-gray-400 text-sm">Cliente: <span className="text-white font-medium">{member.name}</span></p>
                {debt > 0 && !isRenewing && (
                    <p className="text-yellow-400 text-sm">Deuda pendiente: <span className="font-semibold">S/ {debt.toFixed(2)}</span></p>
                )}

                {/* Renewal toggle */}
                <label className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={isRenewing}
                        onChange={e => setIsRenewing(e.target.checked)}
                        className="accent-green-500 w-4 h-4"
                    />
                    <span className="text-sm text-gray-300">Renovar membresía</span>
                </label>

                {isRenewing && (
                    <div className="space-y-3 border border-neutral-700 rounded-lg p-3">
                        {/* Plan selector */}
                        <div>
                            <label className="text-gray-400 text-sm block mb-1">Plan</label>
                            <select
                                value={selectedPlan}
                                onChange={e => setSelectedPlan(e.target.value)}
                                className="w-full bg-neutral-800 border border-neutral-700 text-white rounded-md px-3 py-2 text-sm"
                            >
                                {PLAN_OPTIONS.map(p => (
                                    <option key={p.name} value={p.name}>{p.name} — S/ {p.price}</option>
                                ))}
                            </select>
                        </div>

                        {/* Start date options */}
                        <div>
                            <label className="text-gray-400 text-sm block mb-1">Fecha de inicio</label>
                            <div className="space-y-1.5">
                                <label className="flex items-center gap-2 cursor-pointer text-sm text-gray-300">
                                    <input type="radio" name="startDate" value="prev" checked={startDateMode === 'prev'} onChange={() => setStartDateMode('prev')} className="accent-green-500" />
                                    Después del vencimiento actual ({previousRenewalStartDate?.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }) || member.expirationDate})
                                </label>
                                <label className="flex items-center gap-2 cursor-pointer text-sm text-gray-300">
                                    <input type="radio" name="startDate" value="today" checked={startDateMode === 'today'} onChange={() => setStartDateMode('today')} className="accent-green-500" />
                                    Desde hoy ({new Date().toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' })})
                                </label>
                                <label className="flex items-center gap-2 cursor-pointer text-sm text-gray-300">
                                    <input type="radio" name="startDate" value="custom" checked={startDateMode === 'custom'} onChange={() => setStartDateMode('custom')} className="accent-green-500" />
                                    Personalizada
                                </label>
                                {startDateMode === 'custom' && (
                                    <input
                                        type="date"
                                        value={customDate}
                                        onChange={e => setCustomDate(e.target.value)}
                                        className="w-full bg-neutral-800 border border-neutral-700 text-white rounded-md px-3 py-2 text-sm mt-1"
                                    />
                                )}
                            </div>
                        </div>

                        {/* Preview */}
                        {previewEndDate && (
                            <p className="text-green-400 text-xs">Nuevo vencimiento: <span className="font-semibold">{previewEndDate}</span></p>
                        )}
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    {isRenewing && debt > 0 && (
                        <div className="space-y-2 rounded-lg border border-amber-500/30 p-3 text-sm text-amber-200">
                            <label className="flex items-start gap-2">
                                <input type="checkbox" checked={combined} onChange={e => setCombined(e.target.checked)} className="mt-1 accent-green-500" />
                                Este importe también cancela deuda anterior
                            </label>
                            {!combined && <p>Debes cancelar la deuda anterior antes de renovar, o incluir su cancelación explícitamente.</p>}
                            {combined && <div>
                                <p>Total recibido: S/ {normalizedAmount.toFixed(2)}</p>
                                <p>Deuda anterior: S/ {debt.toFixed(2)}</p>
                                <p>Abono al nuevo plan: S/ {Math.max(0, newPlanAmount).toFixed(2)}</p>
                                <p>Saldo del nuevo plan: S/ {Math.max(0, planPrice - newPlanAmount).toFixed(2)}</p>
                            </div>}
                        </div>
                    )}
                    <div>
                        <label className="text-gray-400 text-sm block mb-1">{combinesDebt ? 'Total entregado (S/)' : 'Monto (S/)'}</label>
                        <Input
                            type="number"
                            step="0.01"
                            min="0"
                            max={isRenewing ? planPrice + (combinesDebt ? debt : 0) : debt}
                            value={amount}
                            onChange={e => setAmount(e.target.value)}
                            className={cn(
                                "bg-neutral-800 text-white",
                                exceedsDebt ? "border-red-500 focus:border-red-500" : "border-neutral-700"
                            )}
                            placeholder="0.00"
                            required
                        />
                        {(exceedsDebt || invalidRenewal) && (
                            <p className="text-red-400 text-xs mt-1">
                                {isRenewing ? 'Incluye explícitamente la deuda y asigna al nuevo plan un importe mayor que cero, sin superar su precio.' : `El pago no puede superar la deuda de S/ ${debt.toFixed(2)}.`}
                            </p>
                        )}
                    </div>
                    <div>
                        <label className="text-gray-400 text-sm block mb-1">Método de pago</label>
                        <select
                            value={method}
                            onChange={e => setMethod(e.target.value)}
                            className="w-full bg-neutral-800 border border-neutral-700 text-white rounded-md px-3 py-2 text-sm"
                        >
                            <option value="efectivo">Efectivo</option>
                            <option value="transferencia">Transferencia</option>
                            <option value="yape">Yape / Plin</option>
                        </select>
                    </div>
                    <Button type="submit" disabled={loading || exceedsDebt || invalidRenewal} className="w-full bg-green-600 hover:bg-green-700">
                        {loading ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Banknote className="w-4 h-4 mr-2" />}
                        {isZeroRenewal ? 'Registrar renovación con deuda' : 'Registrar Pago'}
                    </Button>
                </form>
            </div>
        </div>
    );
}

// Actions Menu Component
// Routine Assignment type
interface RoutineAssignment {
    id: string;
    routineTitle: string;
    routineUrl: string;
    shareId: string;
    status: 'active' | 'inactive';
    createdAt: any;
}

// Routines Modal Component
function RoutinesModal({ member, onClose }: { member: Member; onClose: () => void }) {
    const [routines, setRoutines] = useState<RoutineAssignment[]>([]);
    const [loading, setLoading] = useState(true);
    const [updating, setUpdating] = useState<string | null>(null);
    const [selectedRoutineIds, setSelectedRoutineIds] = useState<Set<string>>(new Set());

    useEffect(() => {
        const fetchRoutines = async () => {
            setLoading(true);
            try {
                const promises: Promise<any>[] = [];

                // Query by studentId (Firestore doc ID) — no orderBy to avoid composite index requirement
                promises.push(getDocs(query(
                    collection(db, 'studentRoutineAssignments'),
                    where('studentId', '==', member.id)
                )));

                // Query by phone (fallback: rutinas app may have used a different collection)
                if (member.phone) {
                    promises.push(getDocs(query(
                        collection(db, 'studentRoutineAssignments'),
                        where('studentPhone', '==', member.phone)
                    )));
                }

                const snaps = await Promise.all(promises);

                // Merge results deduplicating by doc id
                const seen = new Set<string>();
                const rows: RoutineAssignment[] = [];
                for (const snap of snaps) {
                    for (const d of snap.docs) {
                        if (seen.has(d.id)) continue;
                        seen.add(d.id);
                        rows.push({
                            id: d.id,
                            routineTitle: d.data().routineTitle ?? 'Sin título',
                            routineUrl: d.data().routineUrl ?? '',
                            shareId: d.data().shareId ?? '',
                            status: d.data().status ?? 'active',
                            createdAt: d.data().createdAt,
                        });
                    }
                }

                // Sort by createdAt desc
                rows.sort((a, b) => {
                    const ta = a.createdAt?.toDate?.()?.getTime() ?? 0;
                    const tb = b.createdAt?.toDate?.()?.getTime() ?? 0;
                    return tb - ta;
                });

                setRoutines(rows);
                setSelectedRoutineIds(new Set());
            } catch (e) {
                console.error('Error cargando rutinas:', e);
            } finally {
                setLoading(false);
            }
        };
        void fetchRoutines();
    }, [member.id]);

    const toggleStatus = async (routine: RoutineAssignment) => {
        const newStatus = routine.status === 'active' ? 'inactive' : 'active';
        setUpdating(routine.id);
        try {
            await updateDoc(doc(db, 'studentRoutineAssignments', routine.id), { status: newStatus });
            setRoutines(prev => prev.map(r => r.id === routine.id ? { ...r, status: newStatus } : r));
        } finally {
            setUpdating(null);
        }
    };

    const deleteRoutine = async (routine: RoutineAssignment) => {
        if (!confirm(`¿Eliminar la rutina "${routine.routineTitle}"?`)) return;
        setUpdating(routine.id);
        try {
            await deleteDoc(doc(db, 'studentRoutineAssignments', routine.id));
            setRoutines(prev => prev.filter(r => r.id !== routine.id));
            setSelectedRoutineIds(prev => {
                const next = new Set(prev);
                next.delete(routine.id);
                return next;
            });
        } finally {
            setUpdating(null);
        }
    };

    const activeCount = routines.filter(r => r.status === 'active').length;
    const selectedCount = selectedRoutineIds.size;
    const allSelected = routines.length > 0 && selectedCount === routines.length;

    const toggleSelectAll = () => {
        setSelectedRoutineIds(allSelected ? new Set() : new Set(routines.map(r => r.id)));
    };

    const toggleRoutineSelection = (routineId: string) => {
        setSelectedRoutineIds(prev => {
            const next = new Set(prev);
            if (next.has(routineId)) {
                next.delete(routineId);
            } else {
                next.add(routineId);
            }
            return next;
        });
    };

    const deleteSelectedRoutines = async () => {
        if (selectedCount === 0) return;
        if (!confirm(`¿Eliminar ${selectedCount} rutina${selectedCount !== 1 ? 's' : ''} seleccionada${selectedCount !== 1 ? 's' : ''} de ${member.name}?`)) return;

        setUpdating('bulk-delete');
        try {
            const idsToDelete = Array.from(selectedRoutineIds);
            await Promise.all(idsToDelete.map(id => deleteDoc(doc(db, 'studentRoutineAssignments', id))));
            setRoutines(prev => prev.filter(r => !selectedRoutineIds.has(r.id)));
            setSelectedRoutineIds(new Set());
        } finally {
            setUpdating(null);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-3 sm:items-center sm:p-4">
            <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-xl border border-neutral-800 bg-neutral-900 shadow-2xl sm:max-h-[calc(100dvh-2rem)]">
                {/* Header */}
                <div className="flex items-center justify-between p-5 border-b border-neutral-800">
                    <div>
                        <h2 className="text-white font-bold text-lg flex items-center gap-2">
                            <Dumbbell className="w-5 h-5 text-yellow-400" />
                            Rutinas de {member.name}
                        </h2>
                        <p className="text-gray-500 text-xs mt-0.5">
                            {activeCount} activa{activeCount !== 1 ? 's' : ''} · {routines.length} total
                        </p>
                    </div>
                    <button onClick={onClose} className="text-gray-500 hover:text-white transition-colors">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Content */}
                <div className="p-5 max-h-[60vh] overflow-y-auto space-y-3">
                    {loading ? (
                        <div className="flex items-center justify-center py-10">
                            <Loader2 className="w-6 h-6 animate-spin text-yellow-400" />
                        </div>
                    ) : routines.length === 0 ? (
                        <p className="text-center text-gray-500 py-10 text-sm">
                            Este alumno no tiene rutinas asignadas aún.
                        </p>
                    ) : (
                        <>
                            <div className="flex items-center justify-between gap-3 rounded-lg border border-neutral-800 bg-neutral-950/60 px-4 py-3">
                                <label className="flex items-center gap-2 text-sm text-gray-300 cursor-pointer select-none">
                                    <input
                                        type="checkbox"
                                        checked={allSelected}
                                        onChange={toggleSelectAll}
                                        disabled={updating !== null}
                                        className="h-4 w-4 rounded border-neutral-700 bg-neutral-900 accent-yellow-500"
                                    />
                                    Seleccionar todas
                                </label>
                                <Button
                                    type="button"
                                    onClick={deleteSelectedRoutines}
                                    disabled={selectedCount === 0 || updating !== null}
                                    className="h-8 bg-red-600 hover:bg-red-700 disabled:bg-neutral-800 disabled:text-gray-500"
                                >
                                    {updating === 'bulk-delete' ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Trash className="w-4 h-4 mr-2" />}
                                    Eliminar seleccionadas
                                </Button>
                            </div>

                            {routines.map(routine => (
                            <div
                                key={routine.id}
                                className={cn(
                                    "rounded-lg border p-4 flex items-start justify-between gap-3 transition-opacity",
                                    routine.status === 'active'
                                        ? "border-yellow-500/30 bg-yellow-500/5"
                                        : "border-neutral-700 bg-neutral-800/50 opacity-60"
                                )}
                            >
                                <div className="flex items-start gap-3 flex-1 min-w-0">
                                    <input
                                        type="checkbox"
                                        checked={selectedRoutineIds.has(routine.id)}
                                        onChange={() => toggleRoutineSelection(routine.id)}
                                        disabled={updating !== null}
                                        aria-label={`Seleccionar ${routine.routineTitle}`}
                                        className="mt-1 h-4 w-4 rounded border-neutral-700 bg-neutral-900 accent-yellow-500 shrink-0"
                                    />
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2 mb-1">
                                            <span className={cn(
                                                "text-xs font-bold px-2 py-0.5 rounded-full",
                                                routine.status === 'active'
                                                    ? "bg-green-500/20 text-green-400"
                                                    : "bg-neutral-700 text-gray-500"
                                            )}>
                                                {routine.status === 'active' ? 'Activa' : 'Inactiva'}
                                            </span>
                                            <span className="text-gray-500 text-xs">
                                                {routine.createdAt?.toDate
                                                    ? routine.createdAt.toDate().toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' })
                                                    : 'Reciente'}
                                            </span>
                                        </div>
                                        <p className="text-white text-sm font-medium truncate">{routine.routineTitle}</p>
                                        {routine.routineUrl && (
                                            <a
                                                href={routine.routineUrl}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="text-blue-400 hover:text-blue-300 text-xs flex items-center gap-1 mt-1 truncate"
                                            >
                                                <ExternalLink className="w-3 h-3 shrink-0" />
                                                Ver rutina
                                            </a>
                                        )}
                                    </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    <button
                                        onClick={() => toggleStatus(routine)}
                                        disabled={updating !== null}
                                        title={routine.status === 'active' ? 'Desactivar' : 'Activar'}
                                        className="p-1.5 rounded-md hover:bg-neutral-700 transition-colors"
                                    >
                                        {updating === routine.id
                                            ? <Loader2 className="w-4 h-4 animate-spin text-gray-400" />
                                            : routine.status === 'active'
                                                ? <ToggleRight className="w-5 h-5 text-green-400" />
                                                : <ToggleLeft className="w-5 h-5 text-gray-500" />
                                        }
                                    </button>
                                    <button
                                        onClick={() => deleteRoutine(routine)}
                                        disabled={updating !== null}
                                        title="Eliminar"
                                        className="p-1.5 rounded-md hover:bg-neutral-700 transition-colors text-red-500 hover:text-red-400"
                                    >
                                        <Trash className="w-4 h-4" />
                                    </button>
                                </div>
                            </div>
                            ))}
                        </>
                    )}
                </div>

                <div className="p-4 border-t border-neutral-800">
                    <p className="text-gray-500 text-xs">
                        Solo las rutinas <span className="text-green-400 font-medium">activas</span> son entregadas por Sofía al alumno.
                    </p>
                </div>
            </div>
        </div>
    );
}

function MemberActionsMenu({
    member,
    onAction,
    isDeleting = false
}: {
    member: Member;
    onAction: (action: 'payment' | 'cashPayment' | 'edit' | 'delete' | 'routines', member: Member) => void;
    isDeleting?: boolean;
}) {
    const [isOpen, setIsOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        function handleClickOutside(event: MouseEvent) {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
        };
    }, []);

    const handleClick = (action: 'payment' | 'cashPayment' | 'edit' | 'delete' | 'routines') => {
        onAction(action, member);
        setIsOpen(false);
    };

    return (
        <div className="relative" ref={menuRef}>
            <button
                type="button"
                onClick={() => setIsOpen(!isOpen)}
                aria-label={`Más acciones para ${member.name}`}
                aria-expanded={isOpen}
                className="grid h-9 w-9 place-items-center rounded-lg text-gray-500 transition-colors hover:bg-neutral-800 hover:text-white focus:outline-none focus:ring-2 focus:ring-green-500"
            >
                <MoreHorizontal className="h-5 w-5" />
            </button>

            {isOpen && (
                <div role="menu" className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-50 rounded-xl border border-white/10 bg-neutral-900 p-1.5 shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:mt-1 sm:w-52 sm:rounded-lg">
                    <button
                        onClick={() => handleClick('routines')}
                        className="w-full text-left px-3 py-2 text-sm text-yellow-400 hover:bg-neutral-800 flex items-center gap-2"
                    >
                        <Dumbbell className="w-4 h-4" />
                        Ver Rutinas
                    </button>
                    <button
                        onClick={() => handleClick('cashPayment')}
                        className="w-full text-left px-3 py-2 text-sm text-yellow-400 hover:bg-neutral-800 flex items-center gap-2"
                    >
                        <Banknote className="w-4 h-4" />
                        Registrar Pago Efectivo
                    </button>
                    <button
                        onClick={() => handleClick('payment')}
                        className="w-full text-left px-3 py-2 text-sm text-green-500 hover:bg-neutral-800 flex items-center gap-2"
                    >
                        <CreditCard className="w-4 h-4" />
                        Generar Pago (Stripe)
                    </button>
                    <button
                        onClick={() => handleClick('edit')}
                        className="w-full text-left px-3 py-2 text-sm text-gray-300 hover:bg-neutral-800 flex items-center gap-2"
                    >
                        <Edit className="w-4 h-4" />
                        Editar
                    </button>
                    <button
                        onClick={() => handleClick('delete')}
                        disabled={isDeleting}
                        className="w-full text-left px-3 py-2 text-sm text-red-500 hover:bg-neutral-800 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {isDeleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash className="w-4 h-4" />}
                        {isDeleting ? 'Eliminando...' : 'Eliminar'}
                    </button>
                </div>
            )}
        </div>
    );
}

function MemberDetailsSheet({
    member,
    onClose,
    onEdit,
    onPayment,
    onRenew
}: {
    member: Member;
    onClose: () => void;
    onEdit: () => void;
    onPayment: () => void;
    onRenew: () => void;
}) {
    const financials = getMemberFinancials(member);
    const whatsappNumber = getWhatsAppNumber(member.phone);
    const statusLabel = member.status === 'active' ? 'Activo' : member.status === 'overdue' ? 'Vencido' : 'Inactivo';
    const [reminderPreview, setReminderPreview] = useState<{ phone: string; content: string } | null>(null);
    const [sendingReminder, setSendingReminder] = useState(false);
    const [reminderError, setReminderError] = useState('');
    const reminderSendingRef = useRef(false);
    const reminderText = buildManualReminder({
        name: member.name,
        balance: financials.totalDebt,
        overdue: member.status === 'overdue',
        endDate: member.expirationDateObj ? formatLocalDateInput(member.expirationDateObj) : undefined
    });
    const openReminder = () => {
        if (!reminderText || reminderSendingRef.current) return;
        setReminderError('');
        setReminderPreview({ phone: member.phone || '', content: reminderText });
    };
    const closeReminder = () => {
        if (reminderSendingRef.current) return;
        setReminderPreview(null);
        setReminderError('');
    };
    const confirmReminder = async () => {
        if (!reminderPreview || reminderSendingRef.current) return;
        if (!reminderText) {
            setReminderError('La ficha ya no tiene saldo pendiente ni membresía vencida. Cierra este recordatorio y revisa los datos actualizados.');
            return;
        }
        if (reminderPreview.content !== reminderText || reminderPreview.phone !== (member.phone || '')) {
            setReminderPreview({ phone: member.phone || '', content: reminderText });
            setReminderError('La ficha cambió. Revisa el recordatorio actualizado y confirma de nuevo antes de enviarlo.');
            return;
        }
        if (!reminderPreview.phone.trim()) {
            setReminderError('No hay teléfono registrado. Corrige la ficha antes de enviar el recordatorio.');
            return;
        }
        reminderSendingRef.current = true;
        setSendingReminder(true);
        setReminderError('');
        try {
            await sendDashboardWhatsAppMessage(reminderPreview);
            setReminderPreview(null);
            alert('Recordatorio enviado por WhatsApp. Puedes revisarlo en Mensajes.');
        } catch (error) {
            const detail = error instanceof Error ? error.message : 'Error de conexión.';
            setReminderError(`No se pudo confirmar el envío. ${detail} Revisa Mensajes antes de volver a enviar; no se modificó ningún pago.`);
        } finally {
            reminderSendingRef.current = false;
            setSendingReminder(false);
        }
    };
    const closeDetailsWhenIdle = () => { if (!reminderPreview && !reminderSendingRef.current) onClose(); };

    return (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 sm:items-center sm:p-4" onClick={closeDetailsWhenIdle}>
            <section
                role="dialog"
                aria-modal="true"
                aria-label={`Detalles de ${member.name}`}
                aria-hidden={Boolean(reminderPreview)}
                {...(reminderPreview ? { inert: '' } : {})}
                className="max-h-[88dvh] w-full overflow-y-auto rounded-t-2xl border border-white/10 bg-neutral-900 shadow-2xl sm:max-w-lg sm:rounded-2xl"
                onClick={(event) => event.stopPropagation()}
            >
                <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-white/[0.07] bg-neutral-900/95 px-4 py-4 backdrop-blur">
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="truncate text-lg font-bold text-white">{member.name}</h2>
                            <span className={cn(
                                "rounded-full px-2 py-0.5 text-[10px] font-bold",
                                member.status === 'active'
                                    ? "bg-green-500/10 text-green-400"
                                    : member.status === 'overdue'
                                        ? "bg-amber-500/10 text-amber-400"
                                        : "bg-white/5 text-gray-400"
                            )}>
                                {statusLabel}
                            </span>
                            {financials.totalDebt > 0 && (
                                <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-bold text-red-400">
                                    Con deuda
                                </span>
                            )}
                        </div>
                        <p className="mt-1 text-xs text-gray-500">{member.dni ? `DNI ${member.dni}` : 'DNI no registrado'}</p>
                    </div>
                    <button type="button" aria-label="Cerrar detalles" disabled={sendingReminder || Boolean(reminderPreview)} onClick={closeDetailsWhenIdle} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-gray-500 hover:bg-white/5 hover:text-white">
                        <X className="h-5 w-5" />
                    </button>
                </header>

                <div className="space-y-4 p-4">
                    <div className={cn(
                        "rounded-xl border p-4",
                        financials.totalDebt > 0 ? "border-red-500/25 bg-red-500/[0.07]" : "border-green-500/20 bg-green-500/[0.05]"
                    )}>
                        <div className="flex items-end justify-between gap-3">
                            <div>
                                <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Saldo pendiente</p>
                                <p className={cn("mt-1 text-2xl font-bold tabular-nums", financials.totalDebt > 0 ? "text-red-400" : "text-green-400")}>
                                    S/ {financials.totalDebt.toFixed(2)}
                                </p>
                            </div>
                            <div className="text-right text-xs text-gray-500">
                                <p>Plan: S/ {financials.planPrice.toFixed(2)}</p>
                                <p className="mt-1">Pagado: S/ {financials.amountPaid.toFixed(2)}</p>
                            </div>
                        </div>
                        {financials.futureDebt > 0 && (
                            <div className="mt-3 border-t border-red-500/15 pt-3 text-xs text-amber-300">
                                Renovación futura pendiente: <strong>S/ {financials.futureDebt.toFixed(2)}</strong>
                                {member.futureDebtStartDate ? ` desde ${member.futureDebtStartDate.split('-').reverse().join('/')}` : ''}
                            </div>
                        )}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-lg border border-white/[0.07] bg-neutral-950/40 p-3">
                            <p className="text-[10px] uppercase tracking-wider text-gray-600">Plan</p>
                            <p className="mt-1 text-sm font-medium text-gray-200">{member.plan || 'Sin plan'}</p>
                        </div>
                        <div className="rounded-lg border border-white/[0.07] bg-neutral-950/40 p-3">
                            <p className="text-[10px] uppercase tracking-wider text-gray-600">Vencimiento</p>
                            <p className="mt-1 text-sm font-medium text-gray-200">{member.expirationDate || 'Sin fecha'}</p>
                        </div>
                        <div className="rounded-lg border border-white/[0.07] bg-neutral-950/40 p-3">
                            <p className="text-[10px] uppercase tracking-wider text-gray-600">Inicio</p>
                            <p className="mt-1 text-sm font-medium text-gray-200">{member.membershipStartDate || member.joinDate}</p>
                        </div>
                        <div className="rounded-lg border border-white/[0.07] bg-neutral-950/40 p-3">
                            <p className="text-[10px] uppercase tracking-wider text-gray-600">Ingreso</p>
                            <p className="mt-1 text-sm font-medium text-gray-200">{member.joinDate}</p>
                        </div>
                    </div>

                    <div className="rounded-xl border border-white/[0.07] bg-neutral-950/30 p-3">
                        <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-gray-600">Contacto</p>
                        <p className="flex items-center gap-2 text-sm text-gray-300"><Phone className="h-4 w-4 text-gray-600" />{member.phone || 'Sin teléfono'}</p>
                        <p className="mt-2 flex min-w-0 items-center gap-2 text-sm text-gray-500"><Mail className="h-4 w-4 shrink-0 text-gray-600" /><span className="truncate">{member.email || 'Sin correo'}</span></p>
                        {whatsappNumber && (
                            <a
                                href={`https://wa.me/${whatsappNumber}`}
                                target="_blank"
                                rel="noreferrer"
                                className="mt-3 flex h-10 items-center justify-center gap-2 rounded-lg bg-[#25D366] px-3 text-sm font-bold text-neutral-950 hover:bg-[#20bd5a] focus:outline-none focus:ring-2 focus:ring-[#25D366] focus:ring-offset-2 focus:ring-offset-neutral-900"
                            >
                                <WhatsAppIcon className="h-4 w-4" />
                                Abrir WhatsApp manual
                            </a>
                        )}
                    </div>

                    {member.membershipHistory && member.membershipHistory.length > 0 && (
                        <div>
                            <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-gray-600">Historial de membresías</p>
                            <div className="max-h-40 space-y-2 overflow-y-auto pr-1">
                                {[...member.membershipHistory].reverse().map((period) => (
                                    <div key={period.id} className="flex items-start justify-between gap-3 rounded-lg border border-white/[0.07] bg-neutral-950/30 p-3">
                                        <div className="min-w-0">
                                            <p className="truncate text-xs font-semibold text-gray-200">{period.plan}</p>
                                            <p className="mt-1 text-[10px] text-gray-600">{period.startDate || 'Sin inicio'} – {period.endDate || 'Sin fin'}</p>
                                        </div>
                                        <span className={cn("shrink-0 text-[10px] font-bold", period.debt > 0 ? "text-red-400" : "text-green-500")}>
                                            {period.debt > 0 ? `Debe S/ ${period.debt.toFixed(2)}` : 'Pagado'}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {member.adminNotes && (
                        <div className="rounded-lg border border-white/[0.07] bg-neutral-950/30 p-3">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-600">Notas administrativas</p>
                            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-gray-400">{member.adminNotes}</p>
                        </div>
                    )}

                    {reminderText && (
                        <button type="button" onClick={openReminder} disabled={sendingReminder} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 text-sm font-semibold text-amber-200 hover:bg-amber-500/15 disabled:opacity-50">
                            <WhatsAppIcon className="h-4 w-4" /> Enviar recordatorio por Bot
                        </button>
                    )}

                    <div className="grid grid-cols-3 gap-2 pb-[max(0rem,env(safe-area-inset-bottom))]">
                        <button type="button" onClick={onPayment} className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-green-600 px-2 text-xs font-semibold text-white hover:bg-green-700">
                            <Banknote className="h-4 w-4" /> Pago
                        </button>
                        <button type="button" onClick={onRenew} className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-neutral-800 px-2 text-xs font-semibold text-gray-200 hover:bg-neutral-700">
                            <CreditCard className="h-4 w-4" /> Renovar
                        </button>
                        <button type="button" onClick={onEdit} className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-neutral-800 px-2 text-xs font-semibold text-gray-200 hover:bg-neutral-700">
                            <Edit className="h-4 w-4" /> Editar
                        </button>
                    </div>
                </div>
            </section>
            {reminderPreview && (
                <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-3" onClick={(event) => { event.stopPropagation(); closeReminder(); }}>
                    <section role="dialog" aria-modal="true" aria-labelledby="manual-reminder-title" onClick={event => event.stopPropagation()}
                        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); closeReminder(); } }}
                        className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl border border-neutral-700 bg-neutral-900 p-4 shadow-2xl sm:p-5">
                        <h2 id="manual-reminder-title" className="text-lg font-bold text-white">Confirmar recordatorio por Bot</h2>
                        <p className="mt-2 text-sm text-gray-400">Se enviará este mensaje por WhatsApp a {reminderPreview.phone || 'teléfono no registrado'}. No se registrará ni modificará ningún pago.</p>
                        <p className="mt-2 text-xs text-gray-400">Saldo pendiente: S/ {financials.totalDebt.toFixed(2)} · Vencimiento: {member.expirationDate || 'No registrado'}</p>
                        <pre className="mt-4 whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border border-white/10 bg-neutral-950 p-3 font-sans text-sm leading-relaxed text-gray-200">{reminderPreview.content}</pre>
                        {reminderError && <p role="alert" className="mt-3 text-sm text-amber-300">{reminderError}</p>}
                        <div className="mt-4 flex gap-2">
                            <button type="button" autoFocus onClick={closeReminder} disabled={sendingReminder} className="min-h-11 flex-1 rounded-lg border border-white/10 px-3 text-sm font-semibold text-gray-300 disabled:opacity-50">Cancelar</button>
                            <button type="button" onClick={() => void confirmReminder()} disabled={sendingReminder || !reminderPreview.phone.trim()} className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-green-600 px-3 text-sm font-semibold text-white disabled:opacity-50">
                                {sendingReminder && <Loader2 className="h-4 w-4 animate-spin" />}
                                {sendingReminder ? 'Enviando…' : reminderError ? 'Volver a enviar' : 'Confirmar envío'}
                            </button>
                        </div>
                    </section>
                </div>
            )}
        </div>
    );
}

function RegistrationVoucherDialog({ voucher, onClose }: { voucher: RegistrationVoucher; onClose: () => void }) {
    const whatsappNumber = getWhatsAppNumber(voucher.phone);
    const whatsappUrl = whatsappNumber
        ? `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(formatRegistrationVoucher(voucher))}`
        : '';

    return (
        <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/75 p-3 sm:items-center" role="presentation">
            <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="registration-success-title"
                className="max-h-[calc(100dvh-1.5rem)] w-full max-w-sm overflow-y-auto rounded-2xl border border-white/10 bg-neutral-900 shadow-2xl"
            >
                <div className="border-b border-white/[0.07] px-4 py-4">
                    <div className="flex items-start gap-3">
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-green-500/15 text-green-400">
                            <CheckCircle2 className="h-6 w-6" />
                        </span>
                        <div className="min-w-0 flex-1">
                            <h2 id="registration-success-title" className="text-lg font-bold text-white">Matrícula y pago registrados</h2>
                            <p className="mt-0.5 truncate text-sm text-gray-400">{voucher.memberName}</p>
                        </div>
                        <button type="button" onClick={onClose} aria-label="Cerrar" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-gray-500 hover:bg-white/5 hover:text-white">
                            <X className="h-5 w-5" />
                        </button>
                    </div>
                </div>

                <div className="space-y-4 p-4">
                    {voucher.deliveryMessage && <p role="status" className="rounded-xl border border-white/10 bg-neutral-950/40 p-3 text-sm text-gray-200">{voucher.deliveryMessage}</p>}
                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.07] bg-neutral-950/40 p-3">
                        <div>
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-600">Pago</p>
                            <p className="mt-1 text-xl font-bold tabular-nums text-green-400">S/ {voucher.amount.toFixed(2)}</p>
                        </div>
                        <div className="text-right">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-600">Método</p>
                            <p className="mt-1 text-sm font-semibold text-white">{voucher.method}</p>
                            <p className="mt-0.5 text-[10px] text-gray-600">{voucher.invoice}</p>
                        </div>
                    </div>

                    <div className="rounded-xl border border-white/[0.07] bg-black/30 p-3">
                        <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-gray-400">
                            <Receipt className="h-4 w-4 text-green-400" /> Vista previa del voucher
                        </div>
                        <pre className="whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-gray-300">{formatRegistrationVoucher(voucher)}</pre>
                    </div>

                    {whatsappUrl ? (
                        <a
                            href={whatsappUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] px-4 text-sm font-bold text-neutral-950 transition-colors hover:bg-[#20bd5a] focus:outline-none focus:ring-2 focus:ring-[#25D366]/60"
                        >
                            <WhatsAppIcon className="h-5 w-5" />
                            Compartir copia desde mi WhatsApp (opcional)
                        </a>
                    ) : (
                        <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-300">
                            El cliente no tiene un teléfono válido para abrir WhatsApp.
                        </div>
                    )}
                    <p className="text-center text-[10px] leading-relaxed text-gray-500">El Bot intenta enviar el voucher automáticamente al registrar el pago. Compartir otra copia desde tu WhatsApp es opcional y no registra otro pago.</p>
                    <button type="button" onClick={onClose} className="min-h-11 w-full rounded-xl border border-white/10 bg-neutral-800 px-4 text-sm font-semibold text-gray-200 hover:bg-neutral-700">
                        Finalizar
                    </button>
                </div>
            </section>
        </div>
    );
}

export function MembersPage() {
    const [members, setMembers] = useState<Member[]>([]);
    const [searchTerm, setSearchTerm] = useState('');
    const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'overdue' | 'inactive'>('all');
    const [showDebtorsOnly, setShowDebtorsOnly] = useState(false);
    const [currentPage, setCurrentPage] = useState(1);
    const [detailMemberId, setDetailMemberId] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [deletingMemberId, setDeletingMemberId] = useState<string | null>(null);

    // Modal State
    const [modalMode, setModalMode] = useState<'create' | 'edit' | 'none'>('none');
    const [selectedMember, setSelectedMember] = useState<Member | undefined>(undefined);
    const [showPaymentModal, setShowPaymentModal] = useState(false);
    const [showCashPaymentModal, setShowCashPaymentModal] = useState(false);
    const [cashPaymentStartsWithRenewal, setCashPaymentStartsWithRenewal] = useState(false);
    const [showRoutinesModal, setShowRoutinesModal] = useState(false);
    const [registrationVoucher, setRegistrationVoucher] = useState<RegistrationVoucher | null>(null);

    // Real-time Firestore Subscription
    useEffect(() => {
        const q = query(collection(db, 'members'), orderBy('createdAt', 'desc'));
        const unsubscribe = onSnapshot(q, (snapshot) => {
            const fetchedMembers: Member[] = snapshot.docs.map(doc => {
                const data = doc.data();
                // Calculate Expiration
                let expirationDate = 'Sin fecha';
                const created = data.createdAt?.toDate ? data.createdAt.toDate() : new Date();
                const planName = (data.plan || '').toLowerCase();

                let expDateObj = new Date(); // Default

                const canonicalEndDate = parseLocalDateInput(data.endDate);
                if (canonicalEndDate) {
                    // The scheduler and bot use this date-only field as the source of truth.
                    expDateObj = canonicalEndDate;
                } else if (data.expirationDate?.toDate) {
                    expDateObj = data.expirationDate.toDate();
                } else {
                    // Legacy fallback with the same inclusive day count used on renewal.
                    expDateObj = new Date(created);
                    expDateObj.setDate(expDateObj.getDate() + getPlanDays(planName) - 1);
                }

                expirationDate = expDateObj.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
                const membershipStartDateObj = parseLocalDateInput(data.startDate) || created;
                const membershipStartDate = membershipStartDateObj.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });

                const storedStatus = data.status || 'active';
                const computedStatus = getMembershipStatus(expDateObj, storedStatus);

                return {
                    id: doc.id,
                    name: data.name || 'Sin Nombre',
                    dni: data.dni || '',
                    email: data.email || '',
                    phone: data.phone || '',
                    plan: data.plan || '',
                    joinDate: data.createdAt?.toDate().toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' }) || 'Reciente',
                    membershipStartDate,
                    membershipStartDateInput: data.startDate || formatLocalDateInput(membershipStartDateObj),
                    status: computedStatus as Member['status'],
                    avatarColor: `bg-${['green', 'blue', 'purple', 'orange', 'pink'][Math.floor(Math.random() * 5)]}-600`,
                    amountPaid: data.amountPaid,
                    planPrice: data.planPrice,
                    debt: data.debt,
                    futureDebt: data.futureDebt,
                    futureDebtStartDate: data.futureDebtStartDate,
                    futureDebtPlan: data.futureDebtPlan,
                    futureDebtPlanPrice: data.futureDebtPlanPrice,
                    expirationDate,
                    expirationDateObj: expDateObj,
                    rawJoinDate: data.createdAt,
                    membershipHistory: normalizeMembershipHistory(data.membershipHistory),
                    adminNotes: data.adminNotes || '',
                    diet: data.diet || ''
                };
            });
            setMembers(fetchedMembers);
            setLoading(false);
        });

        return () => unsubscribe();
    }, []);

    // Handlers
    const handleAction = (action: 'payment' | 'cashPayment' | 'edit' | 'delete' | 'routines', member: Member) => {
        if (action === 'routines') {
            setSelectedMember(member);
            setShowRoutinesModal(true);
        } else if (action === 'payment') {
            setSelectedMember(member);
            setShowPaymentModal(true);
        } else if (action === 'cashPayment') {
            setSelectedMember(member);
            setCashPaymentStartsWithRenewal(false);
            setShowCashPaymentModal(true);
        } else if (action === 'edit') {
            setSelectedMember(member);
            setModalMode('edit');
        } else if (action === 'delete') {
            if (confirm(`¿Estás seguro de que quieres eliminar a ${member.name}?`)) {
                setDeletingMemberId(member.id);
                deleteDoc(doc(db, 'members', member.id))
                    .catch((error) => {
                        console.error("Error deleting member:", error);
                        alert("No se pudo eliminar el miembro. Intenta nuevamente.");
                    })
                    .finally(() => setDeletingMemberId(null));
            }
        }
    };

    const handleUseExistingMember = (existingMember: Member, action: 'edit' | 'renew') => {
        setSelectedMember(existingMember);
        if (action === 'edit') {
            setModalMode('edit');
            return;
        }

        setModalMode('none');
        setCashPaymentStartsWithRenewal(true);
        setShowCashPaymentModal(true);
    };

    const handleCashPayment = async (amount: number, method: string, renewalData?: { plan: string; planPrice: number; startDate: Date }, combined = false) => {
        if (!selectedMember) return;
        const memberRef = doc(db, 'members', selectedMember.id);
        const memberSnap = await getDoc(memberRef);
        if (!memberSnap.exists()) throw new Error('El miembro ya no existe.');
        const currentMemberData = memberSnap.data();
        if (!Number.isFinite(amount) || amount < 0 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6) {
            throw new Error('El importe debe ser válido y tener como máximo dos decimales.');
        }
        const roundMoney = (value: number) => Math.round(value * 100) / 100;
        const outstandingDebt = roundMoney(Math.max(0, Number(currentMemberData.debt) || 0,
            (Number(currentMemberData.planPrice) || 0) - (Number(currentMemberData.amountPaid) || 0)));
        const freshMember: Member = {
            ...selectedMember,
            ...currentMemberData,
            id: selectedMember.id,
            membershipStartDateInput: String(currentMemberData.startDate || ''),
            expirationDateObj: currentMemberData.expirationDate?.toDate?.()
        };
        const currentHistory = normalizeMembershipHistory(currentMemberData.membershipHistory);
        const today = new Date();

        const methodMap: Record<string, string> = {
            efectivo: 'Efectivo',
            transferencia: 'Transferencia',
            yape: 'Yape / Plin'
        };

        const paymentRef = amount > 0 ? doc(collection(db, 'payments')) : null;
        const debtAmount = renewalData && combined ? outstandingDebt : 0;
        const membershipAmount = roundMoney(amount - debtAmount);
        const debtPaymentRef = debtAmount > 0 ? doc(collection(db, 'payments')) : null;
        const paymentGroupId = debtPaymentRef && paymentRef ? paymentRef.id : undefined;
        let debtPaymentRecord: MembershipPaymentRecord | undefined;
        const receiptSnapshot: ReceiptSnapshot = {
            version: 1,
            reference: paymentRef ? `BOL-${paymentRef.id.substring(0, 6).toUpperCase()}` : '',
            memberName: String(currentMemberData.name || selectedMember.name),
            date: today.toISOString(),
            amount,
            method: methodMap[method] || method,
            kind: renewalData ? 'membership' : 'debt',
            concept: renewalData?.plan || 'Pago de deuda',
            ...(paymentGroupId ? { paymentGroupId } : {})
        };
        let updateData: Record<string, any>;

        if (renewalData) {
            if (!Number.isFinite(renewalData.planPrice) || renewalData.planPrice <= 0 || Number.isNaN(renewalData.startDate.getTime())) {
                throw new Error('El precio o la fecha de renovación no son válidos.');
            }
            if (membershipAmount < 0 || membershipAmount > renewalData.planPrice || (combined && membershipAmount <= 0)) {
                throw new Error('El abono al nuevo plan debe ser positivo para un cobro combinado y no superar el precio del plan.');
            }
            if (combined && outstandingDebt !== roundMoney(getMemberFinancials(selectedMember).currentDebt)) {
                throw new Error('La deuda cambió desde que abriste el formulario. Ciérralo y revisa el desglose actualizado antes de cobrar.');
            }
            if (outstandingDebt > 0 && !combined) {
                alert(`Primero registra el pago de la deuda anterior (S/ ${outstandingDebt.toFixed(2)}). La renovación no incluye ni cancela esa deuda.`);
                return;
            }
            const existingFutureDebt = Math.max(0, Number(currentMemberData.futureDebt) || 0);
            const existingFuturePeriod = currentHistory.find((period) => period.status === 'future');
            const existingFutureStartStr = String(currentMemberData.futureDebtStartDate || existingFuturePeriod?.startDate || '');
            const existingFutureStart = parseLocalDateInput(existingFutureStartStr);
            const todayStart = new Date(today);
            todayStart.setHours(0, 0, 0, 0);

            if (existingFuturePeriod || (existingFutureStart && existingFutureStart > todayStart)) {
                const balanceText = existingFutureDebt > 0 ? ` con saldo pendiente de S/ ${existingFutureDebt.toFixed(2)}` : ' ya pagada';
                alert(`Ya existe una renovacion futura${balanceText} desde ${existingFutureStartStr || 'la fecha registrada'}. Activa, cancela o revisa esa renovacion antes de crear otra.`);
                return;
            }

            const newEndDate = new Date(renewalData.startDate);
            // Keep manual renewals aligned with the backend's inclusive 30/60/90-day periods.
            newEndDate.setDate(newEndDate.getDate() + getPlanDays(renewalData.plan) - 1);

            const startStr = formatLocalDateInput(renewalData.startDate);
            const endStr = formatLocalDateInput(newEndDate);
            const newDebt = roundMoney(Math.max(0, renewalData.planPrice - membershipAmount));
            const renewalStart = new Date(renewalData.startDate);
            renewalStart.setHours(0, 0, 0, 0);
            const isFutureRenewal = renewalStart > todayStart;
            const membershipPeriodId = `membership_${selectedMember.id}_${startStr}_${Date.now()}`;
            Object.assign(receiptSnapshot, {
                membershipPeriodId,
                amount: membershipAmount,
                remainingBalance: newDebt,
                planPrice: renewalData.planPrice,
                startDate: startStr,
                endDate: endStr
            });
            const renewalPayment: MembershipPaymentRecord[] = paymentRef ? [{
                paymentId: paymentRef.id,
                membershipPeriodId,
                ...(paymentGroupId ? { paymentGroupId } : {}),
                receiptSnapshot,
                amount: membershipAmount,
                method,
                date: today.toISOString(),
                type: isFutureRenewal ? 'future_renewal_advance' : 'renewal_payment'
            }] : [];
            let settledHistory = [...currentHistory];
            if (debtPaymentRef) {
                // A combined payment cancels the old balance explicitly; never apply its total to the new plan.
                const debtPeriods = settledHistory.filter(period => period.debt > 0 && period.status !== 'future');
                if (debtPeriods.length > 1) {
                    throw new Error('Hay deudas en varios períodos. Revísalas antes de combinar el cobro.');
                }
                let debtIndex = settledHistory.findIndex(period => roundMoney(period.debt) === debtAmount && period.status !== 'future');
                if (debtIndex < 0) {
                    if (settledHistory.some(period => period.debt > 0 && period.status !== 'future')) {
                        throw new Error('La deuda del historial no coincide con el saldo actual. Revisa la ficha antes de combinar cobros.');
                    }
                    settledHistory.push(buildLegacyMembershipPeriod(freshMember, debtAmount));
                    debtIndex = settledHistory.length - 1;
                }
                const oldPeriod = settledHistory[debtIndex];
                const debtReceipt: ReceiptSnapshot = {
                    ...receiptSnapshot,
                    reference: `BOL-${debtPaymentRef.id.substring(0, 6).toUpperCase()}`,
                    membershipPeriodId: oldPeriod.id,
                    amount: debtAmount,
                    kind: 'debt',
                    concept: 'Pago de deuda',
                    remainingBalance: 0,
                    planPrice: oldPeriod.planPrice,
                    startDate: oldPeriod.startDate,
                    endDate: oldPeriod.endDate
                };
                debtPaymentRecord = {
                    paymentId: debtPaymentRef.id,
                    membershipPeriodId: oldPeriod.id,
                    ...(paymentGroupId ? { paymentGroupId } : {}),
                    receiptSnapshot: debtReceipt,
                    amount: debtAmount,
                    method,
                    date: today.toISOString(),
                    type: 'debt_payment'
                };
                settledHistory[debtIndex] = {
                    ...oldPeriod,
                    amountPaid: roundMoney(oldPeriod.amountPaid + debtAmount),
                    debt: 0,
                    status: 'closed',
                    payments: [...oldPeriod.payments, debtPaymentRecord]
                };
            }
            const nextHistory: MembershipPeriod[] = [
                ...settledHistory.map((period) => period.status === 'active' ? { ...period, status: 'closed' as const } : period),
                {
                    id: membershipPeriodId,
                    plan: renewalData.plan,
                    startDate: startStr,
                    endDate: endStr,
                    planPrice: renewalData.planPrice,
                    amountPaid: membershipAmount,
                    debt: newDebt,
                    status: isFutureRenewal ? 'future' : 'active',
                    payments: renewalPayment,
                    createdAt: today.toISOString()
                }
            ];

            updateData = {
                status: 'active',
                plan: renewalData.plan,
                planPrice: renewalData.planPrice,
                amountPaid: membershipAmount,
                debt: isFutureRenewal ? 0 : newDebt,
                futureDebt: isFutureRenewal ? newDebt : 0,
                futureDebtStartDate: isFutureRenewal ? startStr : '',
                futureDebtPlan: isFutureRenewal ? renewalData.plan : '',
                futureDebtPlanPrice: isFutureRenewal ? renewalData.planPrice : 0,
                startDate: startStr,
                endDate: endStr,
                expirationDate: newEndDate,
                membershipHistory: nextHistory,
                assistantMemory: {
                    ...(currentMemberData.assistantMemory || {}),
                    renewalIntent: null,
                    renewalIntentText: null,
                    renewalIntentAt: null,
                    renewalFollowupSentAt: null,
                    updatedAt: today.toISOString()
                },
                ...(renewalPayment.length > 0 ? {
                    payments: arrayUnion(...(debtPaymentRecord ? [debtPaymentRecord] : []), ...renewalPayment)
                } : {}),
                updatedAt: serverTimestamp()
            };
        } else {
            const prevPaid = Number(currentMemberData.amountPaid) || 0;
            const pendingDebt = outstandingDebt;
            if (combined || amount <= 0 || amount > pendingDebt) {
                alert(`El pago de deuda no puede superar S/ ${pendingDebt.toFixed(2)}. Para cobrar más, usa Renovar membresía.`);
                return;
            }
            const newTotalPaid = roundMoney(prevPaid + amount);
            const newDebt = roundMoney(Math.max(0, pendingDebt - amount));
            let nextHistory = currentHistory.length > 0 ? [...currentHistory] : [buildLegacyMembershipPeriod(freshMember, pendingDebt)];
            const activeIndex = [...nextHistory].reverse().findIndex((period) => period.debt > 0
                && (period.status !== 'future' || period.startDate <= formatLocalDateInput(today)));
            if (activeIndex < 0) {
                nextHistory.push(buildLegacyMembershipPeriod(freshMember, pendingDebt));
            }
            const historyIndex = activeIndex >= 0 ? nextHistory.length - 1 - activeIndex : nextHistory.length - 1;
            if (roundMoney(nextHistory[historyIndex].debt) !== pendingDebt) {
                throw new Error('La deuda del historial no coincide con el saldo actual. Revisa la ficha antes de cobrar.');
            }
            const paidPeriod = nextHistory[historyIndex];
            Object.assign(receiptSnapshot, {
                membershipPeriodId: paidPeriod.id,
                remainingBalance: newDebt,
                planPrice: paidPeriod.planPrice,
                startDate: paidPeriod.startDate,
                endDate: paidPeriod.endDate
            });
            const paymentRecord: MembershipPaymentRecord = {
                membershipPeriodId: paidPeriod.id,
                ...(paymentRef ? { paymentId: paymentRef.id, receiptSnapshot } : {}),
                amount,
                method,
                date: today.toISOString(),
                type: 'debt_payment'
            };
            nextHistory = nextHistory.map((period, index) => {
                if (index !== historyIndex) return period;
                const nextAmountPaid = Number(period.amountPaid || 0) + amount;
                const nextDebt = Math.max(0, Number(period.debt || pendingDebt) - amount);
                return {
                    ...period,
                    amountPaid: nextAmountPaid,
                    debt: nextDebt,
                    status: nextDebt > 0 ? period.status : 'closed',
                    payments: [...(period.payments || []), paymentRecord]
                };
            });
            const previousFutureDebt = Math.max(0, Number(currentMemberData.futureDebt) || 0);
            const futureDebtDate = currentMemberData.futureDebtStartDate ? new Date(`${currentMemberData.futureDebtStartDate}T00:00:00`) : null;
            const todayStart = new Date(today);
            todayStart.setHours(0, 0, 0, 0);
            const isExpiredFutureDebt = !!futureDebtDate && futureDebtDate <= todayStart;
            const nextFutureDebt = isExpiredFutureDebt ? Math.min(previousFutureDebt, newDebt) : previousFutureDebt;

            const expirationStart = freshMember.expirationDateObj ? new Date(freshMember.expirationDateObj) : null;
            expirationStart?.setHours(0, 0, 0, 0);
            const currentStatus = expirationStart ? getMembershipStatus(expirationStart, currentMemberData.status) : 'active';

            updateData = {
                status: currentStatus,
                amountPaid: newTotalPaid,
                debt: newDebt,
                membershipHistory: nextHistory,
                futureDebt: nextFutureDebt,
                futureDebtStartDate: nextFutureDebt > 0 ? currentMemberData.futureDebtStartDate || '' : '',
                futureDebtPlan: nextFutureDebt > 0 ? currentMemberData.futureDebtPlan || '' : '',
                futureDebtPlanPrice: nextFutureDebt > 0 ? currentMemberData.futureDebtPlanPrice || 0 : 0,
                payments: arrayUnion({ ...paymentRecord, concept: 'Pago de deuda' }),
                updatedAt: serverTimestamp()
            };
        }

        const batch = writeBatch(db);
        batch.update(memberRef, updateData);

        if (paymentRef) {
            batch.set(paymentRef, {
                paymentId: paymentRef.id,
                membershipPeriodId: receiptSnapshot.membershipPeriodId,
                receiptSnapshot,
                memberName: receiptSnapshot.memberName,
                memberId: selectedMember.id,
                concept: receiptSnapshot.concept,
                amount: receiptSnapshot.amount,
                ...(paymentGroupId ? { paymentGroupId } : {}),
                method: methodMap[method] || method,
                invoiceType: 'Boleta',
                paymentType: renewalData ? 'renewal_payment' : 'debt_payment',
                date: today,
                createdAt: serverTimestamp()
            });
        }

        if (debtPaymentRef && debtPaymentRecord?.receiptSnapshot) {
            batch.set(debtPaymentRef, {
                paymentId: debtPaymentRef.id,
                membershipPeriodId: debtPaymentRecord.membershipPeriodId,
                receiptSnapshot: debtPaymentRecord.receiptSnapshot,
                paymentGroupId,
                memberName: receiptSnapshot.memberName,
                memberId: selectedMember.id,
                concept: 'Pago de deuda',
                amount: debtAmount,
                method: receiptSnapshot.method,
                invoiceType: 'Boleta',
                paymentType: 'debt_payment',
                date: today,
                createdAt: serverTimestamp()
            });
        }
        await batch.commit();

        // WhatsApp is strictly post-commit. A delivery failure must never make the saved
        // payment look unsaved or leave a registration form available to retry it.
        try {
            const receipts = paymentRef ? [
                ...(debtPaymentRecord?.receiptSnapshot ? [debtPaymentRecord.receiptSnapshot] : []),
                receiptSnapshot
            ] : [];
            const result = await notifySavedPaymentVoucher(currentMemberData.phone, receipts);
            alert(result.message);
        } catch (error) {
            console.error('Error notificando un pago ya registrado:', error);
            alert('Pago registrado. No se pudo enviar el voucher por WhatsApp. No vuelvas a registrar el pago; puedes reenviar el voucher desde Pagos.');
        } finally {
            setShowCashPaymentModal(false);
            setCashPaymentStartsWithRenewal(false);
            setSelectedMember(undefined);
        }
    };

    const handleCreateOrUpdateMember = async (data: any): Promise<boolean> => {
        try {
            const identitySnapshot = await getDocs(collection(db, 'members'));
            const registeredIdentities = identitySnapshot.docs.map((memberDoc) => ({
                id: memberDoc.id,
                dni: String(memberDoc.data().dni || ''),
                phone: String(memberDoc.data().phone || '')
            }));
            const duplicate = findDuplicateIdentity(registeredIdentities, data.dni, data.phone, data.id);

            if (duplicate) {
                alert('No se guardó la ficha porque ya existe un miembro con el mismo DNI o teléfono. Usa la ficha existente para editar o renovar.');
                return false;
            }

            // Fix Date Timezone Issue for Expiration
            const [y, m, d] = data.expirationDateStr ? data.expirationDateStr.split('-').map(Number) : [0, 0, 0];
            const expirationDateObj = data.expirationDateStr ? new Date(y, m - 1, d) : null;

            // Fix Date Timezone Issue for Join Date (createdAt)
            const [jy, jm, jd] = data.joinDateStr ? data.joinDateStr.split('-').map(Number) : [0, 0, 0];
            const joinDateObj = data.joinDateStr ? new Date(jy, jm - 1, jd) : new Date();
            const membershipStartDateStr = data.membershipStartDateStr || data.joinDateStr || '';
            const currentDebt = Math.max(0, Number(data.debt) || 0);
            const registrationDate = new Date();
            const initialAmountPaid = Math.max(0, Number(data.amountPaid) || 0);
            const initialPaymentMethod = PAYMENT_METHOD_LABELS[data.paymentMethod] || 'Efectivo';
            const initialPayment: MembershipPaymentRecord | null = modalMode === 'create' && initialAmountPaid > 0 ? {
                amount: initialAmountPaid,
                method: initialPaymentMethod,
                date: registrationDate.toISOString(),
                type: 'initial_membership_payment'
            } : null;
            const currentMembershipPeriod: MembershipPeriod = {
                id: `membership_${data.id || 'new'}_${membershipStartDateStr || Date.now()}`,
                plan: data.plan,
                startDate: membershipStartDateStr,
                endDate: data.expirationDateStr || '',
                planPrice: Number(data.planPrice) || 0,
                amountPaid: initialAmountPaid,
                debt: currentDebt,
                status: data.status === 'active' ? 'active' : 'closed',
                payments: initialPayment ? [initialPayment] : [],
                createdAt: registrationDate.toISOString()
            };

            if (modalMode === 'create') {
                const memberRef = doc(collection(db, 'members'));
                const paymentRef = initialPayment ? doc(collection(db, 'payments')) : null;
                const invoice = paymentRef ? `BOL-${paymentRef.id.substring(0, 6).toUpperCase()}` : '';
                const membershipPeriodId = `membership_${memberRef.id}_${membershipStartDateStr || Date.now()}`;
                if (initialPayment && paymentRef) {
                    initialPayment.paymentId = paymentRef.id;
                    initialPayment.membershipPeriodId = membershipPeriodId;
                    initialPayment.receiptSnapshot = {
                        version: 1,
                        reference: invoice,
                        membershipPeriodId,
                        memberName: data.name,
                        date: registrationDate.toISOString(),
                        amount: initialAmountPaid,
                        method: initialPaymentMethod,
                        kind: 'membership',
                        concept: data.plan,
                        remainingBalance: currentDebt,
                        planPrice: Number(data.planPrice) || 0,
                        startDate: membershipStartDateStr,
                        endDate: data.expirationDateStr || ''
                    };
                }
                const batch = writeBatch(db);
                const membershipPeriod = {
                    ...currentMembershipPeriod,
                    id: membershipPeriodId
                };

                batch.set(memberRef, {
                    name: data.name,
                    dni: data.dni || '',
                    dniNormalized: normalizeDni(data.dni),
                    email: data.email,
                    phone: data.phone,
                    phoneNormalized: normalizePhone(data.phone),
                    plan: data.plan,
                    status: data.status,
                    amountPaid: initialAmountPaid,
                    planPrice: data.planPrice,
                    debt: currentDebt,
                    startDate: membershipStartDateStr,
                    endDate: data.expirationDateStr || '',
                    expirationDate: expirationDateObj,
                    createdAt: joinDateObj,
                    membershipHistory: [membershipPeriod],
                    payments: initialPayment ? [initialPayment] : [],
                    adminNotes: data.adminNotes || '',
                    diet: data.diet || '',
                    ...(data.trainingProfile ? { trainingProfile: data.trainingProfile } : {})
                });

                if (paymentRef && initialPayment) {
                    batch.set(paymentRef, {
                        paymentId: paymentRef.id,
                        membershipPeriodId,
                        receiptSnapshot: initialPayment.receiptSnapshot,
                        memberName: data.name,
                        memberId: memberRef.id,
                        phone: data.phone,
                        concept: data.plan,
                        amount: initialAmountPaid,
                        method: initialPaymentMethod,
                        invoiceType: 'Boleta',
                        paymentType: 'initial_membership_payment',
                        status: 'Pagado',
                        date: registrationDate,
                        createdAt: serverTimestamp()
                    });
                }

                await batch.commit();

                if (initialPayment?.receiptSnapshot && paymentRef) {
                    // The member and payment already exist. Never propagate a WhatsApp
                    // failure into the outer save catch (which would invite a duplicate).
                    let deliveryMessage: string;
                    try {
                        const result = await notifySavedPaymentVoucher(data.phone, [initialPayment.receiptSnapshot]);
                        deliveryMessage = result.message;
                    } catch (error) {
                        console.error('Error notificando el pago inicial ya registrado:', error);
                        deliveryMessage = 'Pago registrado. No se pudo enviar el voucher por WhatsApp. No vuelvas a registrar el pago; puedes reenviar el voucher desde Pagos.';
                    }
                    setRegistrationVoucher({
                        deliveryMessage,
                        receiptSnapshot: initialPayment.receiptSnapshot,
                        memberName: data.name,
                        phone: data.phone,
                        plan: data.plan,
                        amount: initialAmountPaid,
                        method: initialPaymentMethod,
                        date: registrationDate,
                        invoice,
                        debt: currentDebt
                    });
                    alert(deliveryMessage);
                }
            } else if (modalMode === 'edit' && data.id) {
                const memberRef = doc(db, 'members', data.id);
                const memberSnap = await getDoc(memberRef);
                const existingMemberData = memberSnap.exists() ? memberSnap.data() : {};
                const existingHistory = normalizeMembershipHistory(existingMemberData.membershipHistory);
                const isEditingFuturePeriod = Number(existingMemberData.futureDebt || 0) > 0
                    && existingMemberData.futureDebtStartDate === membershipStartDateStr;
                const persistedCurrentDebt = isEditingFuturePeriod
                    ? Math.max(0, Number(existingMemberData.debt) || 0)
                    : currentDebt;
                const matchingIndex = existingHistory.findIndex((period) => period.startDate === membershipStartDateStr && period.endDate === data.expirationDateStr);
                const nextHistory = existingHistory.length === 0
                    ? [currentMembershipPeriod]
                    : existingHistory.map((period, index) => {
                        if (index !== (matchingIndex >= 0 ? matchingIndex : existingHistory.length - 1)) return period;
                        return {
                            ...period,
                            plan: data.plan,
                            startDate: membershipStartDateStr,
                            endDate: data.expirationDateStr || '',
                            planPrice: Number(data.planPrice) || 0,
                            amountPaid: Number(data.amountPaid) || 0,
                            debt: currentDebt,
                            status: data.status === 'active' ? 'active' : period.status
                        };
                    });
                await updateDoc(memberRef, {
                    name: data.name,
                    dni: data.dni || '',
                    dniNormalized: normalizeDni(data.dni),
                    email: data.email,
                    phone: data.phone,
                    phoneNormalized: normalizePhone(data.phone),
                    plan: data.plan,
                    status: data.status,
                    amountPaid: data.amountPaid,
                    planPrice: data.planPrice,
                    debt: persistedCurrentDebt,
                    expirationDate: expirationDateObj,
                    startDate: membershipStartDateStr,
                    endDate: data.expirationDateStr,
                    createdAt: joinDateObj,
                    membershipHistory: nextHistory,
                    updatedAt: serverTimestamp(),
                    adminNotes: data.adminNotes || '',
                    diet: data.diet || '',
                    ...(data.trainingProfile ? { trainingProfile: data.trainingProfile } : {})
                });
            }

            return true;
        } catch (error) {
            console.error("Error saving member:", error);
            alert("Error al guardar el miembro.");
            return false;
        }
    };

    const handleCancelFutureRenewal = async () => {
        if (!selectedMember) return;

        const memberRef = doc(db, 'members', selectedMember.id);
        const memberSnap = await getDoc(memberRef);
        if (!memberSnap.exists()) throw new Error('No se encontro el miembro. Actualiza la pagina e intenta nuevamente.');

        const currentData = memberSnap.data();
        const futureStart = String(currentData.futureDebtStartDate || '');
        const history = normalizeMembershipHistory(currentData.membershipHistory);
        const futurePeriods = history.filter((period) => period.status === 'future' || (!!futureStart && period.startDate === futureStart));
        const receivedForFuturePeriod = futurePeriods.reduce((sum, period) => sum + Math.max(0, Number(period.amountPaid) || 0), 0);
        const topLevelFuturePayment = currentData.startDate === futureStart
            ? Math.max(0, Number(currentData.amountPaid) || 0)
            : 0;

        if (receivedForFuturePeriod > 0 || topLevelFuturePayment > 0) {
            throw new Error('Esta renovacion futura tiene pagos registrados. Primero debe revisarse el pago.');
        }

        let nextHistory = history.filter((period) => period.status !== 'future' && (!futureStart || period.startDate !== futureStart));
        const updateData: Record<string, any> = {
            futureDebt: 0,
            futureDebtStartDate: '',
            futureDebtPlan: '',
            futureDebtPlanPrice: 0,
            membershipHistory: nextHistory,
            updatedAt: serverTimestamp()
        };

        if (futureStart && currentData.startDate === futureStart) {
            if (nextHistory.length === 0) {
                throw new Error('No existe una membresia anterior para restaurar. No se modifico ningun dato.');
            }

            const previousPeriod = nextHistory[nextHistory.length - 1];
            const previousExpiration = parseLocalDateInput(previousPeriod.endDate);
            const restoredStatus = previousExpiration ? getMembershipStatus(previousExpiration, 'active') : 'active';
            nextHistory = nextHistory.map((period, index) => index === nextHistory.length - 1
                ? { ...period, status: restoredStatus === 'active' ? 'active' as const : 'closed' as const }
                : period);

            Object.assign(updateData, {
                plan: previousPeriod.plan,
                planPrice: previousPeriod.planPrice,
                amountPaid: previousPeriod.amountPaid,
                debt: previousPeriod.debt,
                startDate: previousPeriod.startDate,
                endDate: previousPeriod.endDate,
                expirationDate: previousExpiration,
                status: restoredStatus,
                membershipHistory: nextHistory
            });
        }

        await updateDoc(memberRef, updateData);
        setModalMode('none');
        setSelectedMember(undefined);
    };

    // Filter logic
    const statusOrder: Record<Member['status'], number> = { active: 0, overdue: 1, inactive: 2 };
    const filteredMembers = members
        .filter(member => {
            const matchesSearch = member.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                member.dni.includes(searchTerm) ||
                member.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
                member.phone.includes(searchTerm);
            const matchesStatus = filterStatus === 'all' || member.status === filterStatus;
            const matchesDebt = !showDebtorsOnly || getMemberFinancials(member).totalDebt > 0;
            return matchesSearch && matchesStatus && matchesDebt;
        })
        .sort((a, b) => {
            const statusDifference = statusOrder[a.status] - statusOrder[b.status];
            if (statusDifference !== 0) return statusDifference;

            const debtDifference = Number(getMemberFinancials(b).totalDebt > 0) - Number(getMemberFinancials(a).totalDebt > 0);
            if (debtDifference !== 0) return debtDifference;

            const aExpiration = a.expirationDateObj?.getTime();
            const bExpiration = b.expirationDateObj?.getTime();

            if (a.status === 'active' && aExpiration !== bExpiration) {
                return (aExpiration ?? Number.POSITIVE_INFINITY) - (bExpiration ?? Number.POSITIVE_INFINITY);
            }

            if (a.status === 'overdue' && aExpiration !== bExpiration) {
                return (bExpiration ?? Number.NEGATIVE_INFINITY) - (aExpiration ?? Number.NEGATIVE_INFINITY);
            }

            return a.name.localeCompare(b.name, 'es', { sensitivity: 'base' });
        });

    // Counts
    const totalMembers = members.length;
    const activeMembers = members.filter(m => m.status === 'active').length;
    const overdueMembers = members.filter(m => m.status === 'overdue').length;
    const inactiveMembers = members.filter(m => m.status === 'inactive').length;
    const debtorMembers = members.filter(m => getMemberFinancials(m).totalDebt > 0).length;
    const detailMember = detailMemberId ? members.find(member => member.id === detailMemberId) : undefined;
    const pageSize = 8;
    const totalPages = Math.max(1, Math.ceil(filteredMembers.length / pageSize));
    const pageStart = (currentPage - 1) * pageSize;
    const visibleMembers = filteredMembers.slice(pageStart, pageStart + pageSize);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchTerm, filterStatus, showDebtorsOnly]);

    useEffect(() => {
        setCurrentPage((page) => Math.min(page, totalPages));
    }, [totalPages]);

    if (loading) {
        return <div className="flex justify-center items-center h-64"><Loader2 className="w-8 h-8 animate-spin text-green-500" /></div>;
    }

    return (
        <div className="flex h-[calc(100dvh-6rem)] min-w-0 flex-col gap-3 sm:h-auto sm:min-h-0 sm:gap-4">
            {/* Compact page header */}
            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex items-baseline gap-2">
                        <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">Miembros</h1>
                        <span className="text-xs font-medium text-gray-500">{totalMembers} registrados</span>
                    </div>
                    <p className="hidden text-sm text-gray-400 sm:block">Encuentra, contacta y gestiona membresías</p>
                </div>
                <Button
                    onClick={() => {
                        setSelectedMember(undefined);
                        setModalMode('create');
                    }}
                    aria-label="Registrar nuevo miembro"
                    className="h-9 shrink-0 bg-green-600 px-3 text-sm font-semibold hover:bg-green-700"
                >
                    <UserPlus className="mr-1.5 h-4 w-4" /> Nuevo
                </Button>
            </div>

            {/* Search and status filters */}
            <div className="space-y-2 sm:flex sm:items-center sm:gap-3 sm:space-y-0">
                <div className="relative min-w-0 flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
                    <Input
                        type="search"
                        aria-label="Buscar miembros"
                        placeholder="Nombre, DNI, teléfono o email"
                        className="h-10 rounded-lg border-white/10 bg-neutral-900 pl-9 pr-9 text-sm text-white placeholder:text-gray-600 focus-visible:ring-green-500"
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                    />
                    {searchTerm && (
                        <button
                            type="button"
                            onClick={() => setSearchTerm('')}
                            aria-label="Limpiar búsqueda"
                            className="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-gray-500 hover:bg-white/5 hover:text-white"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    )}
                </div>

                <div className="grid grid-cols-4 rounded-lg border border-white/10 bg-neutral-900 p-1 sm:w-auto sm:min-w-[22rem]" aria-label="Filtrar por estado">
                    {[
                        { id: 'all', label: 'Todos', count: totalMembers },
                        { id: 'active', label: 'Activos', count: activeMembers },
                        { id: 'overdue', label: 'Vencidos', count: overdueMembers },
                        { id: 'inactive', label: 'Inactivos', count: inactiveMembers },
                    ].map((filter) => (
                        <button
                            type="button"
                            key={filter.id}
                            onClick={() => setFilterStatus(filter.id as typeof filterStatus)}
                            className={cn(
                                "min-w-0 rounded-md px-1.5 py-1.5 text-[11px] font-semibold transition-colors sm:px-3 sm:text-xs",
                                filterStatus === filter.id
                                    ? "bg-green-500 text-neutral-950"
                                    : "text-gray-500 hover:bg-white/5 hover:text-gray-200"
                            )}
                        >
                            <span className="truncate">{filter.label}</span>
                            <span className={cn("ml-1 tabular-nums", filterStatus === filter.id ? "text-neutral-800/70" : "text-gray-600")}>{filter.count}</span>
                        </button>
                    ))}
                </div>

                <button
                    type="button"
                    aria-pressed={showDebtorsOnly}
                    onClick={() => setShowDebtorsOnly(value => !value)}
                    className={cn(
                        "flex h-9 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-bold transition-colors sm:w-auto",
                        showDebtorsOnly
                            ? "border-red-500 bg-red-500 text-white"
                            : "border-red-500/25 bg-red-500/[0.06] text-red-400 hover:bg-red-500/10"
                    )}
                >
                    <Banknote className="h-3.5 w-3.5" />
                    Con deuda <span className={cn("tabular-nums", showDebtorsOnly ? "text-white/75" : "text-red-400/60")}>{debtorMembers}</span>
                </button>
            </div>

            {/* Compact member directory: the page stays fixed while only this list scrolls */}
            <Card className="flex min-h-0 flex-1 flex-col overflow-hidden border-white/10 bg-neutral-900 sm:flex-none">
                <CardContent className="flex min-h-0 flex-1 flex-col p-0">
                    <div className="min-h-0 flex-1 divide-y divide-white/[0.07] overflow-y-auto overscroll-contain">
                        {visibleMembers.length === 0 ? (
                            <div className="grid min-h-48 place-items-center px-6 text-center">
                                <div>
                                    <Search className="mx-auto mb-3 h-7 w-7 text-gray-700" />
                                    <p className="text-sm font-semibold text-gray-300">No encontramos miembros</p>
                                    <p className="mt-1 text-xs text-gray-600">Prueba otro nombre, DNI, teléfono o estado.</p>
                                </div>
                            </div>
                        ) : visibleMembers.map((member) => {
                            const statusLabel = member.status === 'active' ? 'Activo' : member.status === 'overdue' ? 'Vencido' : 'Inactivo';
                            const financials = getMemberFinancials(member);
                            const whatsappNumber = getWhatsAppNumber(member.phone);
                            const hasDebt = financials.totalDebt > 0;

                            return (
                                <article
                                    key={member.id}
                                    role="button"
                                    tabIndex={0}
                                    aria-label={`Ver detalles de ${member.name}`}
                                    onClick={() => setDetailMemberId(member.id)}
                                    onKeyDown={(event) => {
                                        if (event.key === 'Enter' || event.key === ' ') {
                                            event.preventDefault();
                                            setDetailMemberId(member.id);
                                        }
                                    }}
                                    className={cn(
                                        "relative grid min-h-[5.25rem] cursor-pointer grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2.5 transition-colors hover:bg-white/[0.035] focus:outline-none focus-visible:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-green-500 sm:grid-cols-[2.5rem_minmax(12rem,1.5fr)_minmax(8rem,1fr)_minmax(7rem,0.8fr)_auto] sm:px-4",
                                        "before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full",
                                        hasDebt ? "before:bg-red-500" : member.status === 'active' ? "before:bg-green-500" : member.status === 'overdue' ? "before:bg-amber-500" : "before:bg-gray-600"
                                    )}
                                >
                                    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-neutral-800 text-xs font-bold text-gray-200 ring-1 ring-white/10">
                                        {member.name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()}
                                    </div>

                                    <div className="min-w-0 self-center">
                                        <div className="flex min-w-0 items-center gap-2">
                                            <p className="truncate text-sm font-semibold text-white">{member.name}</p>
                                            <span className={cn(
                                                "shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold sm:hidden",
                                                member.status === 'active' ? "bg-green-500/10 text-green-400" : member.status === 'overdue' ? "bg-amber-500/10 text-amber-400" : "bg-white/5 text-gray-400"
                                            )}>
                                                {statusLabel}
                                            </span>
                                        </div>
                                        <p className="mt-0.5 truncate text-[11px] text-gray-500">
                                            {member.dni ? `DNI ${member.dni}` : 'Sin DNI'}
                                            <span className="px-1 text-gray-700">·</span>
                                            <span className="text-gray-400">{member.phone || 'Sin teléfono'}</span>
                                        </p>
                                        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 sm:hidden">
                                            {hasDebt && (
                                                <span className="shrink-0 rounded bg-red-500/15 px-1.5 py-0.5 text-[9px] font-bold text-red-400">
                                                    Debe S/ {financials.totalDebt.toFixed(2)}
                                                </span>
                                            )}
                                            <p className="truncate text-[10px] text-gray-600">
                                                {member.plan || 'Sin plan'} · Vence {member.expirationDate || 'sin fecha'}
                                            </p>
                                        </div>
                                    </div>

                                    <div className="hidden min-w-0 sm:block">
                                        <p className="truncate text-xs font-medium text-gray-300">{member.plan || 'Sin plan'}</p>
                                        <p className="mt-0.5 truncate text-[11px] text-gray-600">Desde {member.membershipStartDate || member.joinDate}</p>
                                    </div>

                                    <div className="hidden min-w-0 sm:block">
                                        <p className="truncate text-xs font-medium text-gray-300">{member.expirationDate || 'Sin fecha'}</p>
                                        {hasDebt && <p className="mt-0.5 text-[10px] font-semibold text-red-400">Debe S/ {financials.totalDebt.toFixed(2)}</p>}
                                    </div>

                                    <div className="flex items-center justify-end gap-0.5" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                                        {whatsappNumber && (
                                            <a
                                                href={`https://wa.me/${whatsappNumber}`}
                                                target="_blank"
                                                rel="noreferrer"
                                                aria-label={`Abrir WhatsApp manual con ${member.name}`}
                                                title="WhatsApp manual"
                                                className="grid h-9 w-9 place-items-center rounded-lg text-[#25D366] transition-colors hover:bg-[#25D366]/10 focus:outline-none focus:ring-2 focus:ring-[#25D366]"
                                            >
                                                <WhatsAppIcon className="h-[1.15rem] w-[1.15rem]" />
                                            </a>
                                        )}
                                        <div className="hidden sm:block">
                                            <span className={cn(
                                                "rounded-full px-2 py-1 text-[10px] font-semibold",
                                                member.status === 'active' ? "bg-green-500/10 text-green-400" : member.status === 'overdue' ? "bg-amber-500/10 text-amber-400" : "bg-white/5 text-gray-400"
                                            )}>
                                                {statusLabel}
                                            </span>
                                        </div>
                                        <MemberActionsMenu
                                            member={member}
                                            onAction={handleAction}
                                            isDeleting={deletingMemberId === member.id}
                                        />
                                    </div>
                                </article>
                            );
                        })}
                    </div>

                    <div className="flex h-11 shrink-0 items-center justify-between border-t border-white/[0.07] px-3 text-[11px] text-gray-500 sm:px-4 sm:text-xs">
                        <p>
                            {filteredMembers.length === 0
                                ? '0 resultados'
                                : `${pageStart + 1}–${Math.min(pageStart + pageSize, filteredMembers.length)} de ${filteredMembers.length}`}
                        </p>
                        <div className="flex items-center gap-1.5">
                            <span className="mr-1 tabular-nums text-gray-600">{currentPage}/{totalPages}</span>
                            <button
                                type="button"
                                aria-label="Página anterior"
                                onClick={() => setCurrentPage(page => Math.max(1, page - 1))}
                                disabled={currentPage === 1}
                                className="grid h-7 w-7 place-items-center rounded-md border border-white/10 bg-neutral-800 text-gray-300 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-30"
                            >
                                <ChevronLeft className="h-3.5 w-3.5" />
                            </button>
                            <button
                                type="button"
                                aria-label="Página siguiente"
                                onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}
                                disabled={currentPage === totalPages}
                                className="grid h-7 w-7 place-items-center rounded-md border border-white/10 bg-neutral-800 text-gray-300 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-30"
                            >
                                <ChevronRight className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    </div>
                </CardContent>
            </Card>

            {/* Legacy table kept temporarily for behavior parity while the compact directory is adopted. */}
            {false && (
            <Card className="hidden bg-neutral-900 border-neutral-800 overflow-hidden">
                <CardContent className="p-0">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm text-gray-400">
                            <thead className="bg-neutral-800/50 text-gray-400 border-b border-neutral-800">
                                <tr>
                                    <th className="px-6 py-4 font-medium">Nombre</th>
                                    <th className="px-6 py-4 font-medium">Contacto</th>
                                    <th className="px-6 py-4 font-medium">Plan</th>
                                    <th className="px-6 py-4 font-medium">Inicio de membresía</th>
                                    <th className="px-6 py-4 font-medium">Vencimiento</th>
                                    <th className="px-6 py-4 font-medium">Estado</th>
                                    <th className="px-6 py-4 font-medium text-right"></th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-neutral-800">
                                {filteredMembers.map((member) => (
                                    <tr key={member.id} className="hover:bg-neutral-800/30 transition-colors group">
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-3">
                                                <div className={cn("w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-white", member.avatarColor)}>
                                                    {member.name.substring(0, 2).toUpperCase()}
                                                </div>
                                                <div className="flex flex-col">
                                                    <span className="text-white font-medium">{member.name}</span>
                                                    {member.dni && (
                                                        <span className="text-gray-500 text-xs">DNI: {member.dni}</span>
                                                    )}
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            <div className="flex flex-col gap-1">
                                                <div className="flex items-center gap-2 text-gray-300">
                                                    <Phone className="w-3.5 h-3.5 text-green-500" />
                                                    {member.phone}
                                                </div>
                                                <div className="flex items-center gap-2 text-gray-500 text-xs">
                                                    <Mail className="w-3.5 h-3.5" />
                                                    {member.email}
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 text-gray-300">
                                            {member.plan}
                                        </td>
                                        <td className="px-6 py-4 text-gray-300">
                                            {member.membershipStartDate || member.joinDate}
                                        </td>
                                        <td className="px-6 py-4 text-gray-300">
                                            {member.expirationDate}
                                        </td>
                                        <td className="px-6 py-4">
                                            <span className={cn(
                                                "px-3 py-1 rounded-full text-xs font-medium border",
                                                member.status === 'active' ? "bg-green-500/10 text-green-500 border-green-500/20" :
                                                    member.status === 'overdue' ? "bg-red-500/10 text-red-500 border-red-500/20" :
                                                        "bg-neutral-700/40 text-gray-300 border-neutral-600"
                                            )}>
                                                {member.status === 'active' ? 'Activo' :
                                                    member.status === 'overdue' ? 'Vencido' : 'Inactivo'}
                                            </span>
                                            {(() => {
                                                const debt = Number(member.debt ?? Math.max(0, Number(member.planPrice || 0) - Number(member.amountPaid || 0)));
                                                const rawFutureDebt = Number(member.futureDebt || 0);
                                                const futureDebtDate = member.futureDebtStartDate ? new Date(`${member.futureDebtStartDate}T00:00:00`) : null;
                                                const todayStart = new Date();
                                                todayStart.setHours(0, 0, 0, 0);
                                                const isFutureDebtActuallyFuture = !!futureDebtDate && futureDebtDate > todayStart;
                                                const futureDebt = isFutureDebtActuallyFuture ? rawFutureDebt : 0;
                                                const futurePlanPrice = Number(member.futureDebtPlanPrice || 0);
                                                const futureAdvancePaid = futurePlanPrice > 0 ? Math.max(0, futurePlanPrice - futureDebt) : 0;
                                                const futureDateRaw = String(member.futureDebtStartDate || member.expirationDate || '');
                                                const futureDateLabel = futureDateRaw.includes('-') ? futureDateRaw.split('-').reverse().slice(0, 2).join('/') : futureDateRaw;
                                                const unpaidFromPlan = Math.max(0, Number(member.planPrice || 0) - Number(member.amountPaid || 0));
                                                const expiredFutureDebt = rawFutureDebt > 0 && !isFutureDebtActuallyFuture && unpaidFromPlan > 0 ? rawFutureDebt : 0;
                                                const currentDebt = debt > 0 ? debt : expiredFutureDebt;
                                                return currentDebt > 0 || futureDebt > 0 ? (
                                                    <div className="mt-1 space-y-1">
                                                        {currentDebt > 0 && (
                                                        <span className="text-[10px] bg-red-500 text-white px-2 py-0.5 rounded-full font-bold">
                                                            Debe: S/ {currentDebt.toFixed(2)}
                                                        </span>
                                                        )}
                                                        {futureDebt > 0 && (
                                                            <span className="block text-[10px] bg-yellow-500/20 text-yellow-300 border border-yellow-500/30 px-2 py-0.5 rounded-full font-bold">
                                                                {futureAdvancePaid > 0 ? 'A cuenta S/ ' + futureAdvancePaid.toFixed(2) + ' · Falta S/ ' + futureDebt.toFixed(2) + ' (desde ' + futureDateLabel + ')' : 'Falta S/ ' + futureDebt.toFixed(2) + ' (desde ' + futureDateLabel + ')'}
                                                            </span>
                                                        )}
                                                    </div>
                                                ) : null;
                                            })()}
                                        </td>
                                        <td className="px-6 py-4 text-right">
                                            <MemberActionsMenu
                                                member={member}
                                                onAction={handleAction}
                                                isDeleting={deletingMemberId === member.id}
                                            />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    {/* Pagination (Visual) */}
                    <div className="flex items-center justify-between px-6 py-4 border-t border-neutral-800 text-sm text-gray-500">
                        <p>Mostrando {filteredMembers.length} de {filteredMembers.length} resultados</p>
                        <div className="flex gap-2">
                            <Button variant="outline" size="icon" className="h-8 w-8 border-neutral-700 bg-neutral-800 hover:bg-neutral-700 hover:text-white" disabled>
                                <ChevronLeft className="h-4 w-4" />
                            </Button>
                            <Button variant="outline" size="icon" className="h-8 w-8 border-neutral-700 bg-neutral-800 hover:bg-neutral-700 hover:text-white" disabled>
                                <ChevronRight className="h-4 w-4" />
                            </Button>
                        </div>
                    </div>
                </CardContent>
            </Card>
            )}

            {/* Counts are surfaced in the filters above, avoiding duplicate cards and extra scrolling. */}
            <div className="hidden">
                <StatsCard title="Total Miembros" value={totalMembers} color="text-white" />
                <StatsCard title="Activos" value={activeMembers} color="text-green-500" />
                <StatsCard title="Vencidos" value={overdueMembers} color="text-red-500" />
                <StatsCard title="Inactivos" value={inactiveMembers} color="text-gray-400" />
            </div>

            {/* Read-only member details */}
            {detailMember && (
                <MemberDetailsSheet
                    member={detailMember}
                    onClose={() => setDetailMemberId(null)}
                    onEdit={() => {
                        setDetailMemberId(null);
                        setSelectedMember(detailMember);
                        setModalMode('edit');
                    }}
                    onPayment={() => {
                        setDetailMemberId(null);
                        setSelectedMember(detailMember);
                        setCashPaymentStartsWithRenewal(false);
                        setShowCashPaymentModal(true);
                    }}
                    onRenew={() => {
                        setDetailMemberId(null);
                        handleUseExistingMember(detailMember, 'renew');
                    }}
                />
            )}

            {/* Create / Edit Member Modal */}
            {modalMode !== 'none' && (
                <MemberModal
                    key={`${modalMode}-${selectedMember?.id || 'new'}`}
                    member={selectedMember} // Pass selected member for editing
                    existingMembers={members}
                    onClose={() => {
                        setModalMode('none');
                        setSelectedMember(undefined);
                    }}
                    onSubmit={handleCreateOrUpdateMember}
                    onUseExisting={handleUseExistingMember}
                    onCancelFutureRenewal={selectedMember ? handleCancelFutureRenewal : undefined}
                />
            )}

            {/* Payment Modal */}
            {showPaymentModal && selectedMember && (
                <PaymentModal
                    member={selectedMember}
                    onClose={() => setShowPaymentModal(false)}
                />
            )}

            {/* Cash Payment Modal */}
            {showCashPaymentModal && selectedMember && (
                <CashPaymentModal
                    member={selectedMember}
                    startWithRenewal={cashPaymentStartsWithRenewal}
                    onClose={() => {
                        setShowCashPaymentModal(false);
                        setCashPaymentStartsWithRenewal(false);
                        setSelectedMember(undefined);
                    }}
                    onSubmit={handleCashPayment}
                />
            )}

            {registrationVoucher && (
                <RegistrationVoucherDialog
                    voucher={registrationVoucher}
                    onClose={() => setRegistrationVoucher(null)}
                />
            )}

            {/* Routines Modal */}
            {showRoutinesModal && selectedMember && (
                <RoutinesModal
                    member={selectedMember}
                    onClose={() => { setShowRoutinesModal(false); setSelectedMember(undefined); }}
                />
            )}
        </div>
    )
}
