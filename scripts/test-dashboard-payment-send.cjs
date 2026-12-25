// Real dashboard handler/callable source, transpiled with SDKs replaced in memory.
// No Firebase initialization, credentials, network requests, or real messages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const messages = require('../functions/lib/utils/dashboardMessages');
const root = path.resolve(__dirname, '..');
const parse = file => ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
function declaration(source, name) {
    let found;
    function visit(node) {
        if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name?.getText(source) === name) found = node;
        ts.forEachChild(node, visit);
    }
    visit(source); assert.ok(found, name + ' missing from real source'); return found;
}
const compile = text => ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
const index = parse('functions/src/index.ts');
const endpoint = declaration(index, 'sendManualWhatsAppMessage').initializer.arguments[0];
const normalize = declaration(index, 'normalizeWhatsappRecipient');
const callableCode = compile(`${normalize.getText(index)}\nreturn (${endpoint.getText(index)});`);
function callableHarness({ sendFailure = false, historyFailure = false } = {}) {
    const sent = [], history = [], events = [];
    const db = { collection: name => { assert.equal(name, 'messages'); return { add: async value => { events.push('history'); if (historyFailure) throw Error('History failed'); history.push(value); } }; } };
    const firestore = () => db;
    firestore.FieldValue = { serverTimestamp: () => 'mock-server-time' };
    const admin = { apps: [{}], firestore };
    const twilio = () => ({ messages: { create: async value => { events.push('whatsapp'); if (sendFailure) throw Error('Mock WhatsApp failed'); sent.push(value); return { sid: 'mock-message' }; } } });
    class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
    const requireMock = name => { if (name === 'firebase-admin') return admin; if (name === 'twilio') return twilio; throw Error('Unexpected SDK import: ' + name); };
    const handler = new Function('require', 'functions', 'process', 'console', callableCode)(requireMock, { https: { HttpsError } }, { env: { TWILIO_ACCOUNT_SID: 'mock-sid', TWILIO_AUTH_TOKEN: 'mock-token' } }, { error() {} });
    return { handler, sent, history, events };
}
function clientHarness(server) {
    const calls = [];
    const module = { exports: {} };
    const source = fs.readFileSync(path.join(root, 'src/lib/dashboardWhatsApp.ts'), 'utf8');
    const requireMock = name => {
        if (name === 'firebase/functions') return { httpsCallable: (_functions, callableName) => {
            assert.equal(callableName, 'sendManualWhatsAppMessage');
            return async payload => { calls.push(payload); return { data: await server.handler(payload) }; };
        } };
        if (name === './firebase') return { functions: Object.freeze({ mock: true }) };
        if (name.endsWith('/dashboardMessages')) return messages;
        throw Error('Unexpected client import: ' + name);
    };
    new Function('require', 'exports', 'module', compile(source))(requireMock, module.exports, module);
    return { ...module.exports, calls };
}
const invoice = parse('src/components/dashboard/NewInvoiceDialog.tsx');
const invoiceCode = compile(`return ${declaration(invoice, 'handleSubmit').initializer.getText(invoice)};`);
function invoiceHarness(options = {}) {
    const server = callableHarness(options);
    const client = clientHarness(server);
    const writes = [], alerts = [], events = [];
    const submittingRef = { current: false }, savedRef = { current: false };
    let closed = 0, success = 0;
    const env = {
        submittingRef, savedRef, amount: options.amount ?? '20', date: '2026-12-18', method: 'Efectivo', concept: 'Pago de deuda',
        casualPhone: options.phone ?? '999999999', type: 'Boleta', ruc: '', razonSocial: '', selectedMemberId: 'member-fiorela',
        members: [{ id: 'member-fiorela', name: 'Fiorela', phone: '999999999' }],
        doc: () => ({ id: 'IIKV3G-mock' }), collection: () => Object.freeze({ mock: true }), db: {},
        serverTimestamp: () => 'mock-time', setLoading() {}, alert: value => alerts.push(value),
        setDoc: async (ref, value) => { events.push('save'); if (options.saveFailure) throw Error('Mock Firestore failed'); writes.push({ ref, value }); if (options.waitForSave) await options.waitForSave; },
        notifySavedPaymentVoucher: async (...args) => { events.push('notify'); assert.equal(savedRef.current, true); assert.equal(writes.length, 1); return client.notifySavedPaymentVoucher(...args); },
        onSuccess: () => success++, onClose: () => closed++, console: { error() {} }
    };
    const submit = new Function(...Object.keys(env), invoiceCode)(...Object.values(env));
    return { submit: () => submit({ preventDefault() {} }), writes, alerts, events, server, client, result: () => ({ closed, success }) };
}

test('Pagos Nuevo: save once, call existing WhatsApp callable and record exact voucher in Mensajes', async () => {
    const h = invoiceHarness(); await h.submit();
    assert.equal(h.writes.length, 1);
    assert.deepEqual(h.events, ['save', 'notify']);
    assert.equal(h.client.calls.length, 1);
    assert.equal(h.server.sent.length, 1);
    assert.equal(h.server.history.length, 1);
    assert.deepEqual(h.server.events, ['whatsapp', 'history']);
    assert.equal(h.server.sent[0].body, h.server.history[0].content);
    assert.equal(h.server.sent[0].to, 'whatsapp:+51999999999');
    assert.match(h.server.sent[0].body, /Referencia: BOL-IIKV3G/);
    assert.match(h.server.sent[0].body, /Recibido: S\/ 20.00/);
    assert.ok(h.alerts.includes('Pago registrado y voucher enviado por WhatsApp'));
    assert.deepEqual(h.result(), { closed: 1, success: 1 });
    await h.submit(); assert.equal(h.writes.length, 1); assert.equal(h.client.calls.length, 1);
});
test('WhatsApp failure closes completed registration and never resaves or auto-retries', async () => {
    const h = invoiceHarness({ sendFailure: true }); await h.submit(); await h.submit();
    assert.equal(h.writes.length, 1); assert.equal(h.client.calls.length, 1);
    assert.equal(h.server.history.length, 0);
    assert.match(h.alerts[0], /Pago registrado/); assert.match(h.alerts[0], /No vuelvas a registrar/);
    assert.deepEqual(h.result(), { closed: 1, success: 1 });
});
test('history-write failure after send is treated as uncertain delivery, without another payment or send', async () => {
    const h = invoiceHarness({ historyFailure: true }); await h.submit(); await h.submit();
    assert.equal(h.writes.length, 1); assert.equal(h.server.sent.length, 1);
    assert.match(h.alerts[0], /No se pudo confirmar/); assert.match(h.alerts[0], /Revisa Mensajes/);
});
test('failed financial save never sends a voucher', async () => {
    const h = invoiceHarness({ saveFailure: true }); await h.submit();
    assert.equal(h.writes.length, 0); assert.equal(h.client.calls.length, 0); assert.equal(h.server.history.length, 0);
    assert.deepEqual(h.result(), { closed: 0, success: 0 });
});
test('concurrent form submissions are guarded synchronously while saving', async () => {
    let finish; const waitForSave = new Promise(resolve => { finish = resolve; });
    const h = invoiceHarness({ waitForSave }); const first = h.submit(); await h.submit();
    assert.equal(h.writes.length, 1); assert.equal(h.client.calls.length, 0);
    finish(); await first; assert.equal(h.client.calls.length, 1);
});
test('missing phone preserves invoice and clearly reports skipped delivery', async () => {
    const h = invoiceHarness({ phone: '' }); await h.submit();
    assert.equal(h.writes.length, 1); assert.equal(h.client.calls.length, 0);
    assert.match(h.alerts[0], /no hay teléfono/); assert.deepEqual(h.result(), { closed: 1, success: 1 });
});
test('invalid amount is rejected before saving or sending', async () => {
    for (const amount of ['0', '-1', 'bad']) {
        const h = invoiceHarness({ amount }); await h.submit(); assert.equal(h.writes.length, 0); assert.equal(h.client.calls.length, 0);
    }
});
