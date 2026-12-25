import * as functions from "firebase-functions/v1";
import * as direct from './directYape';
export const getDirectYape = functions.https.onCall((_,ctx) => direct.publicSettings(ctx));
export const saveDirectYape = functions.https.onCall((data,ctx) => direct.saveDirectYape(data,ctx));
export const submitDirectYape = functions.https.onCall(data => direct.submitDirectYape(data,true));
export const listDirectYape = functions.https.onCall((_,ctx) => direct.listDirectYape(ctx));
export const getDirectYapeImage = functions.https.onCall((data,ctx) => direct.getImage(data,ctx));
export const reviewDirectYape = functions.https.onCall((data,ctx) => direct.reviewDirectYape(data,ctx,buildMembershipRenewalData,applyDebtPayment));
import { adminWhatsAppTestChatHandler } from './bot/adminTestChat';

export const adminWhatsAppTestChat = functions.runWith({ memory: '1GB', timeoutSeconds: 120 })
    .https.onCall((input, context) => adminWhatsAppTestChatHandler(input, context));
import { formatPaymentReceipt } from './utils/paymentReceipt';
import { createBackendReceipt, findDebtMembershipPeriod } from './utils/backendPaymentReceipt';
import { sendPaymentReceiptMessage } from './utils/sendPaymentReceiptMessage';
import { notifyPersonalTrainingPayment } from './personalTrainingConfirmation';
import {
    lookupPersonalTrainingMemberHandler,
    getPublicClassScheduleHandler,
    getPublicClassSessionHandler,
    createPublicClassReservationHandler,
    getPublicClassReservationHandler,
    cancelPublicClassReservationHandler,
    adminClassReservationHandler,
    getClassPaymentSettingsHandler,
    updateClassPaymentSettingsHandler,
    getClassPaymentVerificationHandler,
    confirmClassPaymentByPinHandler,
    createClassPaymentQuoteHandler,
} from './classReservations';
import {
    buildReminderDeliveryId,
    canReceiveAutomatedMembershipReminder,
    deriveMembershipLifecycleStatus,
    diffDateOnlyDays,
    getDebtReminderWeek,
    getOverdueReminderStage,
    getUpcomingExpiryReminderStage,
    shouldActivateFutureMembership,
} from './reminderPolicy';

// Declared here (not re-exported) and with an inline handler because firebase-tools only
// discovers `export const name = functions.https.onCall(<inline function>)` in the entry point.
export const lookupPersonalTrainingMember = functions.https.onCall((input, context) => lookupPersonalTrainingMemberHandler(input, context));
export const getPublicClassSchedule = functions.https.onCall((input: any, context: any) => getPublicClassScheduleHandler(input, context));
export const getPublicClassSession = functions.https.onCall((input: any, context: any) => getPublicClassSessionHandler(input, context));
export const createPublicClassReservation = functions.https.onCall((input: any, context: any) => createPublicClassReservationHandler(input, context));
export const getPublicClassReservation = functions.https.onCall((input: any, context: any) => getPublicClassReservationHandler(input, context));
export const cancelPublicClassReservation = functions.https.onCall((input: any, context: any) => cancelPublicClassReservationHandler(input, context));
export const adminClassReservation = functions.https.onCall((input: any, context: any) => adminClassReservationHandler(input, context));
export const getClassPaymentSettings = functions.https.onCall((input: any, context: any) => getClassPaymentSettingsHandler(input, context));
export const updateClassPaymentSettings = functions.https.onCall((input: any, context: any) => updateClassPaymentSettingsHandler(input, context));
export const getClassPaymentVerification = functions.https.onCall((input: any, context: any) => getClassPaymentVerificationHandler(input, context));
export const confirmClassPaymentByPin = functions.https.onCall((input: any, context: any) => confirmClassPaymentByPinHandler(input, context));
export const onPersonalTrainingPaymentConfirmed = functions.runWith({ failurePolicy: true })
    .firestore.document('bookings/{bookingId}').onUpdate((change) => {
        if (process.env.FUNCTIONS_EMULATOR === 'true' || process.env.FIRESTORE_EMULATOR_HOST) return;
        return notifyPersonalTrainingPayment(admin.firestore(), change.after.ref, change.before.data(), change.after.data(),
            () => require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN));
    });
export const createClassPaymentQuote = functions.https.onCall((input: any, context: any) => createClassPaymentQuoteHandler(input, context));

const admin = require('firebase-admin');
if (!admin.apps.length) {
    admin.initializeApp();
}

function buildPhoneFormats(phone: string) {
    const cleanPhone = String(phone || '').replace(/\s/g, '');
    const base = cleanPhone.replace(/^\+?51/, '');
    return Array.from(new Set([
        cleanPhone,
        cleanPhone.startsWith('+') ? cleanPhone.slice(1) : '+' + cleanPhone,
        base,
        '+51' + base,
        '51' + base
    ]));
}

function normalizeWhatsappRecipient(phone: string) {
    const raw = String(phone || '').trim().replace(/^whatsapp:/i, '');
    const digits = raw.replace(/\D/g, '');

    if (digits.length === 9) return `+51${digits}`;
    if (digits.length === 11 && digits.startsWith('51')) return `+${digits}`;
    if (raw.startsWith('+') && digits.length >= 10 && digits.length <= 15) return `+${digits}`;

    throw new functions.https.HttpsError(
        'invalid-argument',
        'El teléfono del cliente no tiene un formato válido para WhatsApp.'
    );
}

async function findMemberByPhone(db: any, phone: string) {
    const digits = String(phone || '').replace(/\D/g, '');
    const normalizedPhone = digits.startsWith('51') && digits.length === 11 ? digits.slice(2) : digits;
    if (normalizedPhone) {
        const normalizedSnap = await db.collection('members')
            .where('phoneNormalized', '==', normalizedPhone)
            .limit(1)
            .get();
        if (!normalizedSnap.empty) return normalizedSnap.docs[0];
    }

    for (const fmt of buildPhoneFormats(phone)) {
        const snap = await db.collection('members').where('phone', '==', fmt).limit(1).get();
        if (!snap.empty) return snap.docs[0];
    }
    return null;
}
function applyVoiceCors(req: any, res: any) {
    const configuredOrigin = (process.env.VOICE_PAGE_URL || '').replace(/\/+$/, '');
    const allowedOrigins = new Set([
        configuredOrigin,
        'http://localhost:3000',
        'http://127.0.0.1:3000'
    ].filter(Boolean));
    const requestOrigin = String(req.headers.origin || '');
    if (allowedOrigins.has(requestOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    }
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function normalizeVoiceTranscript(rawTranscript: any): Array<{ role: 'user' | 'assistant'; content: string }> {
    if (!Array.isArray(rawTranscript)) return [];
    return rawTranscript
        .map((item: any) => {
            const role: 'user' | 'assistant' = item?.role === 'assistant' ? 'assistant' : 'user';
            const content = String(item?.content || item?.text || '').replace(/\s+/g, ' ').trim();
            return { role, content };
        })
        .filter((item) => item.content.length > 0)
        .slice(-30);
}

function buildVoiceTranscriptText(transcript: Array<{ role: 'user' | 'assistant'; content: string }>) {
    return transcript
        .map((item) => `${item.role === 'assistant' ? 'Sofia voz' : 'Cliente'}: ${item.content}`)
        .join('\n')
        .slice(0, 10000);
}

async function summarizeVoiceTranscript(transcript: Array<{ role: 'user' | 'assistant'; content: string }>) {
    const transcriptText = buildVoiceTranscriptText(transcript);
    if (!transcriptText) return '';
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey || apiKey === 'placeholder-key') return transcriptText.slice(-700);

    try {
        const OpenAI = require('openai');
        const openai = new OpenAI({ apiKey });
        const response = await openai.chat.completions.create({
            model: process.env.OPENAI_MEMORY_SUMMARY_MODEL || process.env.OPENAI_DEFAULT_CHAT_MODEL || 'gpt-4o-mini',
            messages: [
                { role: 'system', content: 'Resume una llamada de voz entre Sofia de MegaGym y un cliente. Devuelve 2-4 frases utiles para continuidad futura por WhatsApp. Incluye solo datos relevantes: objetivo, molestias, rutina, dieta, progreso, dudas o compromisos. No inventes nada.' },
                { role: 'user', content: transcriptText }
            ],
            temperature: 0.2
        });
        return String(response.choices?.[0]?.message?.content || '').trim().slice(0, 900);
    } catch (e: any) {
        console.error('saveVoiceSessionMemory: error resumiendo transcript', e?.message);
        return transcriptText.slice(-700);
    }
}

function pickVoiceInteractionKey(transcript: Array<{ role: 'user' | 'assistant'; content: string }>) {
    const text = transcript.filter((item) => item.role === 'user').map((item) => item.content).join(' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (text.includes('dieta') || text.includes('comida') || text.includes('antojo') || text.includes('ansiedad')) return 'Converso por voz sobre nutricion';
    if (text.includes('dolor') || text.includes('molestia') || text.includes('lesion')) return 'Converso por voz sobre molestia o lesion';
    if (text.includes('rutina') || text.includes('ejercicio') || text.includes('entren')) return 'Converso por voz sobre entrenamiento';
    if (text.includes('pagar') || text.includes('renovar') || text.includes('membresia')) return 'Converso por voz sobre membresia o pago';
    return 'Converso por voz con Sofia';
}

function getLimaDateString(date = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Lima',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    });
    return formatter.format(date);
}

function parseLimaDate(dateString: string) {
    return new Date(`${dateString}T00:00:00-05:00`);
}

function addDaysToLimaDate(dateString: string, days: number) {
    const date = parseLimaDate(dateString);
    date.setUTCDate(date.getUTCDate() + days);
    return getLimaDateString(date);
}

function getMembershipPlanDetails(planName: string) {
    const normalized = String(planName || '').toLowerCase();
    if (normalized.includes('interdiario')) return { name: 'Plan Interdiario', price: 50, days: 30 };
    if (normalized.includes('trimestral') || normalized.includes('3') || normalized.includes('tres')) {
        return { name: 'Plan Trimestral', price: 150, days: 90 };
    }
    if (normalized.includes('bimestral') || normalized.includes('2') || normalized.includes('dos')) {
        return { name: 'Plan Bimestral', price: 120, days: 60 };
    }
    return { name: 'Plan Mensual', price: 70, days: 30 };
}

function buildMembershipRenewalData(
    adminInner: any,
    memberId: string,
    memberData: any,
    planName: string,
    paidAmount: number,
    paymentInfo: { orderId?: string; chargeId?: string; method?: string; operationCode?: string }
) {
    const plan = getMembershipPlanDetails(planName);
    const today = getLimaDateString();
    const currentEnd = String(memberData.endDate || '');
    const startDate = currentEnd >= today ? addDaysToLimaDate(currentEnd, 1) : today;
    const endDate = addDaysToLimaDate(startDate, plan.days - 1);
    const nowIso = new Date().toISOString();
    const debt = Math.max(0, Math.round(plan.price * 100) - Math.round(paidAmount * 100)) / 100;
    const membershipPeriodId = `membership_${memberId}_${startDate}_${Date.now()}`;
    const paymentId = paymentInfo.chargeId || paymentInfo.orderId || `payment_${membershipPeriodId}`;
    const receiptSnapshot = createBackendReceipt({
        reference: paymentInfo.chargeId || paymentInfo.orderId || `membership_${memberId}_${nowIso}`,
        memberName: memberData.name || 'Cliente', date: nowIso,
        amount: paidAmount, method: paymentInfo.method || 'Culqi', kind: 'membership', concept: plan.name,
        remainingBalance: debt, planPrice: plan.price, startDate, endDate, membershipPeriodId,
    });
    const payment = { paymentId, membershipPeriodId, amount: paidAmount, method: 'Culqi', date: nowIso, type: 'renewal_payment', ...paymentInfo, receiptSnapshot };
    const history = Array.isArray(memberData.membershipHistory)
        ? memberData.membershipHistory.map((period: any) =>
            period?.status === 'active' ? { ...period, status: 'closed' } : period
        )
        : [];
    history.push({
        id: membershipPeriodId,
        plan: plan.name, startDate, endDate, planPrice: plan.price,
        amountPaid: paidAmount, debt,
        status: startDate > today ? 'future' : 'active',
        payments: [payment],
        createdAt: nowIso
    });
    return {
        status: 'active', plan: plan.name, startDate, endDate,
        expirationDate: adminInner.firestore.Timestamp.fromDate(parseLimaDate(endDate)),
        amountPaid: paidAmount, planPrice: plan.price, debt,
        membershipHistory: history,
        payments: adminInner.firestore.FieldValue.arrayUnion(payment),
        assistantMemory: {
            ...(memberData.assistantMemory || {}),
            renewalIntent: null,
            renewalIntentText: null,
            renewalIntentAt: null,
            renewalFollowupSentAt: null,
            updatedAt: nowIso
        },
        paymentApprovedAt: nowIso
    };
}

function diffLimaDays(fromDateString: string, toDateString: string) {
    const from = parseLimaDate(fromDateString);
    const to = parseLimaDate(toDateString);
    return Math.round((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24));
}

function getLimaMinutesSinceMidnight(date = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Lima',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });
    const [hours, minutes] = formatter.format(date).split(':').map(Number);
    return (hours * 60) + minutes;
}

function parseClassTimeToMinutes(time: string) {
    const [hours, minutes] = String(time || '').split(':').map(Number);
    if (Number.isNaN(hours) || Number.isNaN(minutes)) {
        return null;
    }
    return (hours * 60) + minutes;
}

function formatClassTimeLabel(time: string) {
    if (time === '08:30') return '8:30 AM';
    if (time === '20:00') return '8:00 PM';
    return String(time || '');
}

async function createPaidClassBooking(db: any, phone: string, classId: string, bookingDate: string, paymentInfo: any) {
    if (!phone || !classId || !bookingDate) {
        throw new Error('Missing class booking payment data.');
    }

    const memberDoc = await findMemberByPhone(db, phone);
    if (!memberDoc) {
        throw new Error(`No member found for phone: ${phone}`);
    }

    const classRef = db.collection('classes').doc(String(classId));

    return db.runTransaction(async (transaction: any) => {
        const classDoc = await transaction.get(classRef);
        if (!classDoc.exists) {
            throw new Error('Class not found.');
        }

        const classData = classDoc.data() || {};
        // Public seat classes must use the reviewed reservation flow, not legacy unassigned Culqi allocation.
        if (classData.publicBookingEnabled === true) {
            throw new Error('This class requires the secure class reservation flow. Contact administration for payment reconciliation.');
        }
        if (classData.status === 'inactive') {
            throw new Error('Class is inactive.');
        }

        const bookingQuery = db.collection('bookings').where('classId', '==', String(classId));
        const bookingSnap = await transaction.get(bookingQuery);
        const activeBookings = bookingSnap.docs.filter((doc: any) => {
            const data = doc.data() || {};
            return (data.status || 'confirmed') !== 'cancelled';
        });

        const alreadyBooked = activeBookings.some((doc: any) => {
            const data = doc.data() || {};
            return data.memberId === memberDoc.id && data.date === bookingDate;
        });

        if (alreadyBooked) {
            throw new Error('Member already booked in this class for that date.');
        }

        const capacity = Math.max(1, Number(classData.capacity) || 0);
        if (activeBookings.length >= capacity) {
            throw new Error('Class is full.');
        }

        const bookingRef = db.collection('bookings').doc();
        const memberData = memberDoc.data() || {};
        const nowIso = new Date().toISOString();
        const receiptSnapshot = createBackendReceipt({
            reference: paymentInfo.chargeId || paymentInfo.orderId || bookingRef.id,
            memberName: memberData.name || 'Cliente', date: nowIso,
            amount: Number(paymentInfo.amount), method: paymentInfo.method || 'Culqi',
            kind: 'other', concept: `${classData.name || 'Clase grupal'} · ${bookingDate}`,
        });
        transaction.update(memberDoc.ref, {
            payments: admin.firestore.FieldValue.arrayUnion({
                amount: Number(paymentInfo.amount), method: paymentInfo.method || 'Culqi',
                date: nowIso, type: 'class_booking', receiptSnapshot,
            }),
        });
        transaction.update(classRef, { reservationVersion: admin.firestore.FieldValue.increment(1) });
        transaction.set(bookingRef, {
            memberId: memberDoc.id,
            classId: String(classId),
            date: bookingDate,
            status: 'confirmed',
            paymentType: 'class_booking',
            paymentAmount: paymentInfo.amount,
            paymentMethod: paymentInfo.method || 'Culqi',
            receiptSnapshot,
            culqiChargeId: paymentInfo.chargeId || '',
            culqiOrderId: paymentInfo.orderId || '',
            created_at: admin.firestore.FieldValue.serverTimestamp()
        });

        return {
            receiptSnapshot,
            bookingId: bookingRef.id,
            memberName: memberData.name || 'Cliente',
            phone: memberData.phone || phone,
            className: classData.name || 'Clase grupal',
            classTime: classData.time || classData.hour || '',
            instructor: classData.instructor || ''
        };
    });
}

async function applyDebtPayment(db: any, adminInner: any, phone: string, paymentInfo: any, review?: {tx: FirebaseFirestore.Transaction; member: FirebaseFirestore.DocumentSnapshot; paymentRef: FirebaseFirestore.DocumentReference}) {
    const memberDoc = review?.member || await findMemberByPhone(db, phone);
    if (!memberDoc) {
        throw new Error(`No member found for phone: ${phone}`);
    }

    const paidAmount = Math.max(0, Number(paymentInfo.amount) || 0);
    if (paidAmount <= 0) {
        throw new Error('Invalid debt payment amount.');
    }

    const memberRef = memberDoc.ref;
    const memberData = memberDoc.data() || {};
    const currentDebt = Math.max(0, Number(memberData.debt) || 0);
    const newDebt = Math.max(0, Math.round(currentDebt * 100) - Math.round(paidAmount * 100)) / 100;
    const addPayment = (previous: number) => (Math.round(previous * 100) + Math.round(paidAmount * 100)) / 100;
    const prevPaid = Number(memberData.amountPaid) || 0;
    const nowIso = new Date().toISOString();
    const paymentRef = review?.paymentRef || db.collection('payments').doc();
    const linkedPeriod = Math.round(paidAmount * 100) <= Math.round(currentDebt * 100) ? findDebtMembershipPeriod(memberData, currentDebt) : null;
    const periodDetails = linkedPeriod ? {
        membershipPeriodId: linkedPeriod.period.id,
        ...(Number.isFinite(linkedPeriod.period.planPrice) ? { planPrice: linkedPeriod.period.planPrice } : {}),
        ...(typeof linkedPeriod.period.startDate === 'string' && linkedPeriod.period.startDate ? { startDate: linkedPeriod.period.startDate } : {}),
        ...(typeof linkedPeriod.period.endDate === 'string' && linkedPeriod.period.endDate ? { endDate: linkedPeriod.period.endDate } : {}),
    } : {};
    const receiptSnapshot = createBackendReceipt({
        reference: paymentInfo.chargeId || paymentInfo.orderId || paymentRef.id,
        memberName: memberData.name || 'Cliente', date: nowIso,
        amount: paidAmount, method: paymentInfo.method || 'Culqi',
        kind: 'debt', concept: 'Pago de deuda', remainingBalance: newDebt, ...periodDetails,
    });
    const paymentRecord = {
        amount: paidAmount,
        method: paymentInfo.method || 'Culqi',
        type: 'debt_payment',
        paymentId: paymentRef.id,
        ...(review ? {operationCode: paymentInfo.operationCode} : {}),
        ...(linkedPeriod ? { membershipPeriodId: linkedPeriod.period.id } : {}),
        receiptSnapshot,
        date: nowIso,
        chargeId: paymentInfo.chargeId || '',
        orderId: paymentInfo.orderId || ''
    };
    const membershipHistory = linkedPeriod ? memberData.membershipHistory.map((period: any, index: number) => index === linkedPeriod.index ? {
        ...period,
        ...(Number.isFinite(period.amountPaid) ? { amountPaid: addPayment(period.amountPaid) } : {}),
        debt: newDebt,
        payments: [...(Array.isArray(period.payments) ? period.payments : []), paymentRecord],
    } : period) : null;
    const batch = review?.tx || db.batch();
    batch.update(memberRef, {
        debt: newDebt,
        amountPaid: addPayment(prevPaid),
        paymentApprovedAt: nowIso,
        ...(review ? {} : {
            culqiChargeId: paymentInfo.chargeId || memberData.culqiChargeId || '',
            culqiOrderId: paymentInfo.orderId || memberData.culqiOrderId || ''
        }),
        payments: adminInner.firestore.FieldValue.arrayUnion(paymentRecord),
        ...(membershipHistory ? { membershipHistory } : {}),
        updatedAt: adminInner.firestore.FieldValue.serverTimestamp()
    });

    batch.set(paymentRef, {
        paymentId: paymentRef.id,
        ...(review ? {operationCode: paymentInfo.operationCode} : {}),
        ...(linkedPeriod ? { membershipPeriodId: linkedPeriod.period.id } : {}),
        receiptSnapshot,
        type: 'debt_payment',
        memberName: memberData.name || 'Cliente',
        memberId: memberDoc.id,
        concept: 'Pago de deuda',
        amount: paidAmount,
        method: paymentInfo.method || 'Culqi',
        invoiceType: 'Boleta',
        date: new Date(nowIso),
        createdAt: adminInner.firestore.FieldValue.serverTimestamp()
    });

    if (!review) await batch.commit();

    return {
        receiptSnapshot,
        memberName: memberData.name || 'Cliente',
        phone: memberData.phone || phone,
        paidAmount,
        previousDebt: currentDebt,
        newDebt
    };
}


const WHATSAPP_MENU_FROM = 'whatsapp:+51907935299';
const WHATSAPP_MENU_HINT_INTERVAL_MS = 24 * 60 * 60 * 1000;
const WHATSAPP_MENU_HINT = '\uD83D\uDCA1 Si quieres ver opciones r\u00e1pidas, escribe *menu*.';
const WHATSAPP_MENU_FALLBACK = [
    '\u00a1Claro! \uD83D\uDE0A Estas son tus opciones:',
    '',
    '\u2022 Renovar membres\u00eda',
    '\u2022 Reservar FULLBODY',
    '\u2022 Hablar por voz',
    '\u2022 Ver mi rutina',
    '',
    'Escribe la opci\u00f3n que deseas y Sof\u00eda te ayudar\u00e1 al toque \uD83D\uDCAA'
].join('\n');

const WHATSAPP_MENU_INTENTS: Record<string, string> = {
    renew_membership: 'Quiero renovar mi membres\u00eda',
    'renovar membresia': 'Quiero renovar mi membres\u00eda',
    book_fullbody: 'Quiero reservar una clase FULLBODY',
    'reservar fullbody': 'Quiero reservar una clase FULLBODY',
    voice_session: 'Quiero hablar por voz contigo',
    'hablar por voz': 'Quiero hablar por voz contigo',
    view_routine: 'Quiero ver mi rutina',
    'ver mi rutina': 'Quiero ver mi rutina'
};

let whatsappMenuContentSidPromise: Promise<string> | null = null;

function normalizeWhatsAppMenuText(value: any) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s_]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function isWhatsAppMenuRequest(message: string) {
    const normalized = normalizeWhatsAppMenuText(message);
    return ['menu', 'opciones', 'ver opciones', 'mostrar menu'].includes(normalized);
}

async function shouldShowWhatsAppMenuHint(db: any, phone: string) {
    const latestMessage = await db.collection('messages')
        .where('phone', '==', phone)
        .orderBy('timestamp', 'desc')
        .limit(1)
        .get();

    if (latestMessage.empty) return true;

    const lastTimestamp = latestMessage.docs[0].data()?.timestamp;
    const lastMessageDate = lastTimestamp?.toDate?.();
    if (!(lastMessageDate instanceof Date)) return false;

    return Date.now() - lastMessageDate.getTime() >= WHATSAPP_MENU_HINT_INTERVAL_MS;
}

function resolveWhatsAppMenuIntent(requestBody: any) {
    const candidates = [
        requestBody?.ButtonPayload,
        requestBody?.ButtonText,
        requestBody?.Body
    ];

    if (requestBody?.InteractiveData) {
        try {
            const interactiveData = JSON.parse(String(requestBody.InteractiveData));
            candidates.push(
                interactiveData?.id,
                interactiveData?.title,
                interactiveData?.list_reply?.id,
                interactiveData?.list_reply?.title
            );
        } catch (error) {
            console.warn('WhatsApp menu: InteractiveData is not valid JSON.');
        }
    }

    for (const candidate of candidates) {
        const key = normalizeWhatsAppMenuText(candidate);
        if (key && WHATSAPP_MENU_INTENTS[key]) {
            return WHATSAPP_MENU_INTENTS[key];
        }
    }

    return '';
}

async function createWhatsAppMenuContent(accountSid: string, authToken: string) {
    const axios = require('axios');
    const response = await axios.post(
        'https://content.twilio.com/v1/Content',
        {
            friendly_name: 'megagym_sofia_menu',
            language: 'es',
            types: {
                'twilio/text': {
                    body: WHATSAPP_MENU_FALLBACK
                },
                'twilio/list-picker': {
                    body: '\u00a1Aqu\u00ed estoy! \uD83D\uDE0A Elige qu\u00e9 quieres hacer y te ayudo al toque:',
                    button: 'Ver opciones',
                    items: [
                        {
                            id: 'renew_membership',
                            item: 'Renovar membres\u00eda',
                            description: 'Recibe tu enlace seguro de pago'
                        },
                        {
                            id: 'book_fullbody',
                            item: 'Reservar FULLBODY',
                            description: 'Elige entre 8:30 AM y 8:00 PM'
                        },
                        {
                            id: 'voice_session',
                            item: 'Hablar por voz',
                            description: 'Conversa por voz con Sof\u00eda'
                        },
                        {
                            id: 'view_routine',
                            item: 'Ver mi rutina',
                            description: 'Consulta tu entrenamiento personalizado'
                        }
                    ]
                }
            }
        },
        {
            auth: { username: accountSid, password: authToken },
            headers: { 'Content-Type': 'application/json' }
        }
    );

    const contentSid = String(response.data?.sid || '');
    if (!contentSid.startsWith('HX')) {
        throw new Error('Twilio did not return a valid Content SID for the menu.');
    }
    return contentSid;
}

async function getWhatsAppMenuContentSid(db: any, accountSid: string, authToken: string) {
    const configuredSid = String(process.env.TWILIO_WHATSAPP_MENU_CONTENT_SID || '').trim();
    if (configuredSid) return configuredSid;

    if (!whatsappMenuContentSidPromise) {
        whatsappMenuContentSidPromise = (async () => {
            const settingsRef = db.collection('settings').doc('whatsappMenu');
            const settingsDoc = await settingsRef.get();
            const savedSid = String(settingsDoc.data()?.contentSid || '').trim();
            if (savedSid) return savedSid;

            const contentSid = await createWhatsAppMenuContent(accountSid, authToken);
            await settingsRef.set({
                contentSid,
                friendlyName: 'megagym_sofia_menu',
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
            return contentSid;
        })().catch((error) => {
            whatsappMenuContentSidPromise = null;
            throw error;
        });
    }

    return whatsappMenuContentSidPromise;
}

async function sendWhatsAppMenu(db: any, phone: string) {
    const accountSid = String(process.env.TWILIO_ACCOUNT_SID || '');
    const authToken = String(process.env.TWILIO_AUTH_TOKEN || '');
    if (!accountSid || !authToken) {
        throw new Error('Missing Twilio credentials for the WhatsApp menu.');
    }

    const twilioClient = require('twilio')(accountSid, authToken);
    const contentSid = await getWhatsAppMenuContentSid(db, accountSid, authToken);
    await twilioClient.messages.create({
        from: WHATSAPP_MENU_FROM,
        to: 'whatsapp:' + phone,
        contentSid
    });
}


export const twilioWebhookWhatsapp = functions
    .runWith({ memory: '1GB', timeoutSeconds: 120 })
    .https.onRequest(async (req, res) => {
        const adminInner = require('firebase-admin');
        if (!adminInner.apps.length) adminInner.initializeApp();
        const db = adminInner.firestore();

        let incomingMsg = req.body.Body || '';
        const from = req.body.From;
        const phone = from.replace('whatsapp:', '');

        const menuIntent = resolveWhatsAppMenuIntent(req.body);
        if (menuIntent) {
            incomingMsg = menuIntent;
        }

        const mediaUrl = req.body.MediaUrl0;
        const mediaType = req.body.MediaContentType0;

        if (mediaUrl && mediaType?.startsWith('audio/')) {
            try {
                const { transcribeAudio } = require('./bot/transcription');
                const transcription = await transcribeAudio(mediaUrl, process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
                if (transcription) {
                    incomingMsg = transcription;
                }
            } catch (err) {
                console.error("Transcription Error:", err);
            }
        }

        console.log(`Msg from ${phone}: ${incomingMsg || '[Sin texto/Media]'}`);

        try {
            const isMenuRequest = isWhatsAppMenuRequest(incomingMsg);
            const shouldShowMenuHint = !isMenuRequest && await shouldShowWhatsAppMenuHint(db, phone);

            await db.collection('messages').add({
                phone,
                content: incomingMsg,
                direction: 'inbound',
                timestamp: adminInner.firestore.FieldValue.serverTimestamp()
            });
            if (isMenuRequest) {
                try {
                    await sendWhatsAppMenu(db, phone);
                    await db.collection('messages').add({
                        phone,
                        content: '[Menu interactivo de Sofia]',
                        direction: 'outbound',
                        timestamp: adminInner.firestore.FieldValue.serverTimestamp(),
                        source: 'whatsapp_interactive_menu'
                    });
                    res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
                    return;
                } catch (menuError: any) {
                    console.error('WhatsApp menu: interactive list could not be sent.', menuError?.message || menuError);
                    await db.collection('messages').add({
                        phone,
                        content: WHATSAPP_MENU_FALLBACK,
                        direction: 'outbound',
                        timestamp: adminInner.firestore.FieldValue.serverTimestamp(),
                        source: 'whatsapp_menu_fallback'
                    });
                    const safeFallback = WHATSAPP_MENU_FALLBACK.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response><Message>' + safeFallback + '</Message></Response>');
                    return;
                }
            }

            const bot = require('./bot/messageProcessor');
            const botReply = await bot.processMessage(db, phone, incomingMsg, undefined, mediaType?.startsWith('image/') ? { mediaUrl, mediaType } : undefined);
            const replyText = shouldShowMenuHint && !botReply.startsWith('❌ *Pago por Yape no aprobado*')
                ? botReply + '\n\n' + WHATSAPP_MENU_HINT
                : botReply;

            await db.collection('messages').add({
                phone,
                content: replyText,
                direction: 'outbound',
                timestamp: adminInner.firestore.FieldValue.serverTimestamp()
            });

            const safeReply = (replyText || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const twiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${safeReply}</Message></Response>`;
            res.type('text/xml').send(twiml);
        } catch (error: any) {
            console.error("Error processing message:", error);
            res.status(500).send("AI Error");
        }
    });

export const culqiWebhook = functions
    .runWith({ memory: '512MB' })
    .https.onRequest(async (req, res) => {
        const adminInner = require('firebase-admin');
        if (!adminInner.apps.length) adminInner.initializeApp();
        const db = adminInner.firestore();

        try {
            const event = req.body;
            console.log("Culqi Webhook Event:", event.type);

            if (event.type === 'checkout.order.paid') {
                const order = event.data;
                const phone = order.metadata?.phone;
                const planName = order.metadata?.planName;
                const paymentType = order.metadata?.paymentType || 'membership';
                const classId = order.metadata?.classId || '';
                const bookingDate = order.metadata?.bookingDate || '';

                if (phone) {
                    if (paymentType === 'class_booking') {
                        const booking = await createPaidClassBooking(db, phone, classId, bookingDate, {
                            amount: order.amount / 100,
                            method: 'Culqi',
                            orderId: order.id
                        });

                        const twilioClientObj = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
                        const classTimeLabel = booking.classTime ? ` a las ${formatClassTimeLabel(booking.classTime)}` : '';
                        await sendPaymentReceiptMessage(db, twilioClientObj, booking.phone, `${formatPaymentReceipt(booking.receiptSnapshot)}\n\nReserva: ${booking.className}\nFecha de clase: ${bookingDate}${classTimeLabel}\nInstructor: ${booking.instructor}`, booking.receiptSnapshot.reference);
                    } else if (paymentType === 'debt_payment') {
                        const debtPayment = await applyDebtPayment(db, adminInner, phone, {
                            amount: order.amount / 100,
                            method: 'Culqi',
                            orderId: order.id
                        });

                        const twilioClientObj = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
                        await sendPaymentReceiptMessage(db, twilioClientObj, debtPayment.phone, formatPaymentReceipt(debtPayment.receiptSnapshot), debtPayment.receiptSnapshot.reference);
                    } else {
                        const memberDoc = await findMemberByPhone(db, phone);
                        if (memberDoc) {
                            const memberRef = memberDoc.ref;
                            const memberData = memberDoc.data();
                            const paidAmount = order.amount / 100;
                            const renewal = buildMembershipRenewalData(adminInner, memberDoc.id, memberData, planName, paidAmount, { orderId: order.id });

                            await memberRef.update({
                                ...renewal,
                                culqiOrderId: order.id
                            });

                            const period = renewal.membershipHistory[renewal.membershipHistory.length - 1];
                            const voucher = formatPaymentReceipt(period.payments[0].receiptSnapshot);

                            const twilioClientObj = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
                            await sendPaymentReceiptMessage(db, twilioClientObj, memberData.phone || phone, voucher, order.id);
                        }
                    }
                }
            }
            res.status(200).send("OK");
        } catch (error: any) {
            console.error("Culqi Webhook Error:", error);
            res.status(500).send(error.message);
        }
    });

export const createCulqiCharge = functions
    .runWith({ memory: '512MB' })
    .https.onRequest(async (req, res) => {
        const cors = require('cors')({ origin: true });
        cors(req, res, async () => {
            try {
                const { token, email, amount, orderId, phone, planName, paymentType, classId, bookingDate } = req.body;
                if (paymentType === 'class_booking' && classId) {
                    // Only classes that opened public seat booking are diverted to the reviewed flow.
                    const classDoc = await admin.firestore().collection('classes').doc(String(classId)).get();
                    if (classDoc.exists && classDoc.data()?.publicBookingEnabled === true) {
                        res.status(409).json({ success: false, error: 'Use the secure class reservation flow for this class.' });
                        return;
                    }
                }
                const CULQI_PRIVATE_KEY = process.env.CULQI_PRIVATE_KEY;
                if (!CULQI_PRIVATE_KEY) throw new Error('CULQI_PRIVATE_KEY not set');

                const axios = require('axios');
                const chargePayload: any = {
                    amount,
                    currency_code: 'PEN',
                    email,
                    source_id: token,
                    metadata: {
                        phone: phone || '',
                        planName: planName || '',
                        orderId: orderId || '',
                        paymentType: paymentType || 'membership',
                        classId: classId || '',
                        bookingDate: bookingDate || ''
                    }
                };

                const chargeRes = await axios.post('https://api.culqi.com/v2/charges', chargePayload, {
                    headers: {
                        'Authorization': `Bearer ${CULQI_PRIVATE_KEY}`,
                        'Content-Type': 'application/json'
                    }
                });

                const charge = chargeRes.data;
                if (charge.object === 'error') {
                    res.status(400).json({ success: false, error: charge.user_message || 'Error al cobrar' });
                    return;
                }

                console.log('Charge result:', JSON.stringify({ id: charge.id, object: charge.object, outcome: charge.outcome, paid: charge.paid }));
                if (charge.object !== 'error' && phone) {
                    const adminInner = require('firebase-admin');
                    if (!adminInner.apps.length) adminInner.initializeApp();
                    const db = adminInner.firestore();

                    if (paymentType === 'debt_payment') {
                        const debtPayment = await applyDebtPayment(db, adminInner, phone, {
                            amount: amount / 100,
                            method: 'Culqi',
                            chargeId: charge.id,
                            orderId: orderId || ''
                        });

                        const twilioClientObj = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
                        await sendPaymentReceiptMessage(db, twilioClientObj, debtPayment.phone, formatPaymentReceipt(debtPayment.receiptSnapshot), debtPayment.receiptSnapshot.reference);
                    } else if (paymentType === 'class_booking') {
                        const booking = await createPaidClassBooking(db, phone, String(classId || ''), String(bookingDate || ''), {
                            amount: amount / 100,
                            method: 'Culqi',
                            chargeId: charge.id,
                            orderId: orderId || ''
                        });

                        const twilioClientObj = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
                        const classTimeLabel = booking.classTime ? ` a las ${formatClassTimeLabel(booking.classTime)}` : '';
                        await sendPaymentReceiptMessage(db, twilioClientObj, booking.phone, `${formatPaymentReceipt(booking.receiptSnapshot)}\n\nReserva: ${booking.className}\nFecha de clase: ${bookingDate}${classTimeLabel}\nInstructor: ${booking.instructor}`, booking.receiptSnapshot.reference);
                    } else {
                        const memberDoc = await findMemberByPhone(db, phone);
                        if (memberDoc) {
                            const memberData = memberDoc.data();
                            const paidAmount = amount / 100;
                            const renewal = buildMembershipRenewalData(adminInner, memberDoc.id, memberData, planName, paidAmount, { chargeId: charge.id, orderId: orderId || '' });

                            await memberDoc.ref.update({
                                ...renewal,
                                culqiChargeId: charge.id
                            });
                            console.log(`Member updated: ${memberDoc.id}`);

                            const period = renewal.membershipHistory[renewal.membershipHistory.length - 1];
                            const voucher = formatPaymentReceipt(period.payments[0].receiptSnapshot);

                            try {
                                const twilioClientObj = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
                                await sendPaymentReceiptMessage(db, twilioClientObj, memberData.phone || phone, voucher, charge.id);
                                await memberDoc.ref.update({
                                    lastVoucherQueuedAt: adminInner.firestore.FieldValue.serverTimestamp(),
                                    lastVoucherPaymentReference: charge.id
                                });
                            } catch (voucherError: any) {
                                console.error('createCulqiCharge: payment approved but voucher could not be queued', {
                                    memberId: memberDoc.id,
                                    chargeId: charge.id,
                                    code: voucherError?.code,
                                    message: voucherError?.message
                                });
                                await memberDoc.ref.update({
                                    lastVoucherErrorAt: adminInner.firestore.FieldValue.serverTimestamp(),
                                    lastVoucherErrorCode: String(voucherError?.code || 'unknown'),
                                    lastVoucherPaymentReference: charge.id
                                });
                            }
                        } else {
                            console.warn(`No member found for phone: ${phone}`);
                        }
                    }
                }

                res.status(200).json({ success: true, chargeId: charge.id });
            } catch (error: any) {
                const culqiErr = error.response?.data;
                console.error('createCulqiCharge error:', JSON.stringify(culqiErr) || error.message);
                const userMsg = culqiErr?.user_message || culqiErr?.merchant_message || error.message;
                res.status(500).json({ success: false, error: userMsg, code: culqiErr?.code });
            }
        });
    });

export const generateCulqiLink = functions
    .runWith({ memory: '512MB' })
    .https.onRequest(async (req, res) => {
        const { phone, planName, paymentType, classId, bookingDate, amount } = req.body;
        const { generatePaymentLink } = require('./tools/paymentHandler');
        try {
            const url = await generatePaymentLink(phone, planName, { paymentType, classId, bookingDate, amount });
            res.status(200).json({ url });
        } catch (e: any) {
            res.status(500).json({ error: e.message });
        }
    });

export const sendManualWhatsAppMessage = functions
    .runWith({ memory: '512MB', timeoutSeconds: 120 })
    .https.onCall(async (data: any) => {
        const adminInner = require('firebase-admin');
        if (!adminInner.apps.length) adminInner.initializeApp();
        const db = adminInner.firestore();

        const phone = String(data?.phone || '').trim();
        const content = String(data?.content || '').trim();

        if (!phone) {
            throw new functions.https.HttpsError('invalid-argument', 'El pago no tiene un teléfono registrado.');
        }

        if (!content) {
            throw new functions.https.HttpsError('invalid-argument', 'El voucher no tiene contenido para enviar.');
        }

        const whatsappPhone = normalizeWhatsappRecipient(phone);
        const accountSid = String(process.env.TWILIO_ACCOUNT_SID || '');
        const authToken = String(process.env.TWILIO_AUTH_TOKEN || '');
        if (!accountSid || !authToken) {
            throw new functions.https.HttpsError('failed-precondition', 'La integración de WhatsApp no está configurada.');
        }

        const twilioClient = require('twilio')(accountSid, authToken);
        try {
            await twilioClient.messages.create({
                from: 'whatsapp:+51907935299',
                to: `whatsapp:${whatsappPhone}`,
                body: content
            });
        } catch (error: any) {
            console.error('sendManualWhatsAppMessage Twilio error:', {
                code: error?.code,
                message: error?.message,
                recipient: whatsappPhone
            });

            if (error?.code === 21211 || error?.code === 21614) {
                throw new functions.https.HttpsError('invalid-argument', 'El teléfono del cliente no es válido para WhatsApp.');
            }
            if (error?.code === 63016) {
                throw new functions.https.HttpsError('failed-precondition', 'La clienta debe escribir primero al WhatsApp de MegaGym para abrir la conversación.');
            }
            throw new functions.https.HttpsError('internal', 'Twilio no pudo enviar el voucher. Intenta nuevamente.');
        }

        await db.collection('messages').add({
            phone: whatsappPhone,
            content,
            direction: 'outbound',
            timestamp: adminInner.firestore.FieldValue.serverTimestamp(),
            source: 'manual_dashboard'
        });

        return { success: true };
    });

interface ScheduledReminderSendInput {
    db: any;
    adminInner: any;
    twilioClient: any;
    from: string;
    phone: string;
    content: string;
    source: string;
    deliveryId: string;
    memberId: string;
    memberRef: any;
    membershipCycle: string;
    stage: string | number;
    isStillEligible: (member: any) => boolean;
}

async function sendScheduledReminder(input: ScheduledReminderSendInput) {
    const deliveryRef = input.db.collection('scheduledReminderDeliveries').doc(input.deliveryId);
    const now = Date.now();
    const leaseUntil = input.adminInner.firestore.Timestamp.fromMillis(now + (15 * 60 * 1000));

    const claimed = await input.db.runTransaction(async (transaction: any) => {
        const memberSnapshot = await transaction.get(input.memberRef);
        const deliverySnapshot = await transaction.get(deliveryRef);

        if (!memberSnapshot.exists || !input.isStillEligible(memberSnapshot.data() || {})) return false;
        // At-most-once application attempt per deterministic stage. Ambiguous Twilio failures
        // remain visible for manual reconciliation instead of being retried automatically.
        if (deliverySnapshot.exists) return false;

        transaction.create(deliveryRef, {
            memberId: input.memberId,
            phone: input.phone,
            source: input.source,
            membershipCycle: input.membershipCycle,
            stage: String(input.stage),
            status: 'sending',
            leaseUntil,
            attemptCount: 1,
            updatedAt: input.adminInner.firestore.FieldValue.serverTimestamp(),
            createdAt: input.adminInner.firestore.FieldValue.serverTimestamp()
        });
        return true;
    });

    if (!claimed) return false;

    let twilioSid = '';
    try {
        const sentMessage = await input.twilioClient.messages.create({
            from: input.from,
            to: `whatsapp:${input.phone}`,
            body: input.content
        });
        twilioSid = String(sentMessage?.sid || 'accepted');

        try {
            await deliveryRef.set({
                status: 'sent',
                twilioSid,
                sentAt: input.adminInner.firestore.FieldValue.serverTimestamp(),
                leaseUntil: input.adminInner.firestore.FieldValue.delete(),
                updatedAt: input.adminInner.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
        } catch (deliveryError) {
            // Twilio already accepted the message. Do not report the whole scheduled run as failed,
            // because an automatic retry could send the same WhatsApp again.
            console.error(`Reminder ${input.deliveryId} was accepted by Twilio but its ledger update failed:`, deliveryError);
            return true;
        }

        try {
            await input.db.collection('messages').add({
                phone: input.phone,
                content: input.content,
                direction: 'outbound',
                timestamp: input.adminInner.firestore.FieldValue.serverTimestamp(),
                source: input.source,
                reminderDeliveryId: input.deliveryId,
                twilioSid
            });
        } catch (historyError) {
            // Delivery is already recorded as sent. A missing dashboard history entry must not
            // trigger a second customer-facing message.
            console.error(`Reminder ${input.deliveryId} was sent but message history could not be saved:`, historyError);
        }
        return true;
    } catch (error: any) {
        if (!twilioSid) {
            try {
                await deliveryRef.set({
                    status: 'uncertain',
                    lastError: String(error?.message || error).slice(0, 500),
                    failedAt: input.adminInner.firestore.FieldValue.serverTimestamp(),
                    leaseUntil: input.adminInner.firestore.FieldValue.delete(),
                    updatedAt: input.adminInner.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
            } catch (ledgerError) {
                console.error(`Could not record failed reminder ${input.deliveryId}:`, ledgerError);
            }
        }
        throw error;
    }
}

export const membershipReminder = functions
    .runWith({ memory: '512MB', timeoutSeconds: 300 })
    .pubsub.schedule('0 19 * * *')
    .timeZone('America/Lima')
    .onRun(async () => {
        const adminInner = require('firebase-admin');
        if (!adminInner.apps.length) adminInner.initializeApp();
        const db = adminInner.firestore();

        const todayStr = getLimaDateString();
        const twilioClient = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
        const FROM = 'whatsapp:+51907935299';
        let membersSnap = await db.collection('members').get();
        let activatedFutureMembership = false;

        // Promote future-period debt when its membership start date arrives. Without this
        // transition the balance remains hidden in futureDebt and never enters the reminder flow.
        for (const doc of membersSnap.docs) {
            const member = doc.data();
            if (!shouldActivateFutureMembership(member, todayStr)) continue;

            try {
                const activated = await db.runTransaction(async (transaction: any) => {
                    const freshSnapshot = await transaction.get(doc.ref);
                    if (!freshSnapshot.exists) return false;
                    const freshMember = freshSnapshot.data() || {};
                    if (!shouldActivateFutureMembership(freshMember, todayStr)) return false;

                    const futureStartDate = String(freshMember.futureDebtStartDate || '');
                    const futureDebt = Math.max(0, Number(freshMember.futureDebt) || 0);
                    const currentDebt = Math.max(0, Number(freshMember.debt) || 0);
                    const membershipHistory = Array.isArray(freshMember.membershipHistory)
                        ? freshMember.membershipHistory.map((period: any) => {
                            if (period?.startDate === futureStartDate && period?.status === 'future') {
                                return { ...period, status: 'active' };
                            }
                            return period;
                        })
                        : freshMember.membershipHistory;

                    transaction.set(doc.ref, {
                        debt: currentDebt + futureDebt,
                        futureDebt: 0,
                        futureDebtStartDate: '',
                        futureDebtPlan: '',
                        futureDebtPlanPrice: 0,
                        ...(Array.isArray(freshMember.membershipHistory) ? { membershipHistory } : {}),
                        futureDebtActivatedAt: adminInner.firestore.FieldValue.serverTimestamp(),
                        updatedAt: adminInner.firestore.FieldValue.serverTimestamp()
                    }, { merge: true });
                    return true;
                });
                activatedFutureMembership = activatedFutureMembership || activated;
            } catch (e) {
                console.error(`Error activating future membership for ${doc.id}:`, e);
            }
        }

        if (activatedFutureMembership) {
            membersSnap = await db.collection('members').get();
        }

        // Keep the persisted lifecycle aligned with the same date policy used by reminders.
        // Explicit inactive/prospect values remain administrative overrides.
        for (const doc of membersSnap.docs) {
            try {
                await db.runTransaction(async (transaction: any) => {
                    const freshSnapshot = await transaction.get(doc.ref);
                    if (!freshSnapshot.exists) return;

                    const freshMember = freshSnapshot.data() || {};
                    const storedStatus = String(freshMember.status || '').trim().toLowerCase();
                    const derivedStatus = deriveMembershipLifecycleStatus(freshMember, todayStr);
                    const canSynchronize = !['inactive', 'prospect'].includes(storedStatus)
                        && ['active', 'overdue', 'inactive'].includes(derivedStatus);

                    if (canSynchronize && derivedStatus !== storedStatus) {
                        transaction.set(doc.ref, {
                            status: derivedStatus,
                            statusDerivedAt: adminInner.firestore.FieldValue.serverTimestamp()
                        }, { merge: true });
                    }
                });
            } catch (e) {
                console.error(`Error synchronizing membership status for ${doc.id}:`, e);
            }
        }

        // Use the synchronized documents for planning. Each delivery also re-checks the
        // current member record transactionally before claiming its deterministic key.
        membersSnap = await db.collection('members').get();

        // Upcoming expiration reminder.
        for (const doc of membersSnap.docs) {
            const member = doc.data();
            const phone = String(member.phone || '').trim();
            const endDate = String(member.endDate || '');
            const stage = getUpcomingExpiryReminderStage(member, todayStr);
            if (!phone || stage === null) continue;

            const name = (member.name || 'amigo').split(' ')[0];
            const msg = `¡Hola ${name}! 😊 Te aviso que tu membresía en MegaGym vence en 3 días. ¡Renueva a tiempo y no pierdas el ritmo! 💪🔥`;
            const deliveryId = buildReminderDeliveryId(doc.id, 'membership', endDate, `minus-${stage}`);
            try {
                const sent = await sendScheduledReminder({
                    db, adminInner, twilioClient, from: FROM, phone, content: msg,
                    source: 'scheduled_membership_reminder', deliveryId,
                    memberId: doc.id, memberRef: doc.ref, membershipCycle: endDate, stage: `minus-${stage}`,
                    isStillEligible: (freshMember: any) => String(freshMember.phone || '').trim() === phone
                        && String(freshMember.endDate || '') === endDate
                        && getUpcomingExpiryReminderStage(freshMember, todayStr) === stage
                });
                if (sent) console.log(`Membership reminder sent to ${phone}`);
            } catch (e) {
                console.error(`Error sending membership reminder to ${phone}:`, e);
            }
        }

        // Deferred-renewal and overdue reminders. Members with debt use the debt flow instead.
        for (const doc of membersSnap.docs) {
            const member = doc.data();
            const phone = String(member.phone || '').trim();
            const endDate = String(member.endDate || '');
            if (!phone || !endDate || !canReceiveAutomatedMembershipReminder(member, todayStr)) continue;
            if (Number(member.debt) > 0) continue;

            const name = (member.name || 'amigo').split(' ')[0];
            const lifecycleStatus = deriveMembershipLifecycleStatus(member, todayStr);
            const daysOverdue = diffLimaDays(endDate, todayStr);
            const renewalIntent = member.assistantMemory || {};
            const renewalIntentAt = renewalIntent.renewalIntentAt?.toDate?.();
            const renewalIntentDate = renewalIntentAt ? getLimaDateString(renewalIntentAt) : '';
            const intentBelongsToCurrentCycle = !!renewalIntentDate && diffLimaDays(endDate, renewalIntentDate) > 0;
            let deferredFollowupHandled = false;

            if (lifecycleStatus === 'overdue' && intentBelongsToCurrentCycle && renewalIntent.renewalIntent === 'continue_pay_later' && renewalIntentAt && !renewalIntent.renewalFollowupSentAt) {
                const daysSinceIntent = diffLimaDays(renewalIntentDate, todayStr);
                if (daysSinceIntent >= 5) {
                    const intentKey = String(renewalIntentAt.getTime());
                    const msg = `¡Hola ${name}! 😊 Te recuerdo con calma que tu renovación de MegaGym quedó pendiente. Cuando puedas, regularízala para seguir entrenando normal 💪`;
                    const deliveryId = buildReminderDeliveryId(doc.id, 'deferred-renewal', endDate, intentKey);
                    try {
                        const sent = await sendScheduledReminder({
                            db, adminInner, twilioClient, from: FROM, phone, content: msg,
                            source: 'scheduled_deferred_renewal_followup', deliveryId,
                            memberId: doc.id, memberRef: doc.ref, membershipCycle: endDate, stage: intentKey,
                            isStillEligible: (freshMember: any) => {
                                const freshMemory = freshMember.assistantMemory || {};
                                const freshIntentAt = freshMemory.renewalIntentAt?.toDate?.();
                                const freshIntentDate = freshIntentAt ? getLimaDateString(freshIntentAt) : '';
                                return String(freshMember.phone || '').trim() === phone
                                    && String(freshMember.endDate || '') === endDate
                                    && Number(freshMember.debt) <= 0
                                    && deriveMembershipLifecycleStatus(freshMember, todayStr) === 'overdue'
                                    && freshMemory.renewalIntent === 'continue_pay_later'
                                    && !!freshIntentAt
                                    && diffLimaDays(endDate, freshIntentDate) > 0
                                    && freshIntentAt.getTime() === renewalIntentAt.getTime()
                                    && !freshMemory.renewalFollowupSentAt;
                            }
                        });
                        if (sent) {
                            await db.runTransaction(async (transaction: any) => {
                                const freshSnapshot = await transaction.get(doc.ref);
                                if (!freshSnapshot.exists) return;
                                const freshMemory = freshSnapshot.data()?.assistantMemory || {};
                                const freshIntentAt = freshMemory.renewalIntentAt?.toDate?.();
                                if (!freshIntentAt || freshIntentAt.getTime() !== renewalIntentAt.getTime()) return;

                                const followupUpdate: Record<string, any> = {
                                    'assistantMemory.renewalFollowupSentAt': adminInner.firestore.FieldValue.serverTimestamp(),
                                    'assistantMemory.updatedAt': adminInner.firestore.FieldValue.serverTimestamp()
                                };
                                if (daysOverdue === 1 || daysOverdue === 7) {
                                    followupUpdate.lastOverdueReminderDay = daysOverdue;
                                    followupUpdate.lastOverdueReminderEndDate = endDate;
                                    followupUpdate.lastOverdueReminderAt = adminInner.firestore.FieldValue.serverTimestamp();
                                }
                                transaction.update(doc.ref, followupUpdate);
                            });
                            console.log(`Deferred renewal follow-up sent to ${phone}`);
                        }
                        deferredFollowupHandled = true;
                    } catch (e) {
                        console.error(`Error sending deferred renewal follow-up to ${phone}:`, e);
                    }
                }
            }
            if (deferredFollowupHandled) continue;

            const stage = getOverdueReminderStage(member, todayStr);
            if (stage === null) continue;
            if (member.lastOverdueReminderEndDate === endDate && Number(member.lastOverdueReminderDay) === stage) continue;

            const msg = stage === 1
                ? `¡Hola ${name}! 😊 Te recordamos que tu membresía venció ayer. ¿Deseas renovarla para seguir entrenando en MegaGym?`
                : `¡Hola ${name}! 😊 Te escribo para confirmar si deseas renovar tu membresía de MegaGym. Si quieres continuar, puedo ayudarte por aquí 💪`;
            const deliveryId = buildReminderDeliveryId(doc.id, 'overdue', endDate, stage);

            try {
                const sent = await sendScheduledReminder({
                    db, adminInner, twilioClient, from: FROM, phone, content: msg,
                    source: 'scheduled_overdue_membership_reminder', deliveryId,
                    memberId: doc.id, memberRef: doc.ref, membershipCycle: endDate, stage,
                    isStillEligible: (freshMember: any) => String(freshMember.phone || '').trim() === phone
                        && String(freshMember.endDate || '') === endDate
                        && getOverdueReminderStage(freshMember, todayStr) === stage
                });
                if (sent) {
                    await doc.ref.set({
                        lastOverdueReminderDay: stage,
                        lastOverdueReminderEndDate: endDate,
                        lastOverdueReminderAt: adminInner.firestore.FieldValue.serverTimestamp()
                    }, { merge: true });
                    console.log(`Overdue reminder sent to ${phone} (day ${stage})`);
                }
            } catch (e) {
                console.error(`Error sending overdue reminder to ${phone}:`, e);
            }
        }

        // Weekly debt reminder, only while the membership is active or recently overdue.
        for (const doc of membersSnap.docs) {
            const member = doc.data();
            const phone = String(member.phone || '').trim();
            const startDate = String(member.startDate || '');
            const week = getDebtReminderWeek(member, todayStr);
            if (!phone || !startDate || week === null) continue;

            const name = (member.name || 'amigo').split(' ')[0];
            const debt = Number(member.debt).toFixed(2);
            const msg = `¡Hola ${name}! 😊 Te recuerdo que tienes un saldo pendiente de S/ ${debt} en MegaGym. Cuando puedas lo coordinas con nosotros 💪`;
            const deliveryId = buildReminderDeliveryId(doc.id, 'debt', startDate, `week-${week}`);

            try {
                const sent = await sendScheduledReminder({
                    db, adminInner, twilioClient, from: FROM, phone, content: msg,
                    source: 'scheduled_debt_reminder', deliveryId,
                    memberId: doc.id, memberRef: doc.ref, membershipCycle: startDate, stage: `week-${week}`,
                    isStillEligible: (freshMember: any) => String(freshMember.phone || '').trim() === phone
                        && String(freshMember.startDate || '') === startDate
                        && getDebtReminderWeek(freshMember, todayStr) === week
                });
                if (sent) console.log(`Debt reminder sent to ${phone} (week ${week})`);
            } catch (e) {
                console.error(`Error sending debt reminder to ${phone}:`, e);
            }
        }

        return null;
    });

export const classBookingReminder = functions
    .runWith({ memory: '512MB', timeoutSeconds: 300 })
    .pubsub.schedule('*/30 * * * *')
    .timeZone('America/Lima')
    .onRun(async () => {
        const adminInner = require('firebase-admin');
        if (!adminInner.apps.length) adminInner.initializeApp();
        const db = adminInner.firestore();

        const todayStr = getLimaDateString();
        const nowMinutes = getLimaMinutesSinceMidnight();
        const reminderWindowStart = nowMinutes + 90;
        const reminderWindowEnd = nowMinutes + 150;

        const twilioClient = require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
        const FROM = 'whatsapp:+51907935299';

        const bookingsSnap = await db.collection('bookings')
            .where('date', '==', todayStr)
            .where('status', '==', 'confirmed')
            .get();

        for (const bookingDoc of bookingsSnap.docs) {
            const booking = bookingDoc.data() || {};
            if (booking.classReminderSentAt) {
                continue;
            }

            const classDoc = await db.collection('classes').doc(String(booking.classId || '')).get();
            if (!classDoc.exists) {
                continue;
            }

            const classData = classDoc.data() || {};
            const classTime = String(classData.time || classData.hour || '');
            const classTimeMinutes = parseClassTimeToMinutes(classTime);
            if (classTimeMinutes === null) {
                continue;
            }

            const bookingCreatedAt = booking.created_at?.toDate?.();
            if (bookingCreatedAt) {
                const bookingCreatedDate = getLimaDateString(bookingCreatedAt);
                const bookingCreatedMinutes = getLimaMinutesSinceMidnight(bookingCreatedAt);
                const minutesBetweenBookingAndClass = classTimeMinutes - bookingCreatedMinutes;

                // Skip reminders for late same-day bookings made within the previous 2 hours.
                if (bookingCreatedDate === todayStr && minutesBetweenBookingAndClass <= 120) {
                    continue;
                }
            }

            if (classTimeMinutes < reminderWindowStart || classTimeMinutes > reminderWindowEnd) {
                continue;
            }

            const memberDoc = booking.memberId
                ? await db.collection('members').doc(String(booking.memberId)).get()
                : null;

            if (!memberDoc?.exists) {
                continue;
            }

            const member = memberDoc.data() || {};
            const phone = member.phone;
            if (!phone) {
                continue;
            }

            const firstName = String(member.name || 'amigo').split(' ')[0];
            const className = classData.name || 'FULLBODY';
            const instructor = classData.instructor || 'LIZ PIA';
            const msg = `¡Hola ${firstName}! 😊 Te recordamos tu clase de ${className} con ${instructor} hoy a las ${formatClassTimeLabel(classTime)}. Te esperamos en MegaGym 💪`;

            try {
                await twilioClient.messages.create({
                    from: FROM,
                    to: `whatsapp:${phone}`,
                    body: msg
                });

                await db.collection('messages').add({
                    phone,
                    content: msg,
                    direction: 'outbound',
                    timestamp: adminInner.firestore.FieldValue.serverTimestamp(),
                    source: 'scheduled_class_booking_reminder'
                });

                await bookingDoc.ref.update({
                    classReminderSentAt: adminInner.firestore.FieldValue.serverTimestamp()
                });

                console.log(`Class reminder sent to ${phone} for booking ${bookingDoc.id}`);
            } catch (e) {
                console.error(`Error sending class reminder for booking ${bookingDoc.id}:`, e);
            }
        }

        return null;
    });

export const serveVoucher = functions
    .runWith({ memory: '512MB' })
    .https.onRequest(async (req, res) => {
        const fileName = req.query.file as string;
        if (!fileName || !fileName.startsWith('vouchers/')) {
            res.status(400).send('Bad request');
            return;
        }

        const adminInner = require('firebase-admin');
        if (!adminInner.apps.length) adminInner.initializeApp();

        const bucket = adminInner.storage().bucket();
        const file = bucket.file(fileName);

        const [exists] = await file.exists();
        if (!exists) {
            res.status(404).send('Not found');
            return;
        }

        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        file.createReadStream().pipe(res);
    });

// Valida el token de identidad del link de voz y devuelve SOLO los datos mínimos para
// personalizar a la Sofía de voz (agoravoz). No expone DNI, notas internas ni historial.
// El token lo firma la tool generar_link_voz con VOICE_LINK_SECRET; aquí se verifica.
export const getVoiceContext = functions
    .runWith({ memory: '256MB', timeoutSeconds: 30 })
    .https.onRequest(async (req, res) => {
        // CORS restringido al dominio de la página de voz (+ localhost para desarrollo).
        const configuredOrigin = (process.env.VOICE_PAGE_URL || '').replace(/\/+$/, '');
        const allowedOrigins = new Set([
            configuredOrigin,
            'http://localhost:3000',
            'http://127.0.0.1:3000'
        ].filter(Boolean));
        const requestOrigin = String(req.headers.origin || '');
        if (allowedOrigins.has(requestOrigin)) {
            res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        }
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (req.method === 'OPTIONS') {
            res.status(204).send('');
            return;
        }
        if (req.method !== 'POST') {
            res.status(405).json({ error: 'method_not_allowed' });
            return;
        }

        try {
            const secret = process.env.VOICE_LINK_SECRET;
            if (!secret) {
                console.error('❌ getVoiceContext: VOICE_LINK_SECRET no está configurado.');
                res.status(500).json({ error: 'not_configured' });
                return;
            }

            const token = String(req.body?.token || '').trim();
            if (!token) {
                res.status(400).json({ error: 'missing_token' });
                return;
            }

            const { verifyVoiceToken } = require('./tools/voiceLink');
            const result = verifyVoiceToken(token, secret);
            if (!result.valid) {
                // Firma inválida o token vencido → 401 (el frontend muestra "pide uno nuevo").
                res.status(401).json({ error: 'invalid_token', reason: result.reason });
                return;
            }

            const phone = String(result.payload?.phone || '').trim();
            if (!phone) {
                res.status(401).json({ error: 'invalid_token', reason: 'no_phone' });
                return;
            }

            const adminInner = require('firebase-admin');
            if (!adminInner.apps.length) adminInner.initializeApp();
            const db = adminInner.firestore();

            const memberDoc = await findMemberByPhone(db, phone);
            if (!memberDoc) {
                res.status(404).json({ error: 'member_not_found' });
                return;
            }
            const member = memberDoc.data() || {};

            // Defensa en profundidad: re-verifica que siga elegible (misma política que la tool).
            let daysUntilExpiry: number | null = null;
            let daysOverdue: number | null = null;
            if (member.endDate) {
                daysUntilExpiry = diffDateOnlyDays(getLimaDateString(), member.endDate);
                if (daysUntilExpiry !== null && daysUntilExpiry < 0) daysOverdue = Math.abs(daysUntilExpiry);
            }
            const eligible = member.status !== 'inactive'
                && (daysOverdue === null || daysOverdue < 15);
            if (!eligible) {
                res.status(403).json({ error: 'not_eligible' });
                return;
            }

            // Token de un solo uso (opcional, activable con VOICE_TOKEN_SINGLE_USE=true):
            // registra el jti en Firestore para invalidar reusos del mismo enlace.
            // El token ya es corto (15 min); esto es una capa extra. Se hace en transacción
            // para que dos peticiones simultáneas no puedan consumir el mismo jti.
            if (String(process.env.VOICE_TOKEN_SINGLE_USE || '').toLowerCase() === 'true') {
                const jti = String(result.payload?.jti || '');
                if (!jti) {
                    res.status(401).json({ error: 'invalid_token', reason: 'no_jti' });
                    return;
                }
                const tokenRef = db.collection('usedVoiceTokens').doc(jti);
                const firstUse = await db.runTransaction(async (tx: any) => {
                    const doc = await tx.get(tokenRef);
                    if (doc.exists) return false;
                    tx.set(tokenRef, {
                        usedAt: adminInner.firestore.FieldValue.serverTimestamp(),
                        // expireAt permite una política TTL de Firestore que limpie estos docs.
                        expireAt: typeof result.payload?.exp === 'number'
                            ? adminInner.firestore.Timestamp.fromMillis(result.payload.exp * 1000)
                            : null,
                    });
                    return true;
                });
                if (!firstUse) {
                    res.status(401).json({ error: 'invalid_token', reason: 'reused' });
                    return;
                }
            }

            // Rutina: misma fuente que la tool get_student_routine (studentRoutineAssignments).
            let rutinaResumen: string | null = null;
            let routineUrl: string | null = null;
            try {
                const bot = require('./bot/messageProcessor');
                const routineRes = await bot.executeTool('get_student_routine', { phone });
                if (routineRes?.found && Array.isArray(routineRes.routines) && routineRes.routines.length > 0) {
                    rutinaResumen = routineRes.routines[0].title || null;
                    routineUrl = routineRes.routines[0].url || null;
                }
            } catch (e: any) {
                console.error('getVoiceContext: error obteniendo rutina', e?.message);
            }

            // Detalle completo de la rutina para que Sofía-voz explique los ejercicios.
            let rutinaDetalle: string | null = null;
            try {
                const cleanPhone = String(phone).replace(/\s/g, '');
                const base = cleanPhone.replace(/^\+?51/, '');
                const formats = Array.from(new Set([
                    cleanPhone,
                    cleanPhone.startsWith('+') ? cleanPhone.slice(1) : '+' + cleanPhone,
                    base,
                    '+51' + base,
                    '51' + base,
                    'whatsapp:' + cleanPhone,
                    'whatsapp:+' + base,
                    'whatsapp:51' + base,
                    'whatsapp:' + base
                ]));
                let detailData: any = null;
                for (const fmt of formats) {
                    const snap = await db.collection('studentRoutineAssignments')
                        .where('studentPhone', '==', fmt)
                        .get();
                    if (!snap.empty) {
                        detailData = snap.docs
                            .map((d: any) => d.data())
                            .filter((d: any) => d?.payload && d.status === 'active' && routineUrl && d.routineUrl === routineUrl)
                            .sort((a: any, b: any) => {
                                const aDate = a.createdAt?.toDate ? a.createdAt.toDate() : new Date(a.createdAt || 0);
                                const bDate = b.createdAt?.toDate ? b.createdAt.toDate() : new Date(b.createdAt || 0);
                                return bDate.getTime() - aDate.getTime();
                            })[0] || null;
                        if (detailData) break;
                    }
                }
                if (detailData) {
                    rutinaDetalle = routineToText(detailData);
                }
            } catch (e: any) {
                console.error('getVoiceContext: error obteniendo detalle de rutina', e?.message);
            }

            const profile = member.trainingProfile || {};
            const assistantMemory = member.assistantMemory || {};

            // Proveedor de voz activo (selector del panel admin). Default: Agora.
            let voiceProvider = 'agora';
            let voiceModel: string | null = null;
            try {
                const voiceCfg = await db.collection('settings').doc('voice').get();
                if (voiceCfg.exists) {
                    const cfg = voiceCfg.data() || {};
                    const p = String(cfg.provider || 'agora');
                    voiceProvider = ['agora', 'gemini', 'gpt-realtime-mini'].includes(p) ? p : 'agora';
                    voiceModel = cfg.model ? String(cfg.model) : null;
                }
            } catch (e: any) {
                console.error('getVoiceContext: error leyendo settings/voice', e?.message);
            }
            // Payload mínimo y seguro: solo lo necesario para personalizar la voz.
            res.status(200).json({
                name: (member.name || '').split(' ')[0] || null,
                status: member.status || null,
                diasParaVencer: daysUntilExpiry,
                plan: member.plan || null,
                objetivo: profile.objetivo || null,
                assistantMemory: {
                    ultimaInteraccionClave: assistantMemory.ultimaInteraccionClave || null,
                    ultimaInteraccionTexto: assistantMemory.ultimaInteraccionTexto || null,
                    resumenConversacional: assistantMemory.resumenConversacional || null,
                    ultimaSesionVozResumen: assistantMemory.ultimaSesionVozResumen || null,
                    ultimoCanal: assistantMemory.ultimoCanal || null
                },
                rutinaResumen,
                rutinaDetalle,
                routineUrl,
                voice: { provider: voiceProvider, model: voiceModel }
            });
        } catch (e: any) {
            console.error('❌ Error en getVoiceContext:', e);
            res.status(500).json({ error: e.message });
        }
    });
// ============ ASESORÍA POR VOZ — COACH PRO (entrenador) ============

export const saveVoiceSessionMemory = functions
    .runWith({ memory: '512MB', timeoutSeconds: 60 })
    .https.onRequest(async (req, res) => {
        applyVoiceCors(req, res);
        if (req.method === 'OPTIONS') {
            res.status(204).send('');
            return;
        }
        if (req.method !== 'POST') {
            res.status(405).json({ error: 'method_not_allowed' });
            return;
        }
        try {
            const secret = process.env.VOICE_LINK_SECRET;
            if (!secret) {
                res.status(500).json({ error: 'not_configured' });
                return;
            }
            const token = String(req.body?.token || '').trim();
            if (!token) {
                res.status(400).json({ error: 'missing_token' });
                return;
            }
            const { verifyVoiceToken } = require('./tools/voiceLink');
            const result = verifyVoiceToken(token, secret);
            if (!result.valid) {
                res.status(401).json({ error: 'invalid_token', reason: result.reason });
                return;
            }
            const phone = String(result.payload?.phone || '').trim();
            if (!phone) {
                res.status(401).json({ error: 'invalid_token', reason: 'no_phone' });
                return;
            }
            const transcript = normalizeVoiceTranscript(req.body?.transcript);
            if (transcript.length === 0) {
                res.status(400).json({ error: 'empty_transcript' });
                return;
            }
            const adminInner = require('firebase-admin');
            if (!adminInner.apps.length) adminInner.initializeApp();
            const db = adminInner.firestore();
            const memberDoc = await findMemberByPhone(db, phone);
            if (!memberDoc) {
                res.status(404).json({ error: 'member_not_found' });
                return;
            }
            const summary = await summarizeVoiceTranscript(transcript);
            if (!summary) {
                res.status(400).json({ error: 'empty_summary' });
                return;
            }
            const member = memberDoc.data() || {};
            const previousMemory = member.assistantMemory || {};
            const now = adminInner.firestore.FieldValue.serverTimestamp();
            await memberDoc.ref.set({
                assistantMemory: {
                    ...previousMemory,
                    ultimaInteraccionClave: pickVoiceInteractionKey(transcript),
                    ultimaInteraccionTexto: summary.slice(0, 220),
                    ultimaSesionVozResumen: summary,
                    resumenConversacional: summary,
                    ultimoCanal: 'voz',
                    updatedAt: now,
                    lastVoiceSessionAt: now
                }
            }, { merge: true });
            res.status(200).json({ saved: true, summary });
        } catch (e: any) {
            console.error('Error en saveVoiceSessionMemory:', e);
            res.status(500).json({ error: e.message });
        }
    });

function applyTestCors(req: any, res: any) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

export const getVoiceTestGeminiToken = functions
    .runWith({ memory: '256MB', timeoutSeconds: 60 })
    .https.onRequest(async (req, res) => {
        applyTestCors(req, res);
        if (req.method === 'OPTIONS') {
            res.status(204).send('');
            return;
        }
        if (req.method !== 'POST') {
            res.status(405).json({ error: 'method_not_allowed' });
            return;
        }
        try {
            const apiKey = process.env.GEMINI_API_KEY;
            if (!apiKey) {
                res.status(500).json({ error: 'gemini_not_configured' });
                return;
            }
            const { GoogleGenAI } = await import('@google/genai');
            const client = new GoogleGenAI({ apiKey });
            const token = await client.authTokens.create({
                config: {
                    uses: 1,
                    expireTime: new Date(Date.now() + (30 * 60 * 1000)).toISOString(),
                    newSessionExpireTime: new Date(Date.now() + (60 * 1000)).toISOString(),
                    httpOptions: { apiVersion: 'v1alpha' }
                }
            });
            const tokenName = (token as any).name || (token as any).token || '';
            res.status(200).json({ token: tokenName });
        } catch (e: any) {
            console.error('getVoiceTestGeminiToken error:', e?.message);
            res.status(500).json({ error: String(e?.message || 'gemini_token_error') });
        }
    });

export const getVoiceTestRealtimeToken = functions
    .runWith({ memory: '256MB', timeoutSeconds: 60 })
    .https.onRequest(async (req, res) => {
        applyTestCors(req, res);
        if (req.method === 'OPTIONS') {
            res.status(204).send('');
            return;
        }
        if (req.method !== 'POST') {
            res.status(405).json({ error: 'method_not_allowed' });
            return;
        }
        const apiKey = process.env.OPENAI_API_KEY;
        if (!apiKey) {
            res.status(500).json({ error: 'openai_not_configured' });
            return;
        }
        const requested = String(req.body?.model || '').trim();
        const candidates = Array.from(new Set(
            requested
                ? [requested, 'gpt-realtime', 'gpt-realtime-1.5', 'gpt-realtime-mini']
                : ['gpt-realtime', 'gpt-realtime-1.5', 'gpt-realtime-mini']
        ));
        for (const model of candidates) {
            try {
                const response = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${apiKey}`
                    },
                    body: JSON.stringify({
                        session: {
                            type: 'realtime',
                            model,
                            output_modalities: ['audio'],
                            instructions: 'Eres Sofía, la asistente de voz de prueba de MegaGym. Hablas español peruano, con energía y cercanía. Responde breve y natural.'
                        }
                    })
                });
                if (!response.ok) {
                    const errText = await response.text();
                    console.error(`getVoiceTestRealtimeToken ${model}:`, response.status, errText.slice(0, 300));
                    continue;
                }
                const data = await response.json();
                const clientSecret = data.value || data.client_secret?.value || '';
                if (!clientSecret) {
                    console.error('getVoiceTestRealtimeToken sin clientSecret para', model);
                    continue;
                }
                res.status(200).json({ clientSecret, model });
                return;
            } catch (e: any) {
                console.error('getVoiceTestRealtimeToken error:', e?.message);
            }
        }
        res.status(500).json({ error: 'no_realtime_session' });
    });

const COACH_METHODS: Record<number, string> = {
    1: 'Triseries',
    2: 'Biseries + Tempo',
    3: 'Rest-Pause',
    4: 'Preagotamiento',
    5: 'FST-7',
    6: 'Series Gigantes',
    7: 'Myo-Reps',
    8: 'Cluster Sets',
    9: 'Dropsets Avanzados',
    10: 'Contrastes',
    11: 'BFR / Oclusión',
    12: 'Combinación Inteligente',
};

function normalizeRoutinePayload(payload: any): any {
    if (payload && payload.t) {
        return {
            title: payload.t,
            slides: (payload.s || []).map((sl: any) => ({
                dia: sl.d,
                title: sl.t,
                exercises: (sl.e || []).map((ex: any) => ({
                    name: ex.n,
                    sets: ex.s,
                    reps: ex.r,
                    rounds: ex.rd,
                    tempo: ex.tp,
                    rir: ex.ri,
                    rest: ex.rs,
                })),
            })),
        };
    }
    return payload;
}

function routineToText(data: any): string | null {
    const payload = data?.payload;
    if (!payload) return null;
    const routine = normalizeRoutinePayload(payload);
    const lines: string[] = [`TÍTULO: ${String(data?.title || routine?.title || 'Rutina')}`];
    if (Array.isArray(routine?.slides)) {
        for (const slide of routine.slides) {
            lines.push('');
            lines.push(`${slide?.dia ? slide.dia + ' · ' : ''}${slide?.title || ''}`);
            if (Array.isArray(slide?.exercises)) {
                for (const ex of slide.exercises) {
                    let line = `- ${ex?.name || ''}: ${ex?.sets ?? ''} series x ${ex?.reps ?? ''} reps`;
                    const extras: string[] = [];
                    if (ex?.rounds && ex.rounds > 1) extras.push(`${ex.rounds} vueltas`);
                    if (ex?.tempo) extras.push(`tempo ${ex.tempo}`);
                    if (ex?.rir) extras.push(ex.rir);
                    if (ex?.rest) extras.push(`descanso ${ex.rest}`);
                    if (extras.length) line += ` (${extras.join(', ')})`;
                    lines.push(line);
                }
            }
        }
    }
    return lines.join('\n');
}

// Crea el link de voz del entrenador (Coach Pro) firmando un JWT con role=coach.
export const createCoachVoiceLink = functions
    .runWith({ memory: '256MB', timeoutSeconds: 30 })
    .https.onRequest(async (req, res) => {
        const appOrigins = [
            process.env.RUTINAS_APP_URL || 'https://rutinas-robert.web.app',
            'http://localhost:5173',
            'http://127.0.0.1:5173',
        ].filter(Boolean);
        const requestOrigin = String(req.headers.origin || '');
        if (appOrigins.includes(requestOrigin)) {
            res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        }
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
        if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }

        try {
            const secret = process.env.VOICE_LINK_SECRET;
            if (!secret) { res.status(500).json({ error: 'not_configured' }); return; }

            const mes = Number(req.body?.mes);
            if (!Number.isInteger(mes) || mes < 1 || mes > 12) {
                res.status(400).json({ error: 'invalid_mes' });
                return;
            }

            const { signVoiceToken } = require('./tools/voiceLink');
            const token = signVoiceToken({ role: 'coach', mes }, secret, 15 * 60);

            const base = (process.env.VOICE_PAGE_URL || '').replace(/\/+$/, '');
            if (!base) { res.status(500).json({ error: 'not_configured' }); return; }

            res.status(200).json({ link: `${base}/?token=${token}&role=coach`, expiresInMinutes: 15 });
        } catch (e: any) {
            console.error('❌ Error en createCoachVoiceLink:', e);
            res.status(500).json({ error: e.message });
        }
    });

// Entrega el contexto del entrenador para el agente de voz Coach Pro.
export const getCoachVoiceContext = functions
    .runWith({ memory: '256MB', timeoutSeconds: 30 })
    .https.onRequest(async (req, res) => {
        const configuredOrigin = (process.env.VOICE_PAGE_URL || '').replace(/\/+$/, '');
        const allowedOrigins = new Set([
            configuredOrigin,
            'http://localhost:3000',
            'http://127.0.0.1:3000',
            'http://localhost:5173',
            'http://127.0.0.1:5173',
        ].filter(Boolean));
        const requestOrigin = String(req.headers.origin || '');
        if (allowedOrigins.has(requestOrigin)) {
            res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        }
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

        if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
        if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return; }

        try {
            const secret = process.env.VOICE_LINK_SECRET;
            if (!secret) { res.status(500).json({ error: 'not_configured' }); return; }

            const token = String(req.body?.token || '').trim();
            if (!token) { res.status(400).json({ error: 'missing_token' }); return; }

            const { verifyVoiceToken } = require('./tools/voiceLink');
            const result = verifyVoiceToken(token, secret);
            if (!result.valid) {
                res.status(401).json({ error: 'invalid_token', reason: result.reason });
                return;
            }
            if (result.payload?.role !== 'coach') {
                res.status(401).json({ error: 'invalid_token', reason: 'not_coach' });
                return;
            }

            const mes = Number(result.payload?.mes);
            const mesValido = Number.isInteger(mes) && mes >= 1 && mes <= 12;

            const db = admin.firestore();

            // Últimas rutinas compartidas (la más reciente y la anterior).
            let ultimaRutina: string | null = null;
            let rutinaAnterior: string | null = null;
            try {
                const snap = await db.collection('sharedRoutines')
                    .orderBy('createdAt', 'desc')
                    .limit(2)
                    .get();
                if (snap.docs[0]) ultimaRutina = routineToText(snap.docs[0].data());
                if (snap.docs[1]) rutinaAnterior = routineToText(snap.docs[1].data());
            } catch (e: any) {
                console.error('getCoachVoiceContext: sin índice para ordenar, uso fallback', e?.message);
                try {
                    const snap = await db.collection('sharedRoutines').limit(2).get();
                    if (snap.docs[0]) ultimaRutina = routineToText(snap.docs[0].data());
                    if (snap.docs[1]) rutinaAnterior = routineToText(snap.docs[1].data());
                } catch (e2: any) {
                    console.error('getCoachVoiceContext: error leyendo rutinas', e2?.message);
                }
            }

            // Alumnas activas (resumen, sin datos sensibles).
            let alumnasActivas: Array<{ name: string | null; objetivo: string | null; plan: string | null }> = [];
            try {
                const membersSnap = await db.collection('members')
                    .where('status', '==', 'active')
                    .limit(10)
                    .get();
                alumnasActivas = membersSnap.docs.map((d: any) => {
                    const m = d.data() || {};
                    const profile = m.trainingProfile || {};
                    return {
                        name: String(m.name || '').split(' ')[0] || null,
                        objetivo: profile.objetivo || null,
                        plan: m.plan || null,
                    };
                }).filter((a: any) => a.name);
            } catch (e: any) {
                console.error('getCoachVoiceContext: error leyendo alumnas', e?.message);
            }

            // Proveedor de voz activo (selector del panel admin). Default: Agora.
            let voiceProvider = 'agora';
            let voiceModel: string | null = null;
            try {
                const voiceCfg = await db.collection('settings').doc('voice').get();
                if (voiceCfg.exists) {
                    const cfg = voiceCfg.data() || {};
                    const p = String(cfg.provider || 'agora');
                    voiceProvider = ['agora', 'gemini', 'gpt-realtime-mini'].includes(p) ? p : 'agora';
                    voiceModel = cfg.model ? String(cfg.model) : null;
                }
            } catch (e: any) {
                console.error('getCoachVoiceContext: error leyendo settings/voice', e?.message);
            }

            res.status(200).json({
                role: 'coach',
                mes: mesValido ? mes : null,
                metodo: mesValido ? (COACH_METHODS[mes] || null) : null,
                ultimaRutina,
                rutinaAnterior,
                alumnasActivas,
                gymData: {
                    direccion: 'Mz I Lt 5, Montenegro, San Juan de Lurigancho',
                    horarios: 'Lun-Vie 6am-10pm · Sáb 6am-6pm · Dom 6am-12pm',
                    planes: '1 mes S/70 · 2 meses S/120 · 3 meses S/150 · Interdiario S/50 · Clase grupal S/6',
                    whatsapp: '907 935 299',
                },
                voice: { provider: voiceProvider, model: voiceModel },
            });
        } catch (e: any) {
            console.error('❌ Error en getCoachVoiceContext:', e);
            res.status(500).json({ error: e.message });
        }
    });
