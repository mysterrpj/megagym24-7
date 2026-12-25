import { canCombineReceipts, formatCombinedReceipt, formatPaymentReceipt, receiptDate, ReceiptSnapshot } from './paymentReceipt';

export interface DashboardWhatsAppMessage { phone: string; content: string }
export interface SavedVoucherResult {
    status: 'sent' | 'failed' | 'skipped';
    message: string;
}

/** Called ONLY after a successful payment commit. This function cannot save or retry payments. */
export async function sendSavedPaymentVoucher(
    phone: string | undefined,
    receipts: ReceiptSnapshot[],
    send: (message: DashboardWhatsAppMessage) => Promise<void>
): Promise<SavedVoucherResult> {
    const positive = receipts.filter(receipt => Number.isFinite(receipt.amount) && receipt.amount > 0);
    if (!positive.length) return {
        status: 'skipped', message: 'Renovación registrada con deuda. No se generó voucher de pago.'
    };
    if (!phone?.trim()) return {
        status: 'failed', message: 'Pago registrado. No se pudo enviar el voucher por WhatsApp: no hay teléfono registrado. No vuelvas a registrar el pago; puedes reenviar el voucher desde Pagos cuando corrijas el teléfono.'
    };
    try {
        const contents = canCombineReceipts(positive)
            ? [formatCombinedReceipt(positive)] : positive.map(formatPaymentReceipt);
        // No automatic retries: an ambiguous network failure must never cause another payment.
        for (const content of contents) await send({ phone, content });
        return { status: 'sent', message: 'Pago registrado y voucher enviado por WhatsApp' };
    } catch (error: unknown) {
        const detail = error instanceof Error ? error.message.replace(/^FirebaseError:\s*/i, '').trim() : '';
        return {
            status: 'failed',
            message: 'Pago registrado. No se pudo confirmar el envío del voucher por WhatsApp.'
                + (detail ? ` ${detail}` : '')
                + ' No vuelvas a registrar el pago. Revisa Mensajes antes de reenviar el voucher desde Pagos.'
        };
    }
}

/** The confirmation dialog sends this exact preview, never an AI rewrite. */
export function buildManualReminder(input: { name: string; balance: number; overdue: boolean; endDate?: string }): string | null {
    if (!Number.isFinite(input.balance) || input.balance < 0 || (!input.overdue && input.balance <= 0)) return null;
    const lines = ['MEGAGYM · RECORDATORIO', '', `Hola, ${input.name || 'cliente'}.`];
    if (input.balance > 0) lines.push(`Saldo pendiente: S/ ${input.balance.toFixed(2)}`);
    if (input.overdue) {
        const expiry = receiptDate(input.endDate);
        lines.push(expiry === 'No registrado' ? 'Tu membresía está vencida.' : `Tu membresía venció el ${expiry}.`);
    }
    lines.push('', input.balance > 0
        ? 'Por favor, acércate a recepción para regularizar tu saldo o consultar tus opciones de renovación.'
        : 'Acércate a recepción para consultar tus opciones de renovación.', '', '¡Te esperamos en MegaGym!');
    return lines.join('\n');
}
