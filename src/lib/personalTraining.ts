import type { PublicReceipt, PublicSchedule } from './classReservations';

export interface TrainingProfile { name: string; dni: string; phone: string; objective: string }
export interface ReservationResult {
    bookingId: string;
    accessToken: string;
    spotNumber: number;
    verifierToken?: string;
    whatsappPhone?: string;
    collectorName?: string;
    notification?: { memberName: string; className: string; date: string; time: string; spotNumber: number; amount: number; paymentMethod: string; operationCode: string; collectorName: string };
}
export type UpcomingReservation = ReservationResult & PublicReceipt;
const profileKey = 'personal-training-profile';
const prefix = 'personal-training-reservation:';

export function clockMinutes(time: string) {
    const parts = /^(\d{1,2}):([0-5]\d)$/.exec(time.trim());
    return parts && +parts[1] < 24 ? +parts[1] * 60 + +parts[2] : NaN;
}

// Peru uses UTC−05:00 year-round. Never use the visitor's local calendar day.
export function sessionStart(date: string, time: string) {
    return Date.parse(`${date}T00:00:00-05:00`) + clockMinutes(time) * 60000;
}

export function morningDays(schedule: PublicSchedule, now: number) {
    return schedule.days.map(({ date, classes }) => {
        const morning = classes.filter(item => clockMinutes(item.time) < 12 * 60)
            .map(item => ({ ...item, time: item.time.trim().padStart(5, '0'),
                bookingOpen: item.bookingOpen && sessionStart(date, item.time) > now }))
            .sort((a, b) => clockMinutes(a.time) - clockMinutes(b.time));
        const open = morning.filter(item => item.bookingOpen && item.availableSpots > 0).length;
        return { date, classes: morning, open };
    }).sort((a, b) => a.date.localeCompare(b.date));
}

export function readProfile(): TrainingProfile | null {
    try {
        const data = JSON.parse(localStorage.getItem(profileKey) || 'null');
        if (data && ['name', 'phone', 'dni', 'objective'].every(key => typeof data[key] === 'string')) return data;
    } catch { /* Storage may be unavailable on shared/private browsers. */ }
    return null;
}

export function saveReservation(result: ReservationResult, profile: TrainingProfile | null) {
    try {
        if (!profile) localStorage.removeItem(profileKey);
        localStorage.setItem(prefix + result.bookingId, JSON.stringify(result));
        if (profile) localStorage.setItem(profileKey, JSON.stringify(profile));
    } catch { /* A local storage failure must never prompt a second payment. */ }
}

export function forgetReservation(result: ReservationResult) {
    try {
        const key = prefix + result.bookingId;
        // Seat IDs are reused. Never remove a new reservation made in another tab.
        if (JSON.parse(localStorage.getItem(key) || 'null')?.accessToken === result.accessToken) localStorage.removeItem(key);
    } catch { /* Storage is optional. */ }
}

export function savedReservations(now: number): ReservationResult[] {
    const results: ReservationResult[] = [];
    try {
        for (const key of Object.keys(localStorage).filter(key => key.startsWith(prefix))) {
            try {
                const data: ReservationResult = JSON.parse(localStorage.getItem(key) || 'null');
                if (!data?.bookingId || prefix + data.bookingId !== key || !data.accessToken) continue;
                const info = data.notification;
                if (info && sessionStart(info.date, info.time) <= now) forgetReservation(data);
                else results.push(data);
            } catch { /* Ignore an unreadable entry without losing the others. */ }
        }
    } catch { /* Storage is optional. */ }
    return results;
}

export async function refreshReservations(fetchReceipt: (credentials: { bookingId: string; accessToken: string }) => Promise<PublicReceipt>) {
    const upcoming: UpcomingReservation[] = [];
    let failed = false;
    await Promise.all(savedReservations(Date.now()).map(async saved => {
        const { bookingId, accessToken } = saved;
        try {
            const receipt = await fetchReceipt({ bookingId, accessToken });
            if (['pending', 'confirmed'].includes(receipt.status) && sessionStart(receipt.date, receipt.time) > Date.now()) {
                upcoming.push({ ...saved, ...receipt });
            } else forgetReservation(saved);
        } catch (error) {
            if ((error as { code?: string })?.code === 'functions/permission-denied') forgetReservation(saved);
            else failed = true;
        }
    }));
    upcoming.sort((a, b) => sessionStart(a.date, a.time) - sessionStart(b.date, b.time));
    return { upcoming, failed };
}
