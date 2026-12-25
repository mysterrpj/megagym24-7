const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { processMessage } = require('../lib/bot/messageProcessor');
const { testFirestore } = require('../lib/bot/testRuntime');

function mockDb() {
    const member = { name: 'Cliente de prueba', status: 'active', endDate: '2099-12-31', trainingProfile: { objetivo: 'privado' }, assistantMemory: { ultimaInteraccionTexto: 'privado' } };
    const rawWrite = () => assert.fail('No real write should be attempted');
    const doc = { id: 'fake', data: () => member, ref: { set: rawWrite } };
    const query = { where: () => query, limit: () => query, get: async () => ({ empty: false, docs: [doc] }) };
    const empty = { where: () => empty, get: async () => ({ empty: true, docs: [] }) };
    return { collection: name => {
        assert.ok(['members', 'studentRoutineAssignments'].includes(name), name);
        return name === 'members' ? query : empty;
    } };
}

test('informational questions never write automatic memory; reported pain still has safe simulated field paths', async () => {
    const db = mockDb();
    const original = Module._load;
    Module._load = function(name, ...args) {
        if (name === 'firebase-admin') return { apps: [{}], firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => 0 } }) };
        if (name === 'openai') return class { constructor() { this.chat = { completions: { create: async () => ({ choices: [{ message: { content: 'Entendido' } }] }) } }; } };
        return original.call(this, name, ...args);
    };
    try {
        for (const input of ['¿Cómo puedo pagar mi membresía?', 'Hola, quisiera saber el horario de clases grupales en la mañana', 'Dime cómo es la dieta', 'Qué ejercicios ayudan para el dolor de rodilla']) {
            const trace = [];
            await processMessage(db, '+51987654321', input, { history: [], trace });
            assert.ok(!trace.some(event => event.name === 'members.set'), input);
            assert.ok(trace.some(event => event.name === 'Memoria automática' && event.reason.includes('Consulta informativa')), input);
        }
        const trace = [];
        await processMessage(db, '+51987654321', 'Me dolio la rodilla entrenando', { history: [], trace });
        const simulated = trace.find(event => event.name === 'members.set');
        assert.deepEqual(simulated.fieldPaths, ['trainingProfile.limitaciones', 'trainingProfile.molestiaEntrenando', 'trainingProfile.lastProfileUpdateAt']);
        assert.match(simulated.reason, /Señales de perfil/);
        assert.doesNotMatch(JSON.stringify(trace), /privado|rodilla/);
    } finally { Module._load = original; }
});

test('simulation never echoes arbitrary nested keys or values as trace metadata', async () => {
    const trace = [];
    await testFirestore(mockDb(), trace).collection('members').doc('fake').set({
        trainingProfile: { objetivo: 'sensitive value', 'sensitive key': {} },
        assistantMemory: { ultimaInteraccionTexto: 'sensitive note', 'another secret': true },
    });
    assert.deepEqual(trace[0].fieldPaths, ['trainingProfile.objetivo', 'assistantMemory.ultimaInteraccionTexto']);
    assert.doesNotMatch(JSON.stringify(trace), /sensitive|secret/);
});
