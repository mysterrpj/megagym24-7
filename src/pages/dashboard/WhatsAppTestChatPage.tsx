import { useRef, useState, type FormEvent } from 'react';
import { httpsCallable } from 'firebase/functions';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useMembers } from '@/hooks/useFirestore';
import { functions } from '@/lib/firebase';

interface ChatMessage {
    role: 'user' | 'assistant';
    content: string;
}

interface TraceEntry {
    name: string;
    kind: 'read' | 'simulated' | 'blocked';
    reason?: string;
    fieldPaths?: string[];
}

interface ChatRequest {
    memberId: string;
    message: string;
    history: ChatMessage[];
}

interface ChatResponse {
    reply: string;
    trace: TraceEntry[];
}

const traceLabels: Record<TraceEntry['kind'], string> = {
    read: 'Lectura',
    simulated: 'Simulada',
    blocked: 'Bloqueada',
};

const sendTestMessage = httpsCallable<ChatRequest, ChatResponse>(functions, 'adminWhatsAppTestChat', { timeout: 125000 });

export function WhatsAppTestChatPage() {
    const { members, loading, error } = useMembers();
    const [memberId, setMemberId] = useState('');
    const [revision, setRevision] = useState(0);
    const selectedMember = members.find(member => member.id === memberId);

    return (
        <div className="mx-auto max-w-3xl space-y-5">
            <header>
                <h1 className="text-2xl font-bold">Chat de prueba de WhatsApp</h1>
                <p className="text-sm text-muted-foreground">Herramienta privada para administradores.</p>
            </header>
            <p className="rounded-lg border border-primary/30 bg-primary/10 p-4 text-sm">
                Sin efectos reales: esta prueba puede consultar datos del miembro, pero no envía mensajes por WhatsApp ni ejecuta cambios reales. El historial de esta pantalla no se guarda y se borra al cambiar de miembro o salir de la página.
            </p>
            <div className="space-y-2">
                <Label htmlFor="whatsapp-test-member">Miembro</Label>
                <Select value={selectedMember ? memberId : ''} onValueChange={setMemberId} disabled={loading || !!error || !members.length}>
                    <SelectTrigger id="whatsapp-test-member">
                        <SelectValue placeholder={loading ? 'Cargando miembros…' : 'Seleccionar miembro'} />
                    </SelectTrigger>
                    <SelectContent className="max-h-60">
                        {members.map(member => (
                            <SelectItem key={member.id} value={member.id}>
                                {member.name || 'Sin nombre'} {member.dni ? `(${member.dni})` : ''}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                {error ? <p role="alert" className="text-sm text-destructive">No se pudo cargar la lista de miembros.</p>
                    : !loading && !members.length ? <p className="text-sm text-muted-foreground">No hay miembros disponibles.</p> : null}
            </div>
            {selectedMember ? <>
                <Button type="button" variant="outline" onClick={() => setRevision(value => value + 1)}>Reiniciar contexto</Button>
                <TestConversation key={`${memberId}:${revision}`} memberId={memberId} />
            </> : (
                <p className="text-sm text-muted-foreground">Selecciona un miembro para empezar la prueba.</p>
            )}
        </div>
    );
}

function TestConversation({ memberId }: { memberId: string }) {
    // This component is keyed by member. Replies to old requests cannot enter the new chat.
    const [turns, setTurns] = useState<Array<ChatResponse & { message: string }>>([]);
    const [draft, setDraft] = useState('');
    const [pending, setPending] = useState<string | null>(null);
    const [error, setError] = useState('');
    const sending = useRef(false);

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const message = draft.trim();
        if (!message || sending.current) return;
        sending.current = true;
        setPending(message);
        setError('');
        const history = turns.slice(-6).flatMap<ChatMessage>(turn => [
            { role: 'user', content: turn.message },
            { role: 'assistant', content: turn.reply.replace(/^🧪 SIMULACIÓN — no se realizó ninguna acción real\.\n\n/, '').slice(0, 16000) },
        ]);
        try {
            const { data } = await sendTestMessage({ memberId, message, history });
            setTurns(previous => [...previous, { message, ...data }]);
            setDraft('');
        } catch (error) {
            const failure = error as { code?: string; message?: string };
            setError(['functions/permission-denied', 'functions/failed-precondition', 'functions/not-found'].includes(failure.code || '')
                ? failure.message || 'El cliente o la cuenta administradora no son válidos para la prueba.'
                : 'No se pudo completar la prueba. Vuelve a intentar.');
        } finally {
            sending.current = false;
            setPending(null);
        }
    }

    return (
        <section aria-label="Conversación de prueba" className="space-y-4 rounded-lg border bg-card p-4">
            <div role="log" aria-label="Historial de la conversación" className="max-h-[55vh] space-y-4 overflow-y-auto">
                {!turns.length && !pending && <p className="text-sm text-muted-foreground">Aún no hay mensajes.</p>}
                {turns.map((turn, index) => (
                    <div key={index} className="space-y-2">
                        <ChatBubble label="Tú" content={turn.message} />
                        <ChatBubble label="Asistente" content={turn.reply} />
                        <details className="rounded-md border p-2 text-sm">
                            <summary className="cursor-pointer font-medium">Trazas de esta respuesta ({turn.trace.length})</summary>
                            {turn.trace.length ? (
                                <ul className="mt-2 space-y-1">
                                    {turn.trace.map((entry, traceIndex) => (
                                        <li key={traceIndex} className="break-words">
                                            <span className="font-medium">{traceLabels[entry.kind]}:</span> {entry.name}
                                            {entry.reason && <p className="text-muted-foreground">{entry.reason}</p>}
                                            {!!entry.fieldPaths?.length && <p className="text-muted-foreground">
                                                Campos: {entry.fieldPaths.map((path, index) => <span key={path}>{index > 0 && ', '}<code>{path}</code></span>)}
                                            </p>}
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="mt-2 text-muted-foreground">No se registraron acciones.</p>}
                        </details>
                    </div>
                ))}
                {pending && <ChatBubble label="Tú" content={pending} />}
            </div>
            {pending && <p role="status" className="text-sm text-muted-foreground">Esperando respuesta…</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <form onSubmit={handleSubmit} className="space-y-2">
                <Label htmlFor="whatsapp-test-message">Mensaje de prueba</Label>
                <textarea
                    id="whatsapp-test-message"
                    value={draft}
                    onChange={event => setDraft(event.target.value)}
                    disabled={pending !== null}
                    rows={3}
                    maxLength={4000}
                    className="w-full resize-y rounded-md border border-input bg-background p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
                <Button type="submit" disabled={pending !== null || !draft.trim()}>Enviar prueba</Button>
            </form>
        </section>
    );
}

function ChatBubble({ label, content }: { label: string; content: string }) {
    return (
        <div className="rounded-md bg-muted p-3 text-sm">
            <p className="font-semibold">{label}</p>
            <p className="whitespace-pre-wrap break-words">{content}</p>
        </div>
    );
}
