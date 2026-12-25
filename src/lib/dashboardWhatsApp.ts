import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';
import { sendSavedPaymentVoucher, type DashboardWhatsAppMessage } from '../../functions/src/utils/dashboardMessages';
import type { ReceiptSnapshot } from '../../functions/src/utils/paymentReceipt';

/** All dashboard sends use the same callable, which also records the exact text in Mensajes. */
export async function sendDashboardWhatsAppMessage(message: DashboardWhatsAppMessage): Promise<void> {
    const send = httpsCallable<DashboardWhatsAppMessage, { success: boolean }>(functions, 'sendManualWhatsAppMessage');
    const result = await send(message);
    if (result.data?.success !== true) throw new Error('WhatsApp no confirmó el envío.');
}

export function notifySavedPaymentVoucher(phone: string | undefined, receipts: ReceiptSnapshot[]) {
    return sendSavedPaymentVoucher(phone, receipts, sendDashboardWhatsAppMessage);
}
