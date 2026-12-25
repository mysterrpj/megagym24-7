const { test } = require('node:test');
const assert = require('node:assert/strict');
const { formatRoutineCoaching, routineSessions, routineCoachingIntent, completedRoutineDay } = require('../lib/bot/routineCoaching');
const { processMessage } = require('../lib/bot/messageProcessor');
const Module = require('node:module');
const routine = { assignmentId: 'current', title: 'Mes vigente', url: 'https://example.com', createdAt: '2026-12-01', payload: { t: 'Mes vigente', s: [
    { d: 'Día 1 — Glúteos', b: 'A', t: 'Primer bloque', e: [{ n: 'Hip thrust', r: '10–12', s: 3, rd: 4, rs: '75 s entre vueltas' }] },
    { d: 'Día 1 — Glúteos', b: 'B', t: 'Segundo bloque', e: [{ n: 'Abducción', r: '15', s: 2 }] },
    { d: 'Día 2 — Espalda', b: 'A', t: 'Tracción', e: [{ n: 'Remo', r: '8', s: 4, rd: 1, rs: '90 s', tp: '3010' }] },
] } };

test('the actual compact schema preserves ordered blocks and the exact prescribed rounds and rest', () => {
    const sessions = routineSessions(routine.payload);
    assert.equal(sessions.length, 2);
    assert.equal(sessions[0].blocks.length, 2);
    const reply = formatRoutineCoaching('detail', routine, 'Explícame el día 1', []);
    assert.match(reply, /Hip thrust — series: 3; repeticiones: 10–12; vueltas: 4; descanso: 75 s entre vueltas/);
    assert.match(reply, /Abducción — series: 2; repeticiones: 15$/);
    assert.doesNotMatch(reply, /Remo/);
    assert.match(formatRoutineCoaching('detail', routine, 'día 2', []), /vueltas: 1; descanso: 90 s; tempo: 3010/);
});

test('expanded old schema works and absent prescriptions are never fabricated', () => {
    const old = { ...routine, payload: { slides: [{ dia: 'Día 1 — Glúteos', exercises: [{ name: 'Puente', sets: 2, reps: '12', notes: 'Sin carga' }] }] } };
    assert.match(formatRoutineCoaching('detail', old, 'día 1', []), /Puente — series: 2; repeticiones: 12; notas: Sin carga$/);
    assert.match(formatRoutineCoaching('detail', { ...routine, payload: {} }, '', []), /No pude verificar los ejercicios/);
});

test('today without reliable progress asks which session was last, not just a link or a guessed weekday', () => {
    assert.equal(routineCoachingIntent('¿Qué día entreno hoy?'), 'next');
    assert.equal(routineCoachingIntent('¿Qué me toca hoy?'), 'next');
    assert.equal(routineCoachingIntent('Explícame la rutina'), 'detail');
    assert.equal(routineCoachingIntent('Me duele la rodilla, ¿qué entreno hoy?'), null);
    const reply = formatRoutineCoaching('next', routine, '', [{ role: 'user', content: 'Terminé el día 1', timestamp: '2026-11-30' }], { routineProgress: { assignmentId: 'old', day: '1' } });
    assert.match(reply, /Cuál fue la última sesión que completaste/);
    assert.doesNotMatch(reply, /https:|siguiente del plan es/);
});

test('completed current-plan sessions progress by day, not block, and do not wrap automatically', () => {
    const progress = { routineProgress: { assignmentId: 'current', day: '1', reportedAt: '2026-12-02' } };
    assert.match(formatRoutineCoaching('next', routine, '', [], progress), /Completaste \*Día 1 — Glúteos\*\. En el plan sigue \*Día 2 — Espalda\*/);
    assert.match(formatRoutineCoaching('next', routine, '', [{ role: 'user', content: 'Terminé el día 2', timestamp: '2026-12-03' }], progress), /última sesión del ciclo/);
    const sessions = routineSessions(routine.payload);
    assert.equal(completedRoutineDay('El día 1', sessions, true), '1');
    assert.equal(completedRoutineDay('No terminé el día 1', sessions, true), undefined);
    assert.equal(completedRoutineDay('Quiero empezar el día 1', sessions, true), undefined);
    assert.equal(completedRoutineDay('Terminé el día 7', sessions, false), undefined);
});

test('shared sandbox asks, advances from the answer and grounds a rest follow-up without writing', async () => {
    const original = Module._load;
    const phone = '+51987654321';
    const profile = { phone, name: 'Cliente', status: 'active', endDate: '2099-01-01' };
    const rows = { members: [{ id: 'member', data: () => profile }], studentRoutineAssignments: [{ id: 'current', data: () => ({ studentPhone: phone, studentId: 'member', routineTitle: routine.title, createdAt: routine.createdAt, routineUrl: routine.url, payload: routine.payload, status: 'active' }) }] };
    const db = { collection(name) {
        assert.ok(rows[name], `unexpected collection: ${name}`);
        return { where(field, op, value) {
            assert.equal(op, '==');
            const docs = rows[name].filter(doc => doc.data()[field] === value);
            const query = { limit: () => query, get: async () => ({ docs, empty: !docs.length }) };
            return query;
        } };
    } };
    Module._load = function(name, ...args) {
        if (name === 'openai') return class { constructor() { this.chat = { completions: { create: () => assert.fail('unexpected LLM call') } }; } };
        if (name === 'firebase-admin') return { apps: [{}], firestore: Object.assign(() => { throw Error('raw SDK access'); }, { FieldValue: { serverTimestamp: () => 0 } }) };
        return original.call(this, name, ...args);
    };
    try {
        const ask = '¿Qué día entreno hoy?';
        const history = [];
        const trace = [];
        const first = await processMessage(db, phone, ask, { history, trace });
        assert.match(first, /Cuál fue la última sesión/);
        history.push({ role: 'user', content: ask }, { role: 'assistant', content: first });
        const completion = 'Completé el día 1, glúteos';
        const second = await processMessage(db, phone, completion, { history, trace });
        assert.equal(second, 'Completaste *Día 1 — Glúteos*. En el plan sigue *Día 2 — Espalda*.');
        assert.ok(trace.some(t => t.name === 'members.set' && t.kind === 'simulated'));
        history.push({ role: 'user', content: completion }, { role: 'assistant', content: second });
        const third = await processMessage(db, phone, '¿Y el descanso?', { history, trace });
        assert.match(third, /descanso: 90 s/);
        assert.doesNotMatch(third, /Remo|75 s/);
        const reduction = await processMessage(db, phone, '¿Puedo hacer solo dos vueltas?', { history, trace: [] });
        assert.match(reduction, /coordina el ajuste con tu entrenador.*¿Qué dificultad/);
    } finally { Module._load = original; }
});
