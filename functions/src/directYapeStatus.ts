import { deriveMembershipLifecycleStatus } from './reminderPolicy';
import { receiptDate } from './utils/paymentReceipt';

export const defaultRejectionReason = 'No pudimos validar el abono en nuestra cuenta de Yape';
type Report = { memberId: string; phone: string; months: number; amount: number; receivedAmount?: number;
    status: string; rejectionReason?: string; createdAt: number };
const money = (n: number) => `S/ ${n.toFixed(2)}`;
const concept = (months: number) => months ? `Plan de ${months} ${months === 1 ? 'mes' : 'meses'}` : 'Pago de deuda';

export function rejectionText(report: Report) {
    const { months, amount, phone } = report;
    const link = `https://fit-ia-megagym.web.app/pagar?yape=1&months=${months}&phone=${encodeURIComponent(phone)}`;
    const reason = report.rejectionReason?.replace(/\s+/g, ' ').trim() || defaultRejectionReason;
    const effect = months ? 'Este pago no renovó tu membresía.' : 'Tu deuda no se redujo.';
    return [`❌ *Pago por Yape no aprobado* (${money(amount)} · ${concept(months)})`,
        `Motivo: ${reason}`,
        `${effect} Verifica la operación y envía un comprobante válido o, si falló, paga aquí: ${link}`].join('\n');
}

// Match normalized Spanish questions before the checkout flow or AI can interpret them as a new payment.
export function asksYapeStatus(text: string) {
    const subject = /\b(pagos?|yape|yapeo|abonos?|comprobantes?|depositos?|transferencia|reporte|operacion|voucher|captura)\b/.test(text);
    const check = /\b(estado|estatus|status|aprob\w*|revis\w*|verific\w*|valid\w*|confirm\w*|rechaz\w*|acept\w*|sigue pendiente|proces\w*|registrad[oa]|recibieron|recibiste\w*|llego|entro|paso|figura|como va|que paso|hay novedades)\b/.test(text);
    return subject && check || /\bya (?:me |lo |la )?(?:aprobaron|revisaron|validaron|confirmaron|verificaron)\b/.test(text);
}

function membershipSummary(data: any) {
    const today = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Lima',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const status = deriveMembershipLifecycleStatus(data, today);
    const end = receiptDate(data.endDate || data.expirationDate?.toDate?.()?.toISOString());
    let summary = `Vencimiento de tu membresía: ${end}.`;
    if (status === 'active') summary = data.startDate > today
        ? `Periodo de membresía: del ${receiptDate(data.startDate)} al ${end}.`
        : `Tu membresía está vigente hasta el ${end}.`;
    else if (status === 'overdue') summary = `Tu membresía venció el ${end}.`;
    else if (status === 'inactive' || status === 'prospect') summary = `Tu membresía no está activa. Vencimiento: ${end}.`;
    if (Number(data.debt) > 0) summary += `\nSaldo pendiente actual: ${money(Number(data.debt))}.`;
    return summary;
}

export async function yapeStatusReply(db: any, phone: string, member: any) {
    const digits = phone.replace(/\D/g, '').replace(/^51(?=9\d{8}$)/, '');
    const data = member?.data();
    const currentPhone = String(data?.phone || data?.phoneNormalized || '').replace(/\D/g,'').replace(/^51(?=9\d{8}$)/, '');
    if (!/^9\d{8}$/.test(digits) || currentPhone !== digits) return 'No encontré un socio con este WhatsApp. Consulta desde el número registrado en tu membresía.';
    // A single-field query also covers reports created before status inquiries were supported.
    const snap = await db.collection('directYapeRequests').where('memberId','==',member.id).get();
    let last: Report | undefined;
    for (const doc of snap.docs) {
        const report: Report = doc.data();
        if (report.phone === digits && report.memberId === member.id && (!last || report.createdAt > last.createdAt)) last = report;
    }
    const summary = membershipSummary(data);
    if (!last) return `No encontré reportes de Yape directo para este número. Si ya pagaste, escribe «Yape directo» para enviar tu comprobante sin volver a pagar.\n${summary}`;
    if (last.status === 'pending') return `Tu comprobante de Yape de ${money(last.amount)} (${concept(last.months)}) sigue pendiente de verificación por el administrador. Apenas se confirme, recibirás tu voucher por este chat. No necesitas pagar de nuevo.\n${summary}`;
    if (last.status === 'rejected') return rejectionText(last);
    if (last.status === 'approved') return `Tu pago por Yape de ${money(last.receivedAmount ?? last.amount)} (${concept(last.months)}) ya fue aprobado.\n${summary}`;
    return 'No pude verificar el estado del reporte. Vuelve a consultarme en unos minutos sin repetir el pago.';
}
