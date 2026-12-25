import { assignmentTime } from './currentRoutine';

export type RoutineTurn = { role: string; content: string; timestamp?: unknown };
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const plain = (value: string) => normalize(value).replace(/[^a-z0-9]+/g, ' ').trim();
const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '';
const dayNumber = (value: string) => normalize(value).match(/\b(?:dia|sesion)\s*(\d+)\b/)?.[1];
const completed = /\b(?:termine|complete|acabe|hice|entrene|cumpli|finalice)\b/;
const negative = /\b(?:no|sin|casi|parcialmente|pendiente|falt[ao]\w*|todavia|aun)\b/;
const pain = /\b(?:duele|dolio|dolor|lesion|lesione|molestia|molesta|mareo)\b/;
const clarify = '¿Cuál fue la última sesión que completaste de esta rutina?';

export function asksToReduceRoutine(message: string) {
    const value = normalize(message);
    return /\b(?:vueltas|rondas|series)\b/.test(value) && (
        /\b(?:reduc\w*|bajar|disminu\w*|quitar|recortar|menos|solo|omitir)\b/.test(value) ||
        /\b(?:puedo|podria|estaria bien|esta bien|y si)\b[^.!?]*\b(?:una|dos|tres|cuatro|\d+)\s+(?:vueltas|rondas|series)\b/.test(value)
    );
}

function requestedMetrics(message: string) {
    const value = normalize(message);
    return [
        /\b(?:vueltas?|rondas?)\b/.test(value) ? 'vueltas' : '',
        /\bdescans\w*\b/.test(value) ? 'descanso' : '',
        /\brepeticiones\b/.test(value) ? 'repeticiones' : '',
        /\bseries\b(?!\s+gigantes)/.test(value) ? 'series' : '',
    ].filter(Boolean);
}

export function routineCoachingIntent(message: string): 'next' | 'detail' | null {
    const value = normalize(message);
    if (pain.test(value)) return null;
    if (requestedMetrics(message).length && /\b(?:cuant[oa]s?|que|cual|dime|indica\w*|confirma\w*)\b/.test(value)) return 'detail';
    if (/\b(?:que|cual)\b[^.!?]{0,75}\b(?:entreno|entrenar|toca|hago|sigue)\b/.test(value) && /\b(?:hoy|dia|sesion|rutina|entreno)\b/.test(value)
        || /\b(?:siguiente|proxim[ao]) (?:dia|sesion|entreno)\b/.test(value)) return 'next';
    if (/\b(?:vueltas|descanso\w*|repeticiones|series|ejercicios|bloques|explica\w*|detall\w*)\b/.test(value)
        && /\b(?:rutina|dia\s*\d+|sesion\s*\d+|bloque|cuant[oa]s?|cuales)\b/.test(value)) return 'detail';
    if (dayNumber(value) && /\b(?:ver|que|cual|muestra\w*|dime)\b/.test(value)) return 'detail';
    return null;
}

export function routineDetailFollowup(message: string, turns: RoutineTurn[]): string | undefined {
    const value = normalize(message);
    if (pain.test(value) || !/^(?:[¿? ]*y\s+)?[¿? ]*(?:el |las |los |cuantas? |cuantos? |cuanto )?(?:descanso\w*|vueltas|series|repeticiones)\b/.test(value)) return undefined;
    const last = turns[turns.length - 1];
    if (last?.role !== 'assistant') return undefined;
    const next = last.content.match(/sigue \*([^*]+)\*/i)?.[1];
    if (next && dayNumber(next)) return `${message} ${next}`;
    const headings = [...last.content.matchAll(/^\*([^*]+)\*$/gm)].map(match => match[1]).filter(heading => dayNumber(heading));
    return headings.length === 1 ? `${message} ${headings[0]}` : undefined;
}

export function isRoutineClarification(turn?: RoutineTurn) {
    return turn?.role === 'assistant' && turn.content.includes(clarify);
}

export function reportsRoutineCompletion(message: string) {
    const value = normalize(message);
    return completed.test(value) && !negative.test(value) && !pain.test(value) && Boolean(dayNumber(value));
}

export function routineSessions(payload: any) {
    // Rutinas compressWorkout writes s[].{t,b,d,e}, including per-exercise rd/rs.
    const packed = Array.isArray(payload?.s);
    const slides = packed ? payload.s : payload?.slides;
    if (!Array.isArray(slides)) return [];
    const groups = new Map<string, { title: string; number?: string; blocks: string[] }>();
    slides.forEach((slide: any, index: number) => {
        const heading = text(packed ? slide?.t : slide?.title);
        const day = text(packed ? slide?.d : slide?.dia);
        const block = text(packed ? slide?.b : slide?.block);
        const number = dayNumber(day || heading);
        const namedDay = day || (number ? heading.match(/^\s*[^—:]+/)?.[0] : undefined);
        const key = number ? `day-${number}` : day ? plain(day) : `block-${index}`;
        const exercises = packed ? slide?.e : slide?.exercises;
        if (!Array.isArray(exercises)) return;
        const lines = exercises.flatMap(ex => {
            const name = text(packed ? ex?.n : ex?.name);
            if (!name) return [];
            const fields = [
                ['series', packed ? ex.s : ex.sets], ['repeticiones', packed ? ex.r : ex.reps],
                ['vueltas', packed ? ex.rd : ex.rounds], ['descanso', packed ? ex.rs : ex.rest],
                ['tempo', packed ? ex.tp : ex.tempo], ['RIR', packed ? ex.ri : ex.rir],
                ['notas', packed ? ex.nt : ex.notes],
            ].flatMap(([label, value]) => text(value) ? [`${label}: ${text(value)}`] : []);
            return [`• ${name}${fields.length ? ` — ${fields.join('; ')}` : ''}`];
        });
        if (!lines.length) return;
        if (!groups.has(key)) groups.set(key, { title: namedDay || heading || 'Bloque de la rutina', number, blocks: [] });
        groups.get(key)!.blocks.push([[block, heading].filter((item, i, all) => item && item !== namedDay && all.indexOf(item) === i).join(' · '), ...lines].filter(Boolean).join('\n'));
    });
    return [...groups.values()];
}

type Session = ReturnType<typeof routineSessions>[number];
function matchSession(message: string, sessions: Session[]) {
    const value = plain(message);
    const explicit = dayNumber(value);
    if (explicit) return sessions.findIndex(session => session.number === explicit);
    const matches = sessions.map((session, index) => ({ label: plain(session.title).replace(/^(dia|sesion) \d+ ?/, ''), index }))
        .filter(({ label }) => label.length >= 4 && ` ${value} `.includes(` ${label} `));
    return matches.length === 1 ? matches[0].index : -1;
}

export function lastRoutineCompletion(routine: any, sessions: Session[], turns: RoutineTurn[], profile?: any, sandbox = false) {
    const progress = profile?.routineProgress;
    let index = progress?.assignmentId === routine.assignmentId && typeof progress?.day === 'string'
        ? matchSession(`Día ${progress.day}`, sessions) : -1;
    const assignmentDate = assignmentTime(routine.createdAt);
    const savedDate = assignmentTime(progress?.reportedAt);
    for (let i = 0; i < turns.length; i++) {
        const turn = turns[i];
        if (turn.role !== 'user') continue;
        const stamp = assignmentTime(turn.timestamp);
        if (stamp ? stamp < Math.max(assignmentDate, savedDate) : !sandbox) continue;
        const day = completedRoutineDay(turn.content, sessions, isRoutineClarification(turns[i - 1]));
        if (day) index = sessions.findIndex(session => session.number === day);
    }
    return index;
}

export function completedRoutineDay(message: string, sessions: Session[], afterClarification: boolean) {
    const value = normalize(message);
    if (negative.test(value) || pain.test(value) || /[?¿]/.test(value)) return undefined;
    const index = matchSession(message, sessions);
    const session = sessions[index];
    if (!session) return undefined;
    // A clarification reply may be a bare session label, not a plan or a request such as “quiero hacer el día 1”.
    const label = plain(message).replace(/^(el|la) /, '');
    const named = plain(session.title);
    const shortAnswer = label === named || label === named.replace(/^(dia|sesion) \d+ /, '')
        || (session.number && (label === `dia ${session.number}` || label === `sesion ${session.number}`));
    return completed.test(value) || (afterClarification && shortAnswer) ? session.number : undefined;
}

export function formatRoutineCoaching(intent: 'next' | 'detail', routine: any, message: string, turns: RoutineTurn[], profile?: any, sandbox = false) {
    const sessions = routineSessions(routine.payload);
    const title = text(routine.title) || 'Rutina vigente';
    if (!sessions.length) return `No pude verificar los ejercicios de *${title}* en la asignación. No voy a inventar vueltas ni descansos. Puedes revisar el plan aquí: ${routine.url}`;
    const show = (session: Session) => `*${session.title}*\n${session.blocks.join('\n\n')}`;
    if (intent === 'detail') {
        const index = matchSession(message, sessions);
        if (index < 0 && dayNumber(message)) return `Ese día no figura en *${title}*. Días disponibles: ${sessions.map(day => day.title).join(', ')}.`;
        const metrics = requestedMetrics(message);
        if (metrics.length) {
            const selected = index >= 0 ? [sessions[index]] : sessions;
            const values = metrics.map(metric => {
                const bySession = selected.map(session => {
                    const values = new Set<string>();
                    for (const block of session.blocks) for (const line of block.split('\n')) {
                        if (!line.startsWith('• ')) continue;
                        const match = line.match(new RegExp(`(?: — |; )${metric}: ([^;]+)`));
                        if (match) values.add(match[1]);
                    }
                    return { label: session.title, values: [...values] };
                });
                const all = [...new Set(bySession.flatMap(day => day.values))];
                if (!all.length) return `No figura ${metric === 'descanso' ? 'el descanso' : `el número de ${metric}`} en el plan.`;
                if (all.length === 1 && bySession.every(day => day.values.length)) return `${metric}: ${all[0]}.`;
                if (index < 0) return `${metric}: varía según la sesión; dime qué día o bloque quieres consultar.`;
                return `${metric}: ${all.slice(0, 4).join(' / ')}${all.length > 4 ? ' (hay otros valores según el bloque)' : ''}.`;
            });
            return [index >= 0 ? `*${sessions[index].title}*` : '', ...values].filter(Boolean).join('\n');
        }
        if (index >= 0) return show(sessions[index]);
        return `¿Qué día de *${title}* quieres revisar?`;
    }
    const progression = sessions.filter(session => session.number);
    const index = lastRoutineCompletion(routine, progression, turns, profile, sandbox);
    if (index < 0) return `Tengo tu rutina vigente: *${title}*. ${clarify}${progression.length ? ` Días del plan: ${progression.map(day => day.title).join(', ')}.` : ''}`;
    const next = progression[index + 1];
    return next ? `Completaste *${progression[index].title}*. En el plan sigue *${next.title}*.`
        : `*${progression[index].title}* es la última sesión del ciclo de *${title}*. ¿Ya empezaste otra vuelta del plan o te indicaron un día de descanso?`;
}
