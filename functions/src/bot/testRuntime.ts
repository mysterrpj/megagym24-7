export type TestTrace = { name: string; kind: 'read' | 'simulated' | 'blocked'; reason?: string; fieldPaths?: string[] };

// Use schema-defined names only; never copy payload values or arbitrary field keys.
const memoryPaths: Record<string, readonly string[]> = {
    trainingProfile: ['objetivo', 'nivel', 'diasSemana', 'limitaciones', 'horarioHabitual', 'preferenciaClases', 'constancia',
        'estadoMotivacional', 'ultimaRutinaReportada', 'adherenciaEntrenamiento', 'riesgoAbandono', 'ejercicioDificil',
        'progresoReportado', 'molestiaEntrenando', 'adherenciaNutricional', 'dificultadNutricional', 'comidaProblematica',
        'patronRecaida', 'preferenciasAlimentarias', 'lastProfileUpdateAt', 'routineProgress'],
    assistantMemory: ['ultimaInteraccionClave', 'ultimaInteraccionTexto', 'updatedAt', 'renewalIntent', 'renewalIntentText',
        'renewalIntentAt', 'renewalFollowupSentAt'],
};
function describeMemberSet(payload: any) {
    const has = (value: any, key: string) => value != null && Object.prototype.hasOwnProperty.call(value, key);
    const fieldPaths = Object.entries(memoryPaths).flatMap(([parent, children]) => children
        .filter(child => has(payload?.[parent], child)).map(child => `${parent}.${child}`));
    const reason = has(payload?.assistantMemory, 'renewalIntent') ? 'Intención de renovación diferida.'
        : has(payload, 'trainingProfile') && has(payload, 'assistantMemory') ? 'Señales de perfil e interacción relevante detectadas en el mensaje.'
        : has(payload, 'trainingProfile') ? 'Señales de perfil detectadas en el mensaje.'
        : has(payload, 'assistantMemory') ? 'Interacción relevante detectada en el mensaje.'
        : 'Escritura del miembro interceptada en modo de prueba.';
    return { fieldPaths, reason };
}
export type TestTurn = { role: 'user' | 'assistant'; content: string };
export type TestRuntime = { history: TestTurn[]; trace: TestTrace[] };

const collections = new Set(['members', 'directYapeRequests', 'memberships', 'classes', 'bookings', 'accessLogs', 'studentRoutineAssignments', 'clientes', 'clients', 'students', 'alumnas']);
const simulatedWrites: Record<string, string[]> = {
    members: ['add', 'update', 'set'], accessLogs: ['add'], classes: ['update'], bookings: ['set'],
};

// Explicit facade, not a proxy that falls through to Admin SDK methods. Raw refs,
// queries, snapshots and transactions never escape it.
export function testFirestore(raw: any, trace: TestTrace[]) {
    function record(name: string, kind: TestTrace['kind']) {
        if (kind !== 'read' || !trace.some(event => event.name === name && event.kind === kind)) trace.push({ name, kind });
    }
    function mutation(collection: string, method: string, payload?: unknown) {
        if (!simulatedWrites[collection]?.includes(method)) {
            record(`${collection}.${method}`, 'blocked');
            throw new Error('Acción no admitida en modo de prueba.');
        }
        if (collection === 'members' && method === 'set') {
            trace.push({ name: 'members.set', kind: 'simulated', ...describeMemberSet(payload) });
        } else if (collection === 'members' && method === 'update') {
            const { fieldPaths } = describeMemberSet(payload);
            for (const key of memoryPaths.trainingProfile) {
                const path = `trainingProfile.${key}`;
                if (Object.prototype.hasOwnProperty.call(payload ?? {}, path) && !fieldPaths.includes(path)) fieldPaths.push(path);
            }
            if (Object.prototype.hasOwnProperty.call(payload ?? {}, 'profileStep')) fieldPaths.push('profileStep');
            trace.push({ name: 'members.update', kind: 'simulated', fieldPaths,
                reason: 'El bot solicitó actualizar el perfil del cliente.' });
        } else record(`${collection}.${method}`, 'simulated');
        return { id: 'simulado' };
    }
    function snapshot(doc: any, collection: string) {
        return { id: doc.id, exists: doc.exists, data: () => doc.data(), ref: reference(collection, doc.id) };
    }
    function reference(collection: string, id?: string) {
        return {
            get: async () => {
                if (!id) throw new Error('Falta ID de documento.');
                record(collection, 'read');
                return snapshot(await raw.collection(collection).doc(id).get(), collection);
            },
            set: async (payload: unknown) => mutation(collection, 'set', payload),
            update: async (payload: unknown) => mutation(collection, 'update', payload),
        };
    }
    function query(collection: string, source: any): any {
        return {
            where: (...args: any[]) => query(collection, source.where(...args)),
            orderBy: (...args: any[]) => query(collection, source.orderBy(...args)),
            limit: (n: number) => query(collection, source.limit(n)),
            get: async () => {
                record(collection, 'read');
                const result = await source.get();
                return { empty: result.empty, size: result.size, docs: result.docs.map((doc: any) => snapshot(doc, collection)) };
            },
        };
    }
    return {
        noteInformationalMemorySkip() {
            trace.push({ name: 'Memoria automática', kind: 'read', reason: 'Consulta informativa: no se guardaron cambios en el perfil ni en la memoria.' });
        },
        collection(name: string) {
            if (!collections.has(name)) {
                record(name, 'blocked');
                throw new Error('Colección no admitida en modo de prueba.');
            }
            return { ...query(name, raw.collection(name)), doc: (id?: string) => reference(name, id), add: async () => mutation(name, 'add') };
        },
        runTransaction: (run: (transaction: any) => Promise<any>) => run({
            get: (ref: any) => ref.get(),
            set: (ref: any) => ref.set(),
            update: (ref: any) => ref.update(),
        }),
    };
}

export function displayTestReply(reply: string, trace: TestTrace[]): string {
    if (!trace.some(item => item.kind === 'simulated')) return reply;
    return `🧪 SIMULACIÓN — no se realizó ninguna acción real.\n\n${reply}`;
}
