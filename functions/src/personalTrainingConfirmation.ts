import { FieldValue } from 'firebase-admin/firestore';
import { sendPaymentReceiptMessage } from './utils/sendPaymentReceiptMessage';

type Booking = FirebaseFirestore.DocumentData;

function approved(b: Booking | undefined, generation: string) {
    return b?.generation === generation && b?.source === 'public' && b.serviceType === 'personalized' &&
        b.amount === 8 && b.status === 'confirmed' && b.paymentStatus === 'paid' && typeof b.confirmedBy === 'string' && !!b.confirmedBy.trim(); // collector-link or authenticated admin UID
}

export async function notifyPersonalTrainingPayment(
    db: FirebaseFirestore.Firestore, bookingRef: FirebaseFirestore.DocumentReference,
    before: Booking, after: Booking, getClient: () => any,
) {
    const generation = after.generation;
    if (typeof generation !== 'string' || !/^[a-f0-9]{32}$/.test(generation) || before.generation !== generation ||
        !['pending', 'confirmed'].includes(before.status) || before.paymentStatus !== 'pending' || !approved(after, generation)) return;

    // A seat document can be reused. Never deliver an old event to the next occupant.
    const delivery = db.collection('classReservationPrivate').doc(`training-confirmation-${generation}`);
    const outbound = await db.runTransaction(async tx => {
        if ((await tx.get(delivery)).exists) return;
        const b = (await tx.get(bookingRef)).data();
        if (!b || !approved(b, generation)) return;
        const start = b.startsAt?.toMillis?.();
        if (!Number.isFinite(start) || start <= Date.now() || typeof b.normalizedPhone !== 'string' ||
            !/^\+519\d{8}$/.test(b.normalizedPhone) || b.normalizedPhone !== after.normalizedPhone) return;
        const day = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', weekday: 'long', day: 'numeric', month: 'long' }).format(start);
        const time = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(start);
        tx.create(delivery, { bookingId: bookingRef.id, status: 'sending', createdAt: FieldValue.serverTimestamp() });
        return { phone: b.normalizedPhone, body: `Tu entrenamiento personalizado quedó confirmado para el ${day} a las ${time}. ¡Te esperamos puntual!` };
    });
    if (!outbound) return;
    // Twilio may accept a request before a timeout. Never replay an ambiguous send automatically.
    try {
        const message = await sendPaymentReceiptMessage(db, getClient(), outbound.phone, outbound.body, undefined, 'personal_training_confirmation');
        await delivery.update({ status: 'accepted', sid: message.sid || null, updatedAt: FieldValue.serverTimestamp() });
    } catch {
        console.error('Personal training WhatsApp confirmation requires review', delivery.id);
        await delivery.update({ status: 'needs_review', updatedAt: FieldValue.serverTimestamp() });
    }
}
