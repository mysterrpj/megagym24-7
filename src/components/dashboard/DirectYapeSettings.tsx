import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { getDirectYape, saveDirectYape, type Collector } from '@/lib/directYape';

const field = 'mt-1 bg-neutral-800 border-neutral-700 text-white';

export function DirectYapeSettings() {
    const [settings, setSettings] = useState<Collector>();
    const [retry, setRetry] = useState(0);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(false);

    useEffect(() => {
        let active = true;
        getDirectYape({}).then(({ data }) => {
            if (active) setSettings(data);
        }).catch(() => {
            if (active) setError('No se pudo cargar la configuración de Yape.');
        });
        return () => { active = false; };
    }, [retry]);

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (saving) return;
        const form = new FormData(event.currentTarget);
        const number = String(form.get('number')).replace(/\D/g, '').replace(/^51/, '');
        const adminPhone = String(form.get('adminPhone')).replace(/\D/g, '');
        const holder = String(form.get('holder')).trim();
        if (!/^9\d{8}$/.test(number) || !holder || !/^(?:51)?9\d{8}$/.test(adminPhone)) {
            return setError('Revisa el celular peruano de Yape, el titular y el WhatsApp de avisos.');
        }
        setSaving(true);
        setError('');
        try {
            await saveDirectYape({ number, holder, adminPhone });
            setSaved(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'No se pudo guardar.');
        } finally {
            setSaving(false);
        }
    }

    return (
        <Card className="border-neutral-800 bg-neutral-900">
            <CardHeader>
                <CardTitle className="text-base text-green-500">Yape directo</CardTitle>
                <p className="text-sm text-gray-400">Cobro de membresías y deudas. No modifica los pagos de clases.</p>
            </CardHeader>
            <CardContent className="space-y-3 text-sm text-gray-300">
                {settings ? <form onSubmit={save} onChange={() => { setSaved(false); setError(''); }}>
                    <fieldset disabled={saving} className="grid gap-4 sm:grid-cols-2">
                        <label>Número de Yape<Input required type="tel" className={field} name="number" defaultValue={settings.number} /></label>
                        <label>Titular de Yape<Input required className={field} name="holder" maxLength={70} defaultValue={settings.holder} /></label>
                        <label>WhatsApp para avisos de pago<Input required type="tel" className={field} name="adminPhone" defaultValue={settings.adminPhone || '927038012'} /></label>
                        <Button className="self-end bg-green-600 hover:bg-green-700">{saving ? 'Guardando…' : 'Guardar Yape directo'}</Button>
                    </fieldset>
                </form> : error ? <button className="underline" onClick={() => { setError(''); setRetry(retry + 1); }}>Reintentar</button> : <p>Cargando…</p>}
                {error && <p role="alert" className="text-red-300">{error}</p>}
                {saved && <p role="status" className="text-green-400">Configuración de Yape guardada.</p>}
            </CardContent>
        </Card>
    );
}
