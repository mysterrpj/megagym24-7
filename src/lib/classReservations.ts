import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';

export type ClassServiceType = 'group' | 'personalized';

export interface PublicScheduleClass {
    id: string;
    name: string;
    instructor: string;
    time: string;
    duration: number;
    capacity: number;
    price: number;
    availableSpots: number;
    bookingOpen: boolean;
    serviceType?: ClassServiceType;
}
export interface PublicSchedule {
    whatsappPhone?: string;
    days: Array<{ date: string; classes: PublicScheduleClass[] }>;
}
export interface PaymentCollector {
    name: string;
    yapePhone: string;
}
export interface ClassPaymentSettings {
    configured: boolean;
    collectorName: string;
    yapePhone: string;
    whatsappPhone: string;
    sameNumber: boolean;
    hasPin: boolean;
}
export interface PublicSession {
    classItem: { id: string; name: string; instructor: string; time: string; duration: number; capacity: number; price: number; paymentInstructions: string; serviceType?: ClassServiceType; paymentCollector?: PaymentCollector };
    date: string;
    seats: { spotNumber: number; status: 'available' | 'pending' | 'reserved' | 'blocked' }[];
    bookingOpen: boolean;
}
export interface ClassPaymentQuote {
    quoteId: string;
    quoteToken: string;
    amount: number;
    paymentInstructions: string;
    paymentCollector?: PaymentCollector;
}
export interface PublicReceipt {
    bookingId: string;
    status: string;
    paymentStatus: string;
    spotNumber: number;
    date: string;
    className: string;
    time: string;
}
export interface ClassPaymentVerification extends PublicReceipt {
    memberName: string;
    amount: number;
    paymentMethod: string;
    operationCode: string;
    collectorName: string;
}

export function formatClassTimeRange(time: string, duration = 60): string {
    const match = /^(\d{2}):(\d{2})$/.exec(time);
    if (!match) return time;
    const startMinutes = Number(match[1]) * 60 + Number(match[2]);
    const endMinutes = startMinutes + duration;
    const clock = (total: number) => {
        const hours24 = Math.floor(total / 60) % 24;
        const minutes = total % 60;
        return { label: `${hours24 % 12 || 12}:${String(minutes).padStart(2, '0')}`, period: hours24 < 12 ? 'a. m.' : 'p. m.' };
    };
    const start = clock(startMinutes);
    const end = clock(endMinutes);
    return start.period === end.period
        ? `${start.label} a ${end.label} ${end.period}`
        : `${start.label} ${start.period} a ${end.label} ${end.period}`;
}

export async function reservationCall<T>(name: string, data: unknown): Promise<T> {
    const result = await httpsCallable<unknown, T>(functions, name)(data);
    return result.data;
}

// The backend is the single source of truth for wording: it already answers in Spanish
// through its own translation table. This only replaces transport-level failures, where
// the SDK hands us a bare code word instead of a sentence a gym client could read.
const bareCodes = /^(internal|unknown|unavailable|deadline-exceeded|not-found|permission-denied|already-exists|resource-exhausted|invalid-argument|failed-precondition|cancelled|aborted|out-of-range|unauthenticated|data-loss|failed to fetch|network|load failed|network-request-failed|ok)$/i;

export function reservationError(error: unknown): string {
    const raw = (error instanceof Error ? error.message : '').trim();
    if (raw && !bareCodes.test(raw)) return raw;
    return 'No pudimos conectar con el servicio de reservas. Revisa tu conexión e inténtalo otra vez o consulta en recepción.';
}
