import * as admin from 'firebase-admin';
import { defaultRejectionReason, rejectionText } from './directYapeStatus';
import { https } from 'firebase-functions/v1';
import { createHash } from 'crypto';
import { requireAdmin } from './classReservations';
import { formatPaymentReceipt } from './utils/paymentReceipt';
import { sendPaymentReceiptMessage } from './utils/sendPaymentReceiptMessage';

const defaults = { number: '927038012', holder: 'Robert', adminPhone: '927038012' };
const db = () => admin.firestore();
const settings = () => db().doc('settings/directYape');
const requests = () => db().collection('directYapeRequests');
const prices = [0, 70, 120, 150];
const error = (msg: string) => new https.HttpsError('invalid-argument', msg);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
type Input = Record<string, any>;

function mobile(input: unknown) {
    const n = String(input || '').replace(/^whatsapp:/, '').replace(/[\s+-]/g, '').replace(/^51(?=9\d{8}$)/, '');
    if (!/^9\d{8}$/.test(n)) throw error('Ingresa un celular peruano de 9 dígitos.');
    return n;
}
async function config() {
    const data = (await settings().get()).data();
    return { ...defaults, ...data };
}
export async function saveDirectYape(input: Input, context: https.CallableContext) {
    requireAdmin(context);
    const holder = String(input.holder || '').trim();
    if (!holder || holder.length > 70 || /[\r\n]/.test(holder)) throw error('Titular inválido.');
    await settings().set({ number: mobile(input.number), holder, adminPhone: mobile(input.adminPhone) });
    return { ok: true };
}

async function memberFor(phone: string, memberId?: string) {
    const members = db().collection('members');
    if (memberId) {
        if (typeof memberId !== 'string' || memberId.includes('/')) throw error('Miembro inválido.');
        const doc = await members.doc(memberId).get();
        if (doc.exists && mobile(doc.get('phone') || doc.get('phoneNormalized')) === phone) return doc;
        throw error('El celular no corresponde al miembro.');
    }
    let found = await members.where('phoneNormalized', '==', phone).limit(2).get();
    if (found.empty) found = await members.where('phone', 'in', [phone, '+51' + phone, '51' + phone, Number(phone)]).limit(2).get();
    if (found.size !== 1) throw error('No se pudo identificar al miembro. Verifica el celular registrado.');
    return found.docs[0];
}
// Only the server-side conversation receives balances, never a public phone lookup.
export async function getDirectYape(input: Input) {
    const { number, holder } = await config();
    let debt = 0;
    if (input?.phone) {
        try { debt = Number((await memberFor(mobile(input.phone), input.memberId)).get('debt')) || 0; }
        catch (e) { if (!(e instanceof https.HttpsError)) throw e; }
    }
    return { number, holder, debt };
}
export async function publicSettings(context: https.CallableContext) {
    const {number, holder, adminPhone} = await config();
    if (context.auth) {
        try { requireAdmin(context); return { number, holder, adminPhone }; }
        catch { /* Public customer */ }
    }
    return {number, holder};
}

export function proof(input: Input) {
    const code = String(input.code || '').trim().toUpperCase();
    const image = input.image || '';
    if (code && (!/^[A-Z0-9-]{4,32}$/.test(code) || !/\d/.test(code))) throw error('Código de operación inválido.');
    if (!code && !image) throw error('Envía el código de operación o una captura.');
    if (image) {
        if (typeof image !== 'string' || image.length > 820000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(image)) throw error('Captura inválida o demasiado grande.');
        const bytes = Buffer.from(image.split(',')[1], 'base64');
        const mime = bytes.subarray(0,3).toString('hex') === 'ffd8ff' ? 'jpeg' : bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' ? 'png' : bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP' ? 'webp' : '';
        if (!mime || !image.startsWith(`data:image/${mime};`) || bytes.length > 600*1024) throw error('Usa JPEG, PNG o WebP de hasta 600 KB.');
    }
    return {code, image};
}

function validateAmount(value: unknown, maximum: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 ||
        Math.round(value * 100) / 100 !== value || !Number.isFinite(maximum) || value > maximum) {
        throw error('El abono debe ser positivo, con hasta dos decimales y no mayor al precio o saldo pendiente.');
    }
    return value;
}

export async function submitDirectYape(input: Input, web = false) {
    const phone = mobile(input?.phone);
    const {months} = input;
    if (![0,1,2,3].includes(months)) throw error('Plan inválido.');
    const {code, image} = proof(input);
    const member = await memberFor(phone, input.memberId);
    const total = prices[months] || Math.round(Number(member.get('debt')) * 100) / 100;
    if (!Number.isFinite(total) || total <= 0 || (!months && web && total !== Number(input.amount))) throw error('Verifica el importe pendiente antes de enviar.');
    const amount = validateAmount(months && input.reportedAmount !== undefined ? input.reportedAmount : total, total);
    const name = String(member.get('name') || input.name || 'Cliente').replace(/[\r\n]/g, ' ').slice(0,100);
    const ref = requests().doc();
    const keys = [code && `code:${code.replace(/-/g,'')}`, image && `image:${image}`].filter(Boolean).map(key => db().collection('directYapeProofs').doc(hash(key)));
    const rate = db().collection('directYapeLimits').doc(phone);
    const result = await db().runTransaction(async tx => {
        const [limit, ...claims] = await tx.getAll(rate, ...keys);
        for (const claim of claims) {
            if (!claim.exists) continue;
            if (claim.get('memberId') === member.id && claim.get('months') === months && claim.get('status') === 'pending') return claim.get('id') as string;
            throw new https.HttpsError('already-exists','Este comprobante ya fue registrado.');
        }
        const now = Date.now();
        const times = (limit.get('times') || []).filter((t: number) => t > now - 3600000);
        if (times.length >= 5) throw new https.HttpsError('resource-exhausted','Demasiadas solicitudes. Inténtalo más tarde.');
        tx.set(rate, {times: [...times,now]});
        for (const key of keys) tx.create(key, {id: ref.id, memberId: member.id, months, status:'pending'});
        tx.create(ref, {phone, name, memberId: member.id, months, amount, total, code, hasImage: !!image, keys: keys.map(k => k.id), status:'pending', createdAt:now});
        if (image) tx.create(ref.collection('private').doc('proof'), {image});
        return ref.id;
    });
    if (result === ref.id) {
        try {
            const {adminPhone} = await config();
            const plan = months ? `${months} ${months === 1 ? 'mes' : 'meses'}` : 'Pago de deuda';
            const notification = await twilio().messages.create({from:'whatsapp:+51907935299',to:`whatsapp:+51${adminPhone}`,
                body:`*Pago por verificar · Yape directo*\n${name} (${phone})\n${plan} · S/ ${total.toFixed(2)}\nReportado: S/ ${amount.toFixed(2)}\nOperación: ${code || 'Ver captura en el panel'}\nhttps://fit-ia-megagym.web.app/dashboard/payments`});
            await ref.update({notificationSid:notification.sid});
        } catch (e: any) { console.error('Aviso Yape no enviado',ref.id,e.code); }
    }
    return {id:result};
}
function twilio() { return require('twilio')(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN); }
function requestRef(id: string) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9]{20}$/.test(id)) throw error('Solicitud inválida.');
    return requests().doc(id);
}
export async function getImage(input: Input, context: https.CallableContext) {
    requireAdmin(context);
    const snap = await requestRef(input.id).collection('private').doc('proof').get();
    return {image:snap.get('image') || ''};
}
export async function listDirectYape(context: https.CallableContext) {
    requireAdmin(context);
    const pending = await requests().where('status','==','pending').get();
    return { items: pending.docs.map(d => ({id:d.id, ...d.data()})) };
}

export async function reviewDirectYape(input: Input, context: https.CallableContext, buildRenewal: Function, applyDebt: Function) {
    requireAdmin(context);
    const ref = requestRef(input.id);
    if (typeof input.approve !== 'boolean') throw error('Decisión inválida.');
    const result = await db().runTransaction(async tx => {
        const r = (await tx.get(ref)).data();
        if (!r || r.status !== 'pending') throw new https.HttpsError('failed-precondition','Esta solicitud ya no está pendiente.');
        const reviewed = {reviewedAt:Date.now(), reviewedBy:context.auth!.uid};
        const claims = r.keys.map((key:string) => db().collection('directYapeProofs').doc(key));
        const member = await tx.get(db().collection('members').doc(r.memberId));
        const data = member.data();
        if (!input.approve) {
            const rejectionReason = String(input.rejectionReason || '').trim() || defaultRejectionReason;
            if (rejectionReason.length > 300) throw error('El motivo no puede superar los 300 caracteres.');
            const content = rejectionText({memberId:r.memberId, phone:r.phone, months:r.months, amount:r.amount,
                createdAt:r.createdAt, status:'rejected', rejectionReason});
            const currentPhone = String(data?.phone || data?.phoneNormalized || '').replace(/\D/g,'').replace(/^51(?=9\d{8}$)/,'');
            tx.update(ref, {...reviewed,status:'rejected',rejectionReason,rejectionSent:false});
            for (const claim of claims) tx.delete(claim);
            return {rejected:true as const,content,phone:currentPhone === r.phone ? r.phone : null};
        }
        if (!data || mobile(data.phone || data.phoneNormalized) !== r.phone) throw error('El celular del miembro cambió.');
        const paymentRef = db().collection('payments').doc(ref.id);
        // Older reports stored the entire debt or plan price in amount.
        const total = r.months ? prices[r.months] : (r.total ?? r.amount);
        const receivedAmount = validateAmount(input.receivedAmount === undefined ? r.amount : input.receivedAmount, total);
        const method = 'Yape / Plin';
        let receipt;
        if (r.months) {
            if (Number(data.debt) > 0) throw error('Resuelve la deuda pendiente antes de renovar.');
            const update = buildRenewal(admin, member.id, data, `${r.months} Mes`, receivedAmount, {orderId:ref.id, method, operationCode:r.code});
            const period = update.membershipHistory[update.membershipHistory.length-1];
            const payment = period.payments[0];
            receipt = payment.receiptSnapshot;
            tx.update(member.ref, {...update, membershipPeriodId:period.id, updatedAt:admin.firestore.FieldValue.serverTimestamp()});
            tx.create(paymentRef, {...payment, memberId:member.id, memberName:receipt.memberName, concept:update.plan, invoiceType:'Boleta', date:new Date(payment.date), createdAt:admin.firestore.FieldValue.serverTimestamp()});
        } else {
            if (Math.round(Number(data.debt) * 100) / 100 !== total) throw error('La deuda cambió. Revisa el saldo antes de continuar.');
            const paid = await applyDebt(db(), admin, r.phone, {amount:receivedAmount,method,orderId:ref.id,operationCode:r.code}, {tx,member,paymentRef});
            receipt = paid.receiptSnapshot;
        }
        for (const claim of claims) tx.update(claim,{status:'approved'});
        tx.update(ref,{...reviewed,status:'approved',receivedAmount,total,remainingBalance:receipt.remainingBalance,voucherSent:false});
        return {rejected:false as const,receipt,phone:r.phone};
    });
    // Never send from a transaction callback: Firestore may re-run it.
    if (result.rejected) {
        if (!result.phone) return {voucherSent:false,rejectionSent:false};
        try {
            const message = await sendPaymentReceiptMessage(db(), twilio(), result.phone, result.content, ref.id, 'direct_yape_rejection');
            const rejectionSent = !['failed','undelivered','canceled'].includes(message.status);
            await ref.update({rejectionSent, rejectionMessageSid:message.sid || null});
            return {voucherSent:false,rejectionSent};
        } catch (e: any) {
            console.error('Aviso de rechazo Yape no confirmado', ref.id, e.code);
            return {voucherSent:false,rejectionSent:false};
        }
    }
    try {
        await sendPaymentReceiptMessage(db(), twilio(), result.phone, formatPaymentReceipt(result.receipt), ref.id);
        await ref.update({voucherSent:true});
        return {voucherSent:true};
    } catch(e:any) {
        console.error('Voucher Yape no enviado', ref.id, e.code);
        return {voucherSent:false};
    }
}
