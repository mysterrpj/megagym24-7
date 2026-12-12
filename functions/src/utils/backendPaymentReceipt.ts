import { ReceiptSnapshot, canCombineReceipts, formatCombinedReceipt, formatPaymentReceipt, paymentDate, receiptFromPayment } from './paymentReceipt';

/** Only immutable movement fields or an unambiguously linked historical period are used. */
export function historicalPaymentReceipt(payment: any, memberName: string, reference: string, history: any[] = []): ReceiptSnapshot {
    return receiptFromPayment(payment, {
        reference: String(payment.reference || payment.paymentId || payment.id || payment.chargeId || payment.orderId || reference),
        memberName,
        date: paymentDate(payment),
    }, Array.isArray(history) ? history : []);
}

export function latestPaymentVoucher(payments: any[], memberName: string, history: any[] = []): string | null {
    const recorded = payments
        .map((payment, index) => ({ payment, index }))
        .filter(({ payment }) => Number(payment?.receiptSnapshot?.amount ?? payment?.amount) > 0);
    if (!recorded.length) return null;
    // The ledger's append order is authoritative; same-day payments are NOT one operation.
    const latest = recorded[recorded.length - 1];
    const group = latest.payment.receiptSnapshot?.paymentGroupId || latest.payment.paymentGroupId;
    const selected = group
        ? recorded.filter(({ payment }) => (payment.receiptSnapshot?.paymentGroupId || payment.paymentGroupId) === group)
        : [latest];
    const receipts = selected.map(({ payment, index }) => historicalPaymentReceipt(
        payment, memberName, `pago-${index + 1}`, history
    ));
    return canCombineReceipts(receipts)
        ? formatCombinedReceipt(receipts)
        : receipts.map(formatPaymentReceipt).join('\n\n');
}

/** Resolve the target of a NEW debt application, not a historical receipt fallback.
 * A current period identity (or exact validity) plus a matching balance is mandatory.
 * A sole debt amount or active status alone is not sufficient to link a movement.
 */
export function findDebtMembershipPeriod(member: any, outstandingDebt: number): { period: any; index: number } | null {
    if (!Array.isArray(member.membershipHistory) || !Number.isFinite(outstandingDebt) || outstandingDebt <= 0) return null;
    const currentId = String(member.membershipPeriodId || member.currentMembershipPeriodId || '');
    const start = typeof member.startDate === 'string' ? member.startDate : '';
    const end = typeof member.endDate === 'string' ? member.endDate : '';
    const candidates = member.membershipHistory.map((period: any, index: number) => ({ period, index }))
        .filter(({ period }: any) => period && typeof period.id === 'string' && period.id
            && Number.isFinite(Number(period.debt)) && Math.round(Number(period.debt) * 100) === Math.round(outstandingDebt * 100)
            && (currentId ? period.id === currentId : Boolean(start && end && period.startDate === start && period.endDate === end)));
    return candidates.length === 1 ? candidates[0] : null;
}

export function createBackendReceipt(input: Omit<ReceiptSnapshot, 'version'>): ReceiptSnapshot {
    return { version: 1, ...input };
}
