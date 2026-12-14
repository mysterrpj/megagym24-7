// READ ONLY: no webhook, AI, sender or Firestore mutation is invoked.
// Auth: ADC, or GOOGLE_OAUTH_ACCESS_TOKEN in the environment (never printed).
// Usage: node scripts/audit-current-routines.cjs --group=GROUP_ID
// Alternatively pass seven exact member names.
const admin = require('../functions/node_modules/firebase-admin');
const Module = require('node:module');
const { createReadOnlyDb } = require('./firestore-readonly-rest.cjs');
const { loadCurrentRoutine, findRoutineMember, routinePhoneFormats } = require('../functions/lib/bot/currentRoutine');
const { deriveMembershipLifecycleStatus } = require('../functions/lib/reminderPolicy');
const args = process.argv.slice(2);
const group = args.find(arg => arg.startsWith('--group='))?.slice(8);
const names = args.filter(arg => !arg.startsWith('--group='));
if (args.some(arg => arg.startsWith('--') && !arg.startsWith('--group='))) throw new Error('Unknown option');
const normalize = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
let db;
if (process.env.GOOGLE_OAUTH_ACCESS_TOKEN) db = createReadOnlyDb('fit-ia-megagym', process.env.GOOGLE_OAUTH_ACCESS_TOKEN);
else { admin.initializeApp({ projectId: 'fit-ia-megagym' }); db = admin.firestore(); }
async function main() {
    const snap = await db.collection('members').get();
    if (group) {
        const batch = await db.collection('studentRoutineAssignments').where('replacementGroupId', '==', group).get();
        const active = batch.docs.map(d => d.data()).filter(d => d.status === 'active');
        const unique = [...new Set(active.map(d => d.studentId))];
        if (unique.length !== 7 || active.length !== 7) throw new Error('Expected exactly seven active assignments for seven students in the specified replacement group');
        names.push(...active.map(d => d.studentName));
    }
    const requested = ['Robert Pichihua Julca', ...names];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const results = [];
    const originalLoad = Module._load;
    // The actual tool and direct WhatsApp routine route use the read-only adapter.
    // Any attempt to use OpenAI/Twilio is rejected, not silently mocked as success.
    Module._load = function(name, ...rest) {
        if (name === 'firebase-admin') return { apps: [{}], firestore: () => db };
        if (['openai', 'twilio'].includes(name)) throw new Error('External sends/model calls forbidden during read-only audit');
        return originalLoad.call(this, name, ...rest);
    };
    try {
        const { executeTool, processMessage } = require('../functions/lib/bot/messageProcessor');
        for (const name of requested) {
            const matches = snap.docs.filter(d => normalize(d.data().name) === normalize(name));
            if (matches.length !== 1) { results.push({ name, error: `${matches.length} clientes coinciden con el nombre` }); continue; }
            const member = matches[0].data();
            const identity = await findRoutineMember(db, member.phone);
            if (!identity || identity.docs[0].id !== matches[0].id) throw new Error(`No se pudo confirmar identidad: ${name}`);
            const current = await loadCurrentRoutine(db, member.phone, member.phone, matches[0].id, member.name);
            const sender = 'whatsapp:' + [...routinePhoneFormats(member.phone)].find(p => /^\+51\d{9}$/.test(p));
            const tool = await executeTool('get_student_routine', { phone: sender });
            const reply = await processMessage(db, sender, 'Quiero ver mi rutina vigente');
            const ownRows = await db.collection('studentRoutineAssignments').where('studentId', '==', matches[0].id).get();
            const activeCount = ownRows.docs.filter(d => d.data().status === 'active').length;
            const lifecycle = deriveMembershipLifecycleStatus(member, today);
            results.push({ name, memberId: matches[0].id, membership: lifecycle,
                assignmentId: current?.assignmentId || null, title: current?.title || null, url: current?.url || null,
                activeAssignmentsByStudentId: activeCount,
                assignments: ownRows.docs.map(d => { const data = d.data(); return { id: d.id, status: data.status, title: data.routineTitle, url: data.routineUrl, createdAt: data.createdAt }; }),
                expectedUrlMatches: current?.url === 'https://rutinas-robert.web.app/?id=JJ59NYVP',
                toolFound: tool.found, toolReason: tool.reason || null,
                routeUsesCurrentAssignment: tool.found ? reply.includes(current.url) && reply.includes(current.title) : !reply.includes('https://'),
                reply });
        }
    } finally { Module._load = originalLoad; }
    const success = new Set(names.map(normalize)).size === 7 && results.length === 8 && results.every(r => !r.error && r.assignmentId && r.expectedUrlMatches && r.activeAssignmentsByStudentId === 1 && r.routeUsesCurrentAssignment);
    console.log(JSON.stringify({ project: 'fit-ia-megagym', readOnly: true, checkedAt: new Date().toISOString(), replacementGroupId: group || null, readRequests: db.readRequests, sevenStudentsVerified: success, results }, null, 2));
    if (!success) process.exitCode = 1;
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
