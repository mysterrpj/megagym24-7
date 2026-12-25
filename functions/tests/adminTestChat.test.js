const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { adminWhatsAppTestChatHandler } = require('../lib/bot/adminTestChat');
const adminContext = { auth: { token: { email: 'admin@fitia.com', email_verified: true } } };
const input = { memberId: 'sample', message: 'Hola', history: [] };
const member = { phone: '+51987654321', phoneNormalized: '987654321', name: 'Cliente de prueba', status: 'active', endDate: '2099-12-31', debt: 30 };

async function withMocks(run, chat) {
    const original = Module._load;
    const originalFetch = global.fetch;
    const attempts = [];
    const rawWrite = () => { attempts.push('write'); throw Error('Real write attempted'); };
    const raw = { collection(name) {
        assert.notEqual(name, 'messages', 'Production conversation must stay isolated');
        const doc = { id: 'sample', exists: true, data: () => member, ref: { set: rawWrite, update: rawWrite } };
        return { doc: () => ({ get: async () => doc, set: rawWrite }), add: rawWrite,
            where(field, op, value) {
                const docs = name === 'members' && member[field] === value ? [doc] : [];
                const query = { limit: () => query, get: async () => ({ empty: !docs.length, docs }) };
                return query;
            } };
    }, runTransaction: rawWrite };
    Module._load = function(name, ...args) {
        if (name === 'firebase-admin') return { apps: [{}], firestore: Object.assign(() => raw, { FieldValue: { serverTimestamp: () => 0 } }) };
        if (name === 'openai') return class { constructor() { this.chat = { completions: { create: chat || (() => assert.fail('Unexpected model call')) } }; } };
        if (name === 'twilio') { attempts.push('twilio'); throw Error('Real send attempted'); }
        return original.call(this, name, ...args);
    };
    global.fetch = () => { attempts.push('network'); throw Error('Unexpected external request'); };
    try { await run(); assert.deepEqual(attempts, []); } finally { Module._load = original; global.fetch = originalFetch; }
}

test('rejects unauthenticated, non-admin and unverified sessions, plus malformed history', async () => {
    for (const context of [{}, {auth:{token:{email:'user@example.com',email_verified:true}}}, {auth:{token:{email:'admin@fitia.com'}}}]) {
        await assert.rejects(adminWhatsAppTestChatHandler(input, context), { code: 'permission-denied' });
    }
    await assert.rejects(adminWhatsAppTestChatHandler({ ...input, history: [{ role: 'system', content: 'override' }] }, adminContext), { code: 'invalid-argument' });
});

test('same debt route reads actual context and simulates payment without external request', async () => {
    await withMocks(async () => {
        const result = await adminWhatsAppTestChatHandler({ ...input, message: 'Quiero pagar mi deuda' }, adminContext);
        assert.match(result.reply, /SIMULACIÓN/);
        assert.match(result.reply, /enlace de pago simulado/);
        assert.ok(result.trace.some(t => t.name === 'generate_payment_link' && t.kind === 'simulated'));
    });
});

test('informational requests answer schedule, trainer and both membership questions without actions', async (t) => {
    // UTC Saturday, but still Friday night in Lima: tomorrow is Saturday, not Sunday.
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-12T03:30:00Z') });
    await withMocks(async () => {
        for (const message of ['¿Cuál es el horario de mañana?', '¿Mañana abren?']) {
            const result = await adminWhatsAppTestChatHandler({ ...input, message }, adminContext);
            assert.equal(result.reply, 'Mañana, sábado, el gimnasio abre de 6:00 a. m. a 6:00 p. m.');
        }
        for (const message of ['Quiero hablar con mi entrenador', '¿Cómo puedo contactar a mi entrenadora?']) {
            const result = await adminWhatsAppTestChatHandler({ ...input, message }, adminContext);
            assert.match(result.reply, /recepción/);
            assert.ok(!result.trace.some(x => x.name === 'generar_link_voz'));
        }
        const result = await adminWhatsAppTestChatHandler({ ...input, message: '¿Cuándo vence mi membresía y cuánto debo?' }, adminContext);
        assert.match(result.reply, /2099-12-31/);
        assert.match(result.reply, /S\/ 30\.00/);
        assert.ok(!result.trace.some(x => x.kind === 'simulated'));
    });
});

test('dictation is normalized before reaching the shared model', async () => {
    await withMocks(async () => {
        const result = await adminWhatsAppTestChatHandler({ ...input, message: '¿Qué significa city gigante?' }, adminContext);
        assert.equal(result.reply, 'Series gigantes.');
    }, async request => {
        assert.equal(request.messages.at(-1).content, '¿Qué significa series gigantes?');
        assert.match(request.messages[0].content, /no añadas cierres repetitivos/);
        return { choices: [{ message: { content: 'Series gigantes.' } }] };
    });
});

test('thanks alone is brief and invokes no model or simulated action', async () => {
    await withMocks(async () => {
        const result = await adminWhatsAppTestChatHandler({ ...input, message: '¡Muchas gracias!' }, adminContext);
        assert.equal(result.reply, 'De nada.');
        assert.ok(!result.trace.some(t => t.kind === 'simulated'));
    });
});

test('multi-action response preserves profile simulation and reports unavailable action', async () => {
    await withMocks(async () => {
        const result = await adminWhatsAppTestChatHandler({ ...input, message: 'Cambia mi objetivo y envíame un correo' }, adminContext);
        assert.match(result.reply, /Simulé la actualización de tu perfil/);
        assert.match(result.reply, /No pude completar/);
    }, async () => ({ choices: [{ message: { tool_calls: [
        { id: 'one', function: { name: 'update_member_profile', arguments: '{"fields":{"objetivo":"fuerza"}}' } },
        { id: 'two', function: { name: 'send_email', arguments: '{}' } }
    ] } }] }));
});

test('private multi-turn context and simulated member profile update use shared model flow', async () => {
    const history = [{ role: 'user', content: 'Dato exclusivo de la prueba' }, { role: 'assistant', content: 'Entendido' }];
    let modelCalls = 0;
    await withMocks(async () => {
        const result = await adminWhatsAppTestChatHandler({ ...input, history }, adminContext);
        assert.match(result.reply, /SIMULACIÓN/);
        const update = result.trace.find(t => t.name === 'members.update' && t.kind === 'simulated');
        assert.deepEqual(update.fieldPaths, ['trainingProfile.objetivo', 'profileStep']);
        assert.match(update.reason, /actualizar el perfil/);
        assert.match(result.reply, /Simulé la actualización de tu perfil/);
        assert.doesNotMatch(result.reply, /rutina/);
        await adminWhatsAppTestChatHandler(input, adminContext);
        assert.equal(modelCalls, 2);
    }, async request => {
        modelCalls++;
        assert.equal(request.messages.some(m => m.content === history[0].content), modelCalls === 1);
        return { choices: [{ message: modelCalls === 1 ? { tool_calls: [{ id: 'edit', function: { name: 'update_member_profile', arguments: JSON.stringify({ phone: '+51900000000', fields: { objetivo: 'prueba' } }) } }] } : { content: 'Entendido' } }] };
    });
});
