import { https } from 'firebase-functions/v1';
import { findRoutineMember, routinePhoneFormats } from './currentRoutine';
import { processMessage } from './messageProcessor';
import { displayTestReply, TestRuntime, TestTurn } from './testRuntime';

// Same allowlist as the administrative panel, with verified email required here.
const admins = new Set(['admin@fitia.com', 'mysterrpj@gmail.com', 'prueba@test.com']);
export async function adminWhatsAppTestChatHandler(input: any, context: https.CallableContext) {
    const token = context.auth?.token;
    if (!token || token.email_verified !== true || !admins.has(String(token.email || ''))) {
        throw new https.HttpsError('permission-denied', 'Se requiere una cuenta administradora con correo verificado.');
    }
    const { memberId, message, history } = input || {};
    const validHistory = Array.isArray(history) && history.length <= 12 && history.length % 2 === 0 && history.every((turn, index) =>
        turn && turn.role === (index % 2 === 0 ? 'user' : 'assistant') && typeof turn.content === 'string' && turn.content.length <= 16000);
    if (typeof memberId !== 'string' || !/^[^/\s]{1,128}$/.test(memberId) || memberId === '.' || memberId === '..' ||
        typeof message !== 'string' || !message.trim() || message.length > 4000 || !validHistory) {
        throw new https.HttpsError('invalid-argument', 'Cliente, mensaje o historial no válido.');
    }
    const admin = require('firebase-admin');
    if (!admin.apps.length) admin.initializeApp();
    const db = admin.firestore();
    const member = await db.collection('members').doc(memberId).get();
    if (!member.exists) throw new https.HttpsError('not-found', 'No se encontró al cliente seleccionado.');
    const phone = routinePhoneFormats(member.data()?.phone).find(value => /^\+51\d{9}$/.test(value));
    if (!phone) throw new https.HttpsError('failed-precondition', 'El cliente no tiene un WhatsApp válido registrado.');
    const identity = await findRoutineMember(db, phone).catch(() => null);
    if (identity?.docs[0]?.id !== memberId) throw new https.HttpsError('failed-precondition', 'No se pudo identificar al cliente de forma inequívoca por su WhatsApp.');
    const runtime: TestRuntime = {
        history: (history as TestTurn[]).map(({ role, content }) => ({ role, content })),
        trace: [{ name: 'Contexto del cliente', kind: 'read' }],
    };
    try {
        const reply = await processMessage(db, phone, message.trim(), runtime);
        return { reply: displayTestReply(reply, runtime.trace), trace: runtime.trace };
    } catch {
        throw new https.HttpsError('internal', 'No se pudo completar este turno de prueba.');
    }
}
