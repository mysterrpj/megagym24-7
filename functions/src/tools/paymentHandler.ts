interface PaymentLinkOptions {
    paymentType?: 'membership' | 'class_booking' | 'debt_payment';
    classId?: string;
    bookingDate?: string;
    amount?: number;
}

export async function generatePaymentLink(phone: string, planName: string, options: PaymentLinkOptions = {}) {
    const https = require('https');
    // Access env inside function to be safe
    const CULQI_PRIVATE_KEY = process.env.CULQI_PRIVATE_KEY;

    if (!CULQI_PRIVATE_KEY) throw new Error("CULQI_PRIVATE_KEY is not configured.");

    const createCulqiOrder = (amount: number, description: string, client: any, metadata: any) => {
        return new Promise((resolve, reject) => {
            const expiration_date = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
            const order_number = `ord_${Date.now()}_${Math.floor(Math.random() * 1000)}`;

            const payload = JSON.stringify({
                amount,
                currency_code: 'PEN',
                description,
                order_number,
                client_details: {
                    first_name: client.first_name,
                    last_name: client.last_name,
                    email: client.email,
                    phone_number: client.phone
                },
                expiration_date,
                metadata
            });

            const options = {
                hostname: 'api.culqi.com',
                path: '/v2/orders',
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${CULQI_PRIVATE_KEY}`,
                    'Content-Type': 'application/json',
                    'Content-Length': payload.length
                }
            };

            const req = https.request(options, (res: any) => {
                let data = '';
                res.on('data', (chunk: any) => { data += chunk; });
                res.on('end', () => {
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        try {
                            resolve(JSON.parse(data));
                        } catch (e) {
                            reject(new Error('Invalid JSON response'));
                        }
                    } else {
                        reject(new Error(`Culqi API Error: ${res.statusCode} - ${data}`));
                    }
                });
            });

            req.on('error', (e: any) => {
                reject(e);
            });

            req.write(payload);
            req.end();
        });
    };

    let amount = 7000;
    const normalizedPlan = planName?.toLowerCase() || '';
    const paymentType = options.paymentType === 'class_booking'
        ? 'class_booking'
        : options.paymentType === 'debt_payment'
            ? 'debt_payment'
            : 'membership';

    if (paymentType === 'class_booking') {
        // Only classes that opened public seat booking must be routed to the reviewed flow.
        // Classes without that flag (and legacy calls without a classId) keep working as before.
        const admin = require('firebase-admin');
        if (!admin.apps.length) admin.initializeApp();
        if (options.classId) {
            const classDoc = await admin.firestore().collection('classes').doc(String(options.classId)).get();
            if (classDoc.exists && classDoc.data()?.publicBookingEnabled === true) {
                throw new Error('Use the secure class reservation page for this class; no Culqi order was created.');
            }
        }
        amount = 600;
    } else if (paymentType === 'debt_payment') {
        amount = Math.round((Number(options.amount) || 0) * 100);
        if (amount <= 0) {
            throw new Error('Debt payment amount must be greater than zero.');
        }
    } else if (normalizedPlan.includes('2') || normalizedPlan.includes('dos')) {
        amount = 12000;
    } else if (normalizedPlan.includes('3') || normalizedPlan.includes('tres')) {
        amount = 15000;
    }

    const client = {
        first_name: 'Usuario',
        last_name: 'WhatsApp',
        email: 'cliente@whatsapp.com',
        phone: phone
    };

    // Note: We don't have access to 'db' here unless passed. For simplicity, we skip DB lookup for name.
    // Or we can modify function signature to accept client details.
    // For now, let's keep it simple to verify deployment.

    const order: any = await createCulqiOrder(
        amount,
        paymentType === 'debt_payment' ? 'Pago de deuda - Fit IA' : `Plan ${planName || 'Mensual'} - Fit IA`,
        client,
        {
            phone: phone,
            planName: planName,
            source: 'whatsapp_ai',
            paymentType,
            debtAmount: paymentType === 'debt_payment' ? String(amount / 100) : '',
            classId: options.classId || '',
            bookingDate: options.bookingDate || ''
        }
    );

    const orderId = order.id;
    if (!orderId) {
        throw new Error("Culqi did not return an order ID");
    }

    const encodedPlan = encodeURIComponent(planName || 'Plan 1 Mes');
    const query = [
        `orderId=${orderId}`,
        `phone=${encodeURIComponent(phone)}`,
        `plan=${encodedPlan}`,
        `amount=${amount}`,
        `paymentType=${paymentType}`
    ];

    if (options.classId) {
        query.push(`classId=${encodeURIComponent(options.classId)}`);
    }

    if (options.bookingDate) {
        query.push(`bookingDate=${encodeURIComponent(options.bookingDate)}`);
    }

    return `https://fit-ia-megagym.web.app/pagar?${query.join('&')}`;
}
