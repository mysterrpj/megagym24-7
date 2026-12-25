import { assignmentTime } from './currentRoutine';
import type { RoutineTurn } from './routineCoaching';
import type { TestRuntime } from './testRuntime';

export type WhatsAppImage = { mediaUrl: string; mediaType: string };
const imageLimit = 600 * 1024;
const prices = [0, 70, 120, 150];
const options = '1 Mes S/ 70, 2 Meses S/ 120 o 3 Meses Promo S/ 150';
export const renewalQuestion = `¿Qué plan deseas renovar: ${options}?`;
const selectPlan = `Para pagar con Yape directo, ¿qué plan eliges: ${options}?`;
export const offerYape = 'También puedes responder *Pagar con Yape directo*.';
export const personalTraining = '🏋️ Entrenamiento personalizado: de lunes a sábado por la mañana, a las 6:30, 8:00, 9:30 y 11:00 a. m. Máximo 5 personas por turno. S/ 8 por sesión para alumnos y externos.\nReserva aquí: https://fit-ia-megagym.web.app/entrenamiento-personalizado';

export function asksPersonalTraining(text: string) {
    return /\b(?:(?:entrenamientos?|entrenos?|sesiones?|clases?|turnos?|entrenador(?:a)?)\s+personalizad[oa]s?|personal trainer|personal training|(?:horarios?|turnos?) (?:de |del |para )?(?:los )?personalizados?)\b/.test(text);
}

// Twilio may redirect to a signed CDN URL. Never forward the API credentials there.
export async function downloadYapeImage({ mediaUrl, mediaType }: WhatsAppImage): Promise<string> {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const api = new URL(mediaUrl);
    if (!sid || !token || api.origin !== 'https://api.twilio.com' || api.username || api.password ||
        !api.pathname.startsWith(`/2010-04-01/Accounts/${sid}/Messages/`) || !/\/Media\/ME[\da-f]{32}$/i.test(api.pathname) ||
        !/^image\/(jpeg|png|webp)$/.test(mediaType)) throw new Error('Invalid media');
    const axios = require('axios');
    const options = { timeout: 6000, maxContentLength: imageLimit, maxRedirects: 0, responseType: 'arraybuffer' };
    let response = await axios.get(api.href, { ...options, auth: { username: sid, password: token },
        validateStatus: (status: number) => status === 200 || [301, 302, 303, 307, 308].includes(status) });
    if (response.status !== 200) {
        const cdn = new URL(response.headers.location);
        if (cdn.protocol !== 'https:' || cdn.port || cdn.username || cdn.password || !cdn.hostname.endsWith('.twiliocdn.com')) throw new Error('Invalid redirect');
        response = await axios.get(cdn.href, options);
    }
    const bytes: Buffer = response.data;
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > imageLimit || response.headers['content-type']?.split(';')[0] !== mediaType) throw new Error('Invalid image');
    return `data:${mediaType};base64,${bytes.toString('base64')}`;
}

export function planMonths(text: string) {
    const selection = text.match(/\b([123]|un|uno|dos|tres)\s*mes(?:es)?\b/) || text.match(/^(?:el |plan )?([123]|uno|dos|tres)[.! ]*$/);
    if (selection) return ({ un: 1, uno: 1, dos: 2, tres: 3 } as Record<string, number>)[selection[1]] || Number(selection[1]);
    if (/\bmensual\b/.test(text)) return 1;
    if (/\bbimestral\b/.test(text)) return 2;
    if (/\b(?:trimestral|promo)\b/.test(text)) return 3;
    return undefined;
}

function operationCode(text: string) {
    const match = text.match(/(?:^|\b(?:codigo(?: de operacion)?|operacion|nro|numero de operacion|yape)\s*(?:es\s*)?[:#.-]?\s*)([a-z0-9-]{4,32})[.! ]*$/i);
    return match && /\d/.test(match[1]) ? match[1] : undefined;
}

export async function directYapeReply(input: {
    text: string; original: string; phone: string; member?: any; history: RoutineTurn[]; test?: TestRuntime; image?: WhatsAppImage;
}) {
    const { phone, member, history, test, image } = input;
    const text = input.text.trim();
    const last = [...history].reverse().find(turn => turn.role === 'assistant');
    const recent = last && (test || Date.now() - assignmentTime(last.timestamp) < 24 * 3600_000) ? last.content : '';
    // Only an outbound quote for this phone can initiate proof collection, never user-provided URLs.
    const previous = recent.match(/(?:^|\n)\*Yape directo · (deuda|[123] mes(?:es)?)\*/);
    const pending = previous ? Number(previous[1][0]) || 0 : undefined;
    const selecting = recent.includes(selectPlan) || recent.includes(offerYape) || pending !== undefined;
    const chosen = planMonths(text);
    const explicit = /\b(?:yape|yapear|yapeo|yapearles|yapearte|yapee|yapearlo)\b/.test(text);
    const selectedPlan = recent.match(/^Elegiste ([123]) mes(?:es)? · S\//);
    if (recent.startsWith(renewalQuestion) && chosen && !explicit && !/\b(?:tarjeta|culqi|link|enlace)\b/.test(text)) {
        return `Elegiste ${chosen} ${chosen === 1 ? 'mes' : 'meses'} · S/ ${prices[chosen]}. ¿Prefieres Yape directo o tarjeta?`;
    }
    const code = operationCode(input.original.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
    const proof = Boolean(image || code);
    if (!explicit && !image && !(selecting && (chosen || /\b(?:numero|titular|deuda|copiar)\b/.test(text))) &&
        !(pending !== undefined && (proof || /\b(?:pague|captura|codigo|operacion|comprobante)\b/.test(text)))) return null;
    if (!image && /\b(?:tarjeta|culqi)\b/.test(text) && !/\b(?:directo|normal|sin culqi)\b/.test(text)) return null;
    if (image && pending === undefined && !explicit) return 'Si es una captura de Yape, escribe *Pagar con Yape directo* y elige tu plan o deuda antes de reenviarla.';
    const data = member?.data() || {};
    try {
        const identity = { phone, memberId: member?.id };
        if (test) test.trace.push({ name: 'getDirectYape', kind: 'simulated' });
        const settings = test ? { number: '[número simulado]', holder: '[titular simulado]', debt: data.debt }
            : await require('../directYape').getDirectYape(identity);
        if (!settings?.number || !settings.holder) throw new Error('No collector');
        const debt = Math.max(0, Number(settings.debt ?? data.debt) || 0);
        if (!debt && /\b(?:deuda|saldo|debo)\b/.test(text)) return member ? 'No tienes deuda pendiente.' : 'No pude identificar una deuda para este WhatsApp. Escríbeme desde el número registrado.';
        const renewing = /\b(?:renovar|renuevo|renovacion)\b/.test(text);
        const months = debt > 0 ? 0 : chosen ?? (renewing ? undefined : selectedPlan ? Number(selectedPlan[1]) : pending);
        const needsPlan = months === undefined || (!months && !debt);
        if (renewing && needsPlan) return selectPlan;
        const debtParams = debt > 0 ? `&paymentType=debt_payment&amount=${Math.round(debt * 100)}` : '';
        const planParams = needsPlan ? '' : `&months=${months}`;
        const url = test ? '[enlace simulado]' : `https://fit-ia-megagym.web.app/pagar?yape=1${planParams}&phone=${encodeURIComponent(phone)}${debtParams}`;
        const recipient = `Número: ${settings.number}\nTitular: ${settings.holder}\nCopiar número: ${url}`;
        if (needsPlan) return `${selectPlan}\n${recipient}\nConfirma primero el plan por aquí y luego envía el código de operación o captura.`;
        const amount = months ? prices[months] : debt;
        const label = months ? `${months} ${months === 1 ? 'mes' : 'meses'}` : 'deuda';
        const quote = `*Yape directo · ${label}*\nMonto: S/ ${amount.toFixed(2)}\n${recipient}`;
        const instructions = `${months ? '' : 'Antes de renovar debes pagar tu deuda pendiente.\n'}${quote}\n\nDespués de yapear, envíame por aquí el *código de operación* o una *captura* para revisión. Nunca envíes tu clave ni códigos de seguridad.`;
        if (pending === undefined || !proof) return instructions;
        if (!recent.includes(quote)) return `Los datos cambiaron. Verifica el monto y destinatario antes de reenviar el comprobante.\n${instructions}`;
        let picture: string | undefined;
        if (image && !test) {
            try { picture = await downloadYapeImage(image); }
            catch { if (!code) return `No pude leer la captura. Reenvíala como JPG, PNG o WebP de hasta 600 KB o escribe el código de operación.\n${quote}`; }
        }
        if (test) test.trace.push({ name: 'submitDirectYape', kind: 'simulated' });
        else await require('../directYape').submitDirectYape({ ...identity, name: data.name, months, code, image: picture });
        return 'Recibí tu comprobante de Yape y quedó pendiente de revisión. El pago aún no está confirmado.';
    } catch {
        return proof && pending !== undefined
            ? `No pude registrar el comprobante. Inténtalo de nuevo sin repetir el pago.\n${recent.slice(recent.indexOf('*Yape directo ·'))}`
            : 'No pude consultar los datos de Yape directo. Inténtalo en unos minutos o solicita un enlace de pago con tarjeta.';
    }
}
