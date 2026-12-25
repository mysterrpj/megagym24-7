// Pure receipt model shared by the dashboard and Cloud Functions. No database/network access.
export interface ReceiptSnapshot {
    version: 1;
    reference: string;
    memberName: string;
    date: string;
    amount: number;
    method: string;
    kind: 'debt' | 'membership' | 'other';
    concept: string;
    remainingBalance?: number;
    planPrice?: number;
    startDate?: string;
    endDate?: string;
    paymentGroupId?: string;
    membershipPeriodId?: string;
}

const money = (n: number) => `S/ ${n.toFixed(2)}`;
const known = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
export function receiptDate(value?: string): string {
    if (!value) return 'No registrado';
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split('-').reverse().join('/');
    const date = new Date(paymentDateValue(value));
    return Number.isNaN(date.getTime()) ? 'No registrado' : date.toLocaleDateString('es-PE', {
        timeZone: 'America/Lima', day: '2-digit', month: '2-digit', year: 'numeric'
    });
}

/** Preserve calendar dates; actual instants are formatted in Lima only at presentation. */
export function paymentDateValue(value: any): string {
    if (!value) return '';
    if (typeof value === 'string') {
        // Datetimes without an offset are local Peru time, never browser/server-local time.
        return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value) ? `${value}-05:00` : value;
    }
    const date = value?.toDate?.() || (value instanceof Date ? value
        : typeof value?.seconds === 'number' ? new Date(value.seconds * 1000 + (value.nanoseconds || 0) / 1e6) : null);
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
}
export function paymentDate(payment: any): string {
    return paymentDateValue(payment.receiptSnapshot?.date || payment.dateOnly || payment.date || payment.createdAt);
}

const cents = (value: number) => Math.round(value * 100);
const paymentAmount = (p: any): number => Number(p.receiptSnapshot?.amount ?? p.amount);
const methodKey = (p: any): string => {
    const method = String(p.receiptSnapshot?.method || p.method || '').trim().toLocaleLowerCase('es-PE').replace(/\s+/g, ' ');
    return ['yape', 'yape / plin', 'yape/plin'].includes(method) ? 'yape/plin' : method;
};
function sameHistoricalMovement(a: any, b: any): boolean {
    // IDs are authoritative. A conflict cannot be hidden by a matching date/amount.
    let identityMatch = false;
    const identityFields = ['paymentId', 'orderId', 'chargeId', 'reference'] as const;
    const hasIdentity = (p: any) => identityFields.some(field => Boolean(p[field])) || Boolean(p.receiptSnapshot?.reference);
    for (const field of identityFields) {
        const left = a[field] || (field === 'reference' ? a.receiptSnapshot?.reference : undefined);
        const right = b[field] || (field === 'reference' ? b.receiptSnapshot?.reference : undefined);
        if (left && right) {
            if (left !== right) return false;
            identityMatch = true;
        }
    }
    if (!known(paymentAmount(a)) || !known(paymentAmount(b)) || cents(paymentAmount(a)) !== cents(paymentAmount(b))) return false;
    if (identityMatch) return true;
    if (hasIdentity(a) && hasIdentity(b)) return false;
    // Legacy dual writes used the exact same instant, not merely the same calendar day.
    const leftDate = paymentDate(a);
    const rightDate = paymentDate(b);
    if (!leftDate || !rightDate || /^\d{4}-\d{2}-\d{2}$/.test(leftDate) || /^\d{4}-\d{2}-\d{2}$/.test(rightDate)) return false;
    const time = new Date(leftDate).getTime();
    return Number.isFinite(time) && time === new Date(rightDate).getTime()
        && Boolean(methodKey(a)) && methodKey(a) === methodKey(b);
}

function recoverHistoricalFields(result: ReceiptSnapshot, payment: any, history: any[]): ReceiptSnapshot {
    const explicitPeriod = payment.membershipPeriodId || payment.receiptSnapshot?.membershipPeriodId;
    const candidates = history.filter(period => period && (!explicitPeriod || period.id === explicitPeriod)).map(period => ({
        period, matches: (Array.isArray(period.payments) ? period.payments : []).map((p: any, i: number) => sameHistoricalMovement(payment, p) ? i : -1).filter((i: number) => i >= 0)
    })).filter(({ matches }) => explicitPeriod || matches.length > 0);
    if (candidates.length !== 1 || candidates[0].matches.length > 1) return result;
    const { period, matches } = candidates[0];
    const record = matches.length === 1 ? period.payments[matches[0]] : undefined;
    const historicalSnapshot = record?.receiptSnapshot;
    if (result.kind === 'other' && record && /membership|renewal/.test(String(record.type || record.paymentType || ''))) result.kind = 'membership';
    if (result.kind === 'membership' && period.plan && (!payment.concept && !payment.plan && !payment.receiptSnapshot?.concept)) result.concept = period.plan;
    if (period.id && !result.membershipPeriodId) result.membershipPeriodId = period.id;
    for (const field of ['planPrice', 'remainingBalance'] as const) {
        const value = historicalSnapshot?.[field] ?? record?.[field];
        if (!known(result[field]) && known(value) && value >= 0) result[field] = value;
    }
    if (!known(result.planPrice) && known(period.planPrice) && period.planPrice >= 0) result.planPrice = period.planPrice;
    for (const field of ['startDate', 'endDate'] as const) {
        const value = historicalSnapshot?.[field] || period[field];
        if (!result[field] && typeof value === 'string' && value) result[field] = value;
    }
    // period.debt is mutable: NEVER use it as the balance of an earlier movement.
    // Derive a balance only from a complete, ordered period ledger reconciled to amountPaid.
    if (!known(result.remainingBalance) && known(result.planPrice) && matches.length === 1) {
        const ledger = period.payments;
        const amounts = ledger.map(paymentAmount);
        const times = ledger.map((p: any) => new Date(paymentDate(p)).getTime());
        const total = amounts.reduce((sum: number, amount: number) => sum + cents(amount), 0);
        const complete = known(period.amountPaid) && amounts.every((a: number) => known(a) && a > 0)
            && total === cents(period.amountPaid) && times.every((t: number, i: number) => Number.isFinite(t) && (i === 0 || t >= times[i - 1]));
        if (complete) {
            const paidThroughMovement = amounts.slice(0, matches[0] + 1).reduce((sum: number, amount: number) => sum + cents(amount), 0);
            result.remainingBalance = Math.max(0, cents(result.planPrice) - paidThroughMovement) / 100;
        }
    }
    return result;
}

// Only movement fields and a uniquely linked historical period may supply missing values.
// The current member's plan/balance/validity are deliberately not accepted here.
export function receiptFromPayment(payment: any, fallback: { reference: string; memberName: string; date: string; concept?: string }, history: any[] = []): ReceiptSnapshot {
    const type = String(payment.paymentType || payment.type || '');
    const concept = String(payment.concept || payment.plan || fallback.concept || 'Pago registrado');
    const kind = type.includes('debt') || /deuda/i.test(concept) ? 'debt'
        : /membership|renewal/.test(type) || /membres|plan/i.test(concept) ? 'membership' : 'other';
    const result: ReceiptSnapshot = payment.receiptSnapshot?.version === 1 ? { ...payment.receiptSnapshot } : {
        version: 1, reference: payment.reference || fallback.reference,
        memberName: payment.memberName || fallback.memberName, date: paymentDate(payment) || fallback.date,
        amount: Number(payment.amount) || 0, method: payment.method || 'No registrado', kind, concept
    };
    if (payment.receiptSnapshot?.version !== 1) {
        for (const field of ['remainingBalance', 'planPrice'] as const) {
            if (known(payment[field])) result[field] = payment[field];
        }
        for (const field of ['startDate', 'endDate', 'paymentGroupId', 'membershipPeriodId'] as const) {
            if (typeof payment[field] === 'string' && payment[field]) result[field] = payment[field];
        }
    }
    return recoverHistoricalFields(result, payment, Array.isArray(history) ? history : []);
}

function membershipLines(r: ReceiptSnapshot): string[] {
    return [r.concept.toUpperCase(),
        `Precio del plan: ${known(r.planPrice) ? money(r.planPrice) : 'No registrado'}`,
        `Inicio: ${receiptDate(r.startDate)}`,
        `Vencimiento: ${receiptDate(r.endDate)}`,
        `Saldo pendiente: ${known(r.remainingBalance) ? money(r.remainingBalance) : 'No registrado para este movimiento'}`];
}
function application(r: ReceiptSnapshot): string[] {
    if (r.kind === 'debt') return [`• ${known(r.remainingBalance) && r.remainingBalance > 0 ? 'Abono a deuda' : 'Deuda anterior'}: ${money(r.amount)}`,
        r.remainingBalance === 0 ? '  Saldo anterior cancelado.' : `  Saldo restante: ${known(r.remainingBalance) ? money(r.remainingBalance) : 'No registrado para este movimiento'}`];
    if (r.kind === 'membership') return [`• ${r.remainingBalance === 0 ? 'Pago del plan' : 'Abono al nuevo plan'}: ${money(r.amount)}`];
    return [`• ${r.concept}: ${money(r.amount)}`, `Saldo restante: ${known(r.remainingBalance) ? money(r.remainingBalance) : 'No registrado para este movimiento'}`];
}
export function formatPaymentReceipt(r: ReceiptSnapshot): string {
    return ['MEGAGYM · COMPROBANTE DE PAGO', '', `Cliente: ${r.memberName}`,
        `Fecha: ${receiptDate(r.date)}`, `Recibido: ${money(r.amount)}`, `Método: ${r.method}`, '',
        'APLICACIÓN DEL PAGO', ...application(r), '',
        ...(r.kind === 'membership' ? [...membershipLines(r), ''] : []),
        `Referencia: ${r.reference}`, '', '¡Gracias por entrenar en MegaGym!'].join('\n');
}

// A common, explicit delivery identifier is mandatory. Same customer/date is not linkage.
export function canCombineReceipts(receipts: ReceiptSnapshot[]): boolean {
    return receipts.length === 2 && Boolean(receipts[0].paymentGroupId)
        && receipts.every(r => r.paymentGroupId === receipts[0].paymentGroupId)
        && receipts.every(r => Boolean(r.reference) && known(r.amount) && r.amount > 0)
        && new Set(receipts.map(r => r.reference)).size === receipts.length
        && receipts.every(r => r.memberName === receipts[0].memberName && r.method === receipts[0].method && r.date === receipts[0].date)
        && receipts.filter(r => r.kind === 'debt').length === 1
        && receipts.filter(r => r.kind === 'membership').length === 1;
}
export function formatCombinedReceipt(receipts: ReceiptSnapshot[]): string {
    if (!canCombineReceipts(receipts)) throw new Error('Los movimientos no tienen un vínculo explícito válido.');
    const debt = receipts.find(r => r.kind === 'debt')!;
    const membership = receipts.find(r => r.kind === 'membership')!;
    const amount = receipts.reduce((cents, r) => cents + Math.round(r.amount * 100), 0) / 100;
    return ['MEGAGYM · RESUMEN DE PAGO', '', `Cliente: ${debt.memberName}`,
        `Fecha: ${receiptDate(debt.date)}`, `Recibido: ${money(amount)}`, `Método: ${debt.method}`, '',
        'APLICACIÓN DEL PAGO', ...application(debt), ...application(membership), '',
        ...membershipLines(membership), '', `Referencias: ${debt.reference} / ${membership.reference}`, '',
        '¡Gracias por entrenar en MegaGym!'].join('\n');
}
