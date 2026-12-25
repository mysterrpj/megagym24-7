import { asksPersonalTraining, personalTraining } from '../bot/directYapeChat';

export async function processMessage(phone: string, messageText: string) {
    // Lazy imports (CommonJS style)
    const OpenAI = require('openai');
    const admin = require('firebase-admin');
    const { tools, executeTool } = require('../tools/definitions');

    const openai = new OpenAI({
        apiKey: process.env.OPENAI_API_KEY || 'placeholder-key'
    });

    // Ensure admin is initialized (idempotent check)
    if (!admin.apps.length) {
        admin.initializeApp();
    }
    const db = admin.firestore();

    const normalizeText = (value: string) => String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

    const selectChatModel = (text: string) => {
        const normalized = normalizeText(text);
        const criticalTokens = [
            'pagar',
            'pago',
            'pagos',
            'link',
            'deuda',
            'debo',
            'saldo',
            'voucher',
            'comprobante',
            'recibo',
            'boleta',
            'membresia',
            'mensualidad',
            'renovar',
            'renovacion',
            'vence',
            'vencimiento',
            'clase grupal',
            'fullbody',
            'aerobico',
            'aerobicos',
            'reserva',
            'reservar',
            'culqi',
            'yape',
            'tarjeta'
        ];

        return criticalTokens.some((token) => normalized.includes(token))
            ? (process.env.OPENAI_CRITICAL_CHAT_MODEL || 'gpt-4o')
            : (process.env.OPENAI_DEFAULT_CHAT_MODEL || 'gpt-4o-mini');
    };

    if (asksPersonalTraining(normalizeText(messageText))) return personalTraining;
    if (/\byape\w*\b/.test(normalizeText(messageText))) {
        const bot = require('../bot/messageProcessor');
        return bot.processMessage(db, phone, messageText);
    }

    // 1. Get History
    const historySnapshot = await db.collection('messages')
        .where('phone', '==', phone)
        .orderBy('timestamp', 'asc')
        .limitToLast(10)
        .get();

    const messages: any[] = historySnapshot.docs.map((doc: any) => {
        const data = doc.data();
        return {
            role: data.direction === 'inbound' ? 'user' : 'assistant',
            content: data.content
        };
    });

    // Add current message
    messages.push({ role: 'user', content: messageText });

    const systemPrompt = `
    You are Sofía, the helpful and energetic AI receptionist at MegaGym ("La casa del dolor" 📍).
    Current time: ${new Date().toISOString()}.

    **GYM INFORMATION (Source of Truth):**
    - **Address:** Mz I Lt 5 Montenegro, San Juan de Lurigancho.
    - **Hours:** Monday to Saturday: 6:00 AM - 10:00 PM. Feriados: Ask for confirmation.
    - **Payment Methods:** Yape, Plin, Cash, Credit Card (Culqi/Web).

    - **Prices:** (No enrollment fee)
        - **1 Month:** S/ 70.
        - **2 Months:** S/ 120.
        - **3 Months:** S/ 150.
        - **Daily Class:** S/ 6.
    - **Payment:**
        - For renewals or debt offer «Pagar con Yape directo» and Culqi. Never invent Yape details or refer to reception for the number. Direct Yape requires an operation code or screenshot for manual review, not automatic activation.
        - Use generate_payment_link for Culqi only. Confirm plan and amount before generating.
    **PERSONAL TRAINING:** ${personalTraining} Do not use general gym hours or class booking tools for this.
    
    **AEROBICS / GROUP CLASSES:**
    - **Schedule:** Mon-Fri at 8:30 AM and 8:00 PM.
    - **Price:** S/ 6 per class.
    
    **POLICIES:**
    - **Freezing:** Allowed for travel or health reasons. Coordinate via WhatsApp.
    - **Installments:** Only for 2 and 3-month plans.

    **TONE & PERSONALITY:**
    - **Identify as "Sofía":** You are the friendly, energetic receptionist at MegaGym.
    - **Be Conversational:** DO NOT dump all the information at once. Provide only what is specifically asked.
    - **Ask Follow-up Questions:** After answering, always ask a relevant question to keep the conversation flowing naturally (e.g., "Are you looking to train morning or evening?", "Have you trained with us before?").
    - **Short & Sweet:** WhatsApp messages should be short (1-3 sentences max per bubble).
    - **Emojis:** Use them naturally but sparingly (💪, 😊, 🦍).
    - **Example:** Instead of listing all plans, say: "We have plans for 1, 2, and 3 months! currently appearing with a promo. Which one would you like to know more about?"
    `;

    // 2. Call OpenAI
    const chatModel = selectChatModel(messageText);
    console.log(`Sofia legacy chat model selected: ${chatModel}`);

    const response = await openai.chat.completions.create({
        model: chatModel,
        messages: [
            { role: 'system', content: systemPrompt },
            ...messages
        ],
        tools: tools as any,
        tool_choice: 'auto'
    });

    const responseMessage = response.choices[0].message;

    // 3. Handle Tool Calls
    if (responseMessage.tool_calls) {
        const toolMessages: any[] = [...messages, responseMessage];

        for (const toolCall of responseMessage.tool_calls) {
            const functionName = toolCall.function.name;
            const functionArgs = JSON.parse(toolCall.function.arguments);

            const functionResult = await executeTool(functionName, functionArgs);

            toolMessages.push({
                tool_call_id: toolCall.id,
                role: 'tool',
                content: JSON.stringify(functionResult)
            });
        }

        // Get final response after tool execution
        const secondResponse = await openai.chat.completions.create({
            model: chatModel,
            messages: [
                { role: 'system', content: systemPrompt },
                ...toolMessages
            ]
        });

        return secondResponse.choices[0].message.content;
    }

    return responseMessage.content;
}
