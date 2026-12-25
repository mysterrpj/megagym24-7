/** Queue the exact receipt text, then record that same text in the conversation. */
export async function sendPaymentReceiptMessage(db: any, twilio: any, phone: string, content: string, paymentReference?: string, source: 'payment_receipt' | 'personal_training_confirmation' | 'direct_yape_rejection' = 'payment_receipt') {
    const raw = String(phone || '').trim().replace(/^whatsapp:/i, '');
    const digits = raw.replace(/\D/g, '');
    const normalizedPhone = digits.length === 9 ? `+51${digits}`
        : digits.length === 11 && digits.startsWith('51') ? `+${digits}`
        : raw.startsWith('+') && digits.length >= 10 && digits.length <= 15 ? `+${digits}` : '';
    if (!normalizedPhone) throw new Error('El teléfono del cliente no tiene un formato válido para WhatsApp.');
    const message = await twilio.messages.create({
        from: 'whatsapp:+51907935299',
        to: `whatsapp:${normalizedPhone}`,
        body: content,
    });
    const admin = require('firebase-admin');
    await db.collection('messages').add({
        phone: normalizedPhone,
        content,
        direction: 'outbound',
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
        source,
        ...(message.sid ? { twilioMessageSid: message.sid } : {}),
        ...(paymentReference ? { paymentReference } : {}),
    });
    return message;
}
