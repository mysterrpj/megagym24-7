const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { loadCurrentRoutine, findRoutineMember, assignmentTime, routinePhoneFormats, formatCurrentRoutineReply, requestsRoutineLink } = require('../lib/bot/currentRoutine');
const { executeTool, processMessage } = require('../lib/bot/messageProcessor');
const OLD = 'https://rutinas-robert.web.app/?id=GU92GPNJ';
const NEW = 'https://rutinas-robert.web.app/?id=JJ59NYVP';
const phone = '+51951296572';
const member = { id: 'robert', phone: '951296572', phoneNormalized: '951296572', name: 'Robert Pichihua Julca', status: 'active', endDate: '2099-12-31' };
const old = { id: 'old', studentPhone: phone, routineTitle: 'Mes 5', routineUrl: OLD, status: 'active', createdAt: '2026-11-01' };
const current = { id: 'current', studentPhone: '951296572', routineTitle: 'Mes 6', routineUrl: NEW, status: 'active', createdAt: { seconds: Date.parse('2026-12-01') / 1000 } };
function fakeDb(assignments = [old, current], members = [member], aliases = {}) {
    const reads = [];
    return { reads, collection(name) {
        assert.ok(['members', 'studentRoutineAssignments', 'clientes', 'clients', 'students', 'alumnas'].includes(name), `Unexpected collection ${name}`);
        return { doc(id) { return { async get() {
            reads.push({ name, field: 'id', value: id });
            const data = (name === 'members' ? members : aliases[name] || []).find(row => row.id === id);
            return { exists: !!data, data: () => data };
        } }; }, where(field, op, value) {
            assert.equal(op, '==');
            return { async get() {
                reads.push({ name, field, value });
                const rows = (name === 'members' ? members : assignments).filter(x => x[field] === value);
                return { empty: !rows.length, docs: rows.map(x => ({ id: x.id, data: () => x })) };
            } };
        } };
    } };
}
async function withAdmin(db, fn, chat) {
    const original = Module._load;
    Module._load = function(name, ...args) {
        if (name === 'firebase-admin') return { apps: [{}], firestore: Object.assign(() => db, { FieldValue: { serverTimestamp: () => 'FAKE_TIME' } }) };
        if (name === 'openai' && chat) return class { constructor() { this.chat = { completions: { create: chat } }; } };
        if (['openai', 'twilio'].includes(name)) throw new Error('External API forbidden in routine tests');
        return original.call(this, name, ...args);
    };
    try { return await fn(); } finally { Module._load = original; }
}
test('Robert: newest active assignment wins across ALL phone spellings, independent of order', async () => {
    for (const input of [phone, '951296572', 'whatsapp:+51951296572', '+51 951 296 572']) {
        for (const rows of [[old, current], [current, old]]) {
            const result = await loadCurrentRoutine(fakeDb(rows), input);
            assert.equal(result.url, NEW);
            assert.equal(result.title, 'Mes 6');
        }
    }
});
test('strict active status and nonempty URL; ignores later inactive and missing URL', async () => {
    const rows = [old, current, { ...current, id: 'inactive', status: 'inactive', createdAt: '2099-01-01' }, { ...current, id: 'empty', routineUrl: ' ', createdAt: '2099-01-02' }];
    assert.equal((await loadCurrentRoutine(fakeDb(rows), phone)).assignmentId, 'current');
    assert.equal(await loadCurrentRoutine(fakeDb([{ ...old, status: 'archived' }]), phone), null);
});
test('timestamps support Firestore, REST, Date and ISO; invalid dates are deterministic', async () => {
    const ms = Date.parse('2026-12-01');
    for (const value of [{ toMillis: () => ms }, { toDate: () => new Date(ms) }, { seconds: ms / 1000 }, { _seconds: ms / 1000 }, new Date(ms), '2026-12-01']) assert.equal(assignmentTime(value), ms);
    for (const value of [null, '', 'bad-date', {}]) assert.equal(assignmentTime(value), 0);
    const a = { ...old, id: 'a', createdAt: 'bad-date' };
    const b = { ...current, id: 'b', createdAt: null };
    assert.equal((await loadCurrentRoutine(fakeDb([b, a]), phone)).assignmentId, 'a');
});
test('identity resolves normalized/local/WhatsApp and refuses ambiguous clients', async () => {
    assert.equal((await findRoutineMember(fakeDb(), 'whatsapp:+51951296572')).docs[0].id, 'robert');
    await assert.rejects(findRoutineMember(fakeDb([], [member, { ...member, id: 'duplicate' }]), phone), /más de un cliente/);
    assert.equal(await findRoutineMember(fakeDb(), '123'), null);
    assert.deepEqual(routinePhoneFormats(''), []);
});
test('no cache: a new assignment is used immediately on next read', async () => {
    const rows = [old];
    const db = fakeDb(rows);
    assert.equal((await loadCurrentRoutine(db, phone)).url, OLD);
    rows.push(current);
    assert.equal((await loadCurrentRoutine(db, phone)).url, NEW);
});
test('actual tool and WhatsApp routine route use fresh title/link without LLM, history, writes or sends', async () => {
    const db = fakeDb();
    await withAdmin(db, async () => {
        const result = await executeTool('get_student_routine', { phone });
        assert.equal(result.count, 1);
        assert.equal(result.routines[0].url, NEW);
        for (const text of ['Quiero ver mi rutina', 'Mi nueva rutina', 'Mi rutina sigue mostrando mes 5']) {
            const reply = await processMessage(db, phone, text);
            assert.ok(reply.includes('Mes 6') && reply.includes(NEW));
            assert.ok(!reply.includes(OLD));
        }
    });
});
test('expired membership, missing assignment/member and read failure never reuse a URL', async () => {
    for (const db of [fakeDb([old], [{ ...member, endDate: '2000-01-01' }]), fakeDb([]), fakeDb([], [])]) {
        await withAdmin(db, async () => {
            const reply = await processMessage(db, phone, 'Quiero ver mi rutina');
            assert.ok(!reply.includes('https://'));
        });
    }
    const result = formatCurrentRoutineReply({ error: 'Firestore unavailable' });
    assert.ok(!result.includes('https://'));
    assert.match(result, /No pude consultar/);
});
test('canonical studentId finds phone-less assignments and excludes another owner', async () => {
    const owned = { ...current, studentPhone: undefined, studentId: member.id };
    const other = { ...current, id: 'other', studentId: 'someone-else', createdAt: '2099-01-01' };
    const db = fakeDb([old, owned, other]);
    assert.equal((await loadCurrentRoutine(db, phone, member.phone, member.id)).assignmentId, current.id);
    await assert.rejects(loadCurrentRoutine(db, phone, '987654321', member.id), /mismo cliente/);
    await assert.rejects(findRoutineMember(fakeDb([], [{ ...member, phone: '987654321' }]), phone), /no coincide/);
});
test('external student IDs require verified canonical name and phone, never just shared phone', async () => {
    const assigned = { ...current, studentId: 'legacy-robert' };
    const alias = { id: 'legacy-robert', nombre: member.name, telefono: member.phone };
    const resolve = aliases => loadCurrentRoutine(fakeDb([old, assigned], [member], aliases), phone, member.phone, member.id, member.name);
    assert.equal((await resolve({ clientes: [alias] })).url, NEW);
    assert.equal((await resolve({ clientes: [{ ...alias, nombre: 'Otra alumna' }] })).url, OLD);
    assert.equal((await resolve({ clientes: [{ ...alias, telefono: '987654321' }] })).url, OLD);
    assert.equal((await resolve({})).url, OLD);
    assert.equal((await loadCurrentRoutine(fakeDb([old, assigned], [member, { ...member, id: alias.id }], { clientes: [alias] }), phone, member.phone, member.id, member.name)).url, OLD);
});
test('coaching and pain are not intercepted as routine link requests', () => {
    for (const text of ['Terminé mi rutina de pierna', 'Me duele fuerte la rodilla haciendo ejercicios', 'Explícame la técnica de mi rutina', '¿Qué incluye el plan de entrenamiento?']) assert.equal(requestsRoutineLink(text), false);
});
function conversationalDb(history = []) {
    const db = fakeDb();
    const collection = db.collection.bind(db);
    db.memoryWrites = [];
    db.collection = name => {
        if (name === 'messages') {
            const chain = { where: () => chain, orderBy: () => chain, limitToLast: () => chain, get: async () => ({ empty: !history.length, docs: history.map(content => ({ data: () => ({ direction: 'outbound', content }) })) }) };
            return chain;
        }
        const base = collection(name);
        return { where: (...args) => {
            const query = base.where(...args);
            return { limit: () => ({ get: () => wrapGet(query) }), get: () => wrapGet(query) };
        } };
    };
    async function wrapGet(query) {
        const snap = await query.get();
        for (const doc of snap.docs) doc.ref = { set: async payload => db.memoryWrites.push(payload) };
        return snap;
    }
    return db;
}
test('coaching retains safety answer, updates mock memory and receives current context instead of old link', async () => {
    const db = conversationalDb([`Tienes Mes 5: ${OLD}`]);
    let prompt;
    const answer = 'Si hay dolor fuerte durante los ejercicios, detente y consulta al entrenador presencial.';
    await withAdmin(db, async () => {
        assert.equal(await processMessage(db, phone, 'Me dolio la rodilla haciendo mi rutina'), answer);
    }, async request => { prompt = JSON.stringify(request.messages); return { choices: [{ message: { content: answer } }] }; });
    assert.ok(db.memoryWrites.some(x => x.trainingProfile?.molestiaEntrenando));
    assert.ok(prompt.includes(NEW));
    assert.ok(!prompt.includes(OLD));
});
test('model trying to repeat old URL is replaced with freshly resolved title and URL', async () => {
    const db = conversationalDb([`Mes 5: ${OLD}`]);
    await withAdmin(db, async () => {
        const reply = await processMessage(db, phone, 'Pásamela de nuevo');
        assert.ok(reply.includes(NEW) && reply.includes('Mes 6') && !reply.includes(OLD));
    }, async () => ({ choices: [{ message: { content: OLD } }] }));
});
test('model-supplied private tool phone cannot change sender identity', async () => {
    const db = conversationalDb();
    await withAdmin(db, async () => {
        const reply = await processMessage(db, phone, 'Pásamela');
        assert.ok(reply.includes(NEW));
        assert.ok(!db.reads.some(r => r.value === '987654321'));
    }, async () => ({ choices: [{ message: { tool_calls: [{ id: 'call-1', function: { name: 'get_student_routine', arguments: JSON.stringify({ phone: '987654321' }) } }] } }] }));
});
test('real resolver read failure is caught without publishing a historical URL', async () => {
    const db = { collection() { throw new Error('Simulated Firestore read failure'); } };
    await withAdmin(db, async () => {
        const reply = await processMessage(db, phone, 'Quiero mi rutina');
        assert.match(reply, /No pude consultar/);
        assert.ok(!reply.includes('https://'));
    });
});
test('seven synthetic students resolve independently through the real tool and WhatsApp route (not production verification)', async () => {
    const students = Array.from({ length: 7 }, (_, i) => ({ ...member, id: `student-${i}`, name: `Alumna sintética ${i}`, phone: `98765432${i}`, phoneNormalized: `98765432${i}` }));
    const assignments = students.flatMap((student, i) => [
        { ...old, id: `old-${i}`, studentId: student.id, studentPhone: `+51${student.phone}` },
        { ...current, id: `new-${i}`, studentId: student.id, studentPhone: `whatsapp:${student.phone}`, routineTitle: `Nueva ${i}`, routineUrl: `https://rutinas-robert.web.app/?id=TEST${i}` }
    ]);
    const db = fakeDb(assignments, students);
    await withAdmin(db, async () => {
        for (let i = 0; i < students.length; i++) {
            const sender = `whatsapp:+51${students[i].phone}`;
            const result = await executeTool('get_student_routine', { phone: sender });
            assert.equal(result.routines[0].assignmentId, `new-${i}`);
            const reply = await processMessage(db, sender, 'Quiero ver mi rutina vigente');
            assert.ok(reply.includes(`Nueva ${i}`));
            assert.ok(reply.includes(`?id=TEST${i}`));
            for (let other = 0; other < students.length; other++) {
                if (other !== i) assert.ok(!reply.includes(`?id=TEST${other}`));
            }
        }
    });
});
