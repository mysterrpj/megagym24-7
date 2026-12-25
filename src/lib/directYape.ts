import { httpsCallable } from 'firebase/functions';
import { functions } from '@/lib/firebase';

export type Months = 0 | 1 | 2 | 3;
export const prices = { 1: 70, 2: 120, 3: 150 };
export const concept = (months: Months) => months === 0 ? 'Pago de deuda' : months === 1 ? '1 Mes' : `${months} Meses`;

export function balanceAfterPayment(total: number, payment: number): number | null {
    if (!Number.isFinite(payment) || payment <= 0 || payment > total || Math.round(payment * 100) / 100 !== payment) return null;
    return (Math.round(total * 100) - Math.round(payment * 100)) / 100;
}

export interface Collector {
    number: string;
    holder: string;
    adminPhone?: string;
}

interface Submission {
    phone: string;
    memberId?: string;
    name?: string;
    months: Months;
    amount?: number;
    reportedAmount?: number;
    code?: string;
    image?: string;
}

export interface PendingYape extends Submission {
    id: string;
    amount: number;
    total?: number;
    createdAt: number;
    hasImage?: boolean;
}

export const getDirectYapeImage = httpsCallable<{ id: string }, { image: string }>(functions, 'getDirectYapeImage');

export const getDirectYape = httpsCallable<{ phone?: string; memberId?: string }, Collector & { debt?: number }>(functions, 'getDirectYape');
export const saveDirectYape = httpsCallable<Collector>(functions, 'saveDirectYape');
export const submitDirectYape = httpsCallable<Submission, { id: string }>(functions, 'submitDirectYape');
export const listDirectYape = httpsCallable<Record<string, never>, { items: PendingYape[] }>(functions, 'listDirectYape');
export const reviewDirectYape = httpsCallable<{ id: string; approve: boolean; receivedAmount?: number; rejectionReason?: string }, { voucherSent: boolean; rejectionSent?: boolean }>(functions, 'reviewDirectYape');

export function yapeMonths(params: URLSearchParams): Months | null {
    const type = params.get('paymentType') || 'membership';
    if (type === 'debt_payment') return 0;
    if (type !== 'membership') return null;
    if (!params.has('orderId')) {
        const months = params.get('months');
        return months && /^[0123]$/.test(months) ? Number(months) as Months : null;
    }
    // Existing Culqi links specify the price in cents, not a duration.
    switch (Number(params.get('amount') || '7000')) {
        case 7000: return 1;
        case 12000: return 2;
        case 15000: return 3;
        default: return null;
    }
}
