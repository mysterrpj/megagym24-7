// Read-through resolver: never cache assignments or stop at the first phone spelling.
export function routinePhoneFormats(value: string): string[] {
    const raw = String(value || '').trim().replace(/^whatsapp:/i, '');
    const digits = raw.replace(/\D/g, '');
    const base = digits.length === 11 && digits.startsWith('51') ? digits.slice(2) : digits;
    if (!/^9\d{8}$/.test(base)) return [];
    const grouped = `${base.slice(0, 3)} ${base.slice(3, 6)} ${base.slice(6)}`;
    const formats = [raw, base, `51${base}`, `+51${base}`, grouped, `51 ${grouped}`, `+51 ${grouped}`];
    return [...new Set(formats.flatMap(phone => [phone, `whatsapp:${phone}`]))];
}

export async function findRoutineMember(db: any, phone: string) {
    const formats = routinePhoneFormats(phone);
    if (!formats.length) return null;
    const digits = String(phone).replace(/\D/g, '');
    const base = digits.length === 11 ? digits.slice(2) : digits;
    const byId = new Map<string, any>();
    for (const [field, values] of [['phoneNormalized', [base, `51${base}`]], ['phone', formats]] as [string, string[]][]) {
        for (const value of values) {
            const snap = await db.collection('members').where(field, '==', value).get();
            for (const doc of snap.docs) byId.set(doc.id, doc);
        }
    }
    if (byId.size > 1) throw new Error('Hay más de un cliente con este teléfono. Consulta en recepción para revisar tu registro.');
    for (const doc of byId.values()) {
        const data = doc.data();
        if (data.phone && !routinePhoneFormats(data.phone).includes(base)) {
            throw new Error('El teléfono del cliente no coincide con su identidad normalizada.');
        }
    }
    return byId.size ? { empty: false, docs: [...byId.values()] } : null;
}

export function assignmentTime(value: any): number {
    if (!value) return 0;
    let time: number;
    if (typeof value.toMillis === 'function') time = value.toMillis();
    else if (typeof value.toDate === 'function') time = value.toDate().getTime();
    else if (typeof value.seconds === 'number' || typeof value._seconds === 'number') {
        time = (value.seconds ?? value._seconds) * 1000 + (value.nanoseconds ?? value._nanoseconds ?? 0) / 1e6;
    } else time = new Date(value).getTime();
    return Number.isFinite(time) ? time : 0;
}

function identityName(value: any): string {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export async function loadCurrentRoutine(db: any, phone: string, memberPhone?: string, memberId?: string, memberName?: string, includePayload = false) {
    const formats = new Set(routinePhoneFormats(phone));
    if (memberPhone) {
        const memberFormats = routinePhoneFormats(memberPhone);
        if (!memberFormats.some(format => formats.has(format))) throw new Error('Los teléfonos no pertenecen al mismo cliente.');
        for (const format of memberFormats) formats.add(format);
    }
    const byId = new Map<string, any>();
    const checkedOwners = new Map<string, boolean>();
    const belongsToMember = async (studentId: string): Promise<boolean> => {
        if (!memberId || !studentId || studentId === memberId) return true;
        if (checkedOwners.has(studentId)) return checkedOwners.get(studentId)!;
        // The routine editor also selects clients/students from legacy collections.
        // A different members ID is another owner; an external alias needs BOTH the
        // canonical name and phone to agree, not merely a shared/recycled phone.
        const otherMember = await db.collection('members').doc(studentId).get();
        let allowed = false;
        if (!otherMember.exists && identityName(memberName)) {
            const aliases = await Promise.all(['clientes', 'clients', 'students', 'alumnas'].map(collection =>
                db.collection(collection).doc(studentId).get()));
            const existing = aliases.filter(alias => alias.exists);
            allowed = existing.length > 0 && existing.every(alias => {
                const data = alias.data();
                const aliasName = data.name ?? data.fullName ?? data.nombre ?? data.displayName;
                const aliasPhone = data.phone ?? data.telefono ?? data.whatsapp ?? data.celular;
                return identityName(aliasName) === identityName(memberName)
                    && routinePhoneFormats(aliasPhone).some(format => formats.has(format));
            });
        }
        checkedOwners.set(studentId, allowed);
        return allowed;
    };
    // Same canonical studentId as the dashboard, with phone fallback for legacy data.
    // Single-field queries avoid a composite index; merge all spellings before sorting.
    const queries = [...formats].map(format => ['studentPhone', format]);
    if (memberId) queries.push(['studentId', memberId]);
    const snapshots = await Promise.all(queries.map(([field, value]) =>
        db.collection('studentRoutineAssignments').where(field, '==', value).get()));
    for (const snap of snapshots) {
        for (const doc of snap.docs) {
            const data = doc.data();
            if (data.status !== 'active' || typeof data.routineUrl !== 'string' || !data.routineUrl.trim()) continue;
            if (!await belongsToMember(data.studentId)) continue;
            byId.set(doc.id, {
                assignmentId: doc.id, title: data.routineTitle, url: data.routineUrl.trim(),
                createdAt: data.createdAt, status: data.status,
                ...(includePayload ? { payload: data.payload ?? null } : {})
            });
        }
    }
    return [...byId.values()].sort((a, b) =>
        assignmentTime(b.createdAt) - assignmentTime(a.createdAt) || a.assignmentId.localeCompare(b.assignmentId)
    )[0] || null;
}

export function formatCurrentRoutineReply(result: any): string {
    const routine = result?.found && result.routines?.[0];
    if (routine?.url) return `💪 Tu rutina vigente es *${String(routine.title || 'Rutina personalizada').trim()}*.\n\nMírala aquí 👇\n${routine.url}`;
    if (result?.message) return result.message;
    return 'No pude consultar tu rutina vigente en este momento. Inténtalo de nuevo en un instante, por favor.';
}

export function requestsRoutineLink(text: string): boolean {
    const normalized = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    // Training reports and safety/technique questions must retain their coaching flow.
    if (/\b(duele|dolor|lesion|molestia|termine|entrene|cumpli|hice|progreso|tecnica|explica\w*)\b/.test(normalized)) return false;
    if (!/\brutinas?\b/.test(normalized)) return false;
    return /\b(ver|quiero|envia\w*|manda\w*|pasa\w*|comparte\w*|dame|link|enlace|cual|actual\w*|vigente|nueva|mes|asignad\w*|toca)\b/.test(normalized)
        || /^(mi |la )?rutina[?.!\s]*$/.test(normalized.trim());
}

export function mentionsRoutine(text: string): boolean {
    return /\b(rutinas?|ejercicios?|plan de entrenamiento)\b/i.test(String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
}
