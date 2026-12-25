import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DirectYapeCheckout } from '@/components/DirectYapeCheckout';
import { yapeMonths, type Months } from '@/lib/directYape';
import { Loader2 } from 'lucide-react';

declare global {
    interface Window {
        Culqi: any;
        culqi: () => void;
    }
}

export const PublicPaymentPage = () => {
    const [searchParams, setSearchParams] = useSearchParams();
    const months = yapeMonths(searchParams);
    const hasOrder = Boolean(searchParams.get('orderId'));
    const changeMethod = (direct: boolean) => {
        const next = new URLSearchParams(searchParams);
        if (direct) next.set('yape', '1');
        else next.delete('yape');
        setSearchParams(next, { replace: true });
    };
    if (searchParams.get('yape') === '1' && months !== null) {
        return <DirectYapeCheckout key={searchParams.toString()} months={months} onBack={hasOrder ? () => changeMethod(false) : undefined} />;
    }
    if (!hasOrder && ['membership', 'debt_payment'].includes(searchParams.get('paymentType') || 'membership')) {
        return <main className="min-h-screen bg-black text-white grid place-items-center p-4">
            <section className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 space-y-4">
                <p className="font-black text-center"><span className="text-yellow-500">MEGA</span>GYM</p>
                <h1 className="text-xl font-bold">Pagar con Yape directo</h1>
                <p className="text-sm text-zinc-300">Elige tu plan o paga tu deuda. El gimnasio verificará el comprobante.</p>
                {['1 Mes · S/ 70', '2 Meses · S/ 120', '3 Meses · S/ 150', 'Pago de deuda'].map((title, i) => (
                    <Button key={title} className="w-full bg-purple-700 hover:bg-purple-600 text-white" onClick={() => {
                        const next = new URLSearchParams(searchParams);
                        next.set('yape', '1');
                        next.set('months', String((i + 1) % 4));
                        next.set('paymentType', i === 3 ? 'debt_payment' : 'membership');
                        setSearchParams(next);
                    }}>{title}</Button>
                ))}
            </section>
        </main>;
    }
    return <CulqiCheckout key={searchParams.toString()} months={months} onYape={() => changeMethod(true)} />;
};

function CulqiCheckout({ months, onYape }: { months: Months | null; onYape: () => void }) {
    const [searchParams] = useSearchParams();
    const orderId = searchParams.get('orderId');
    const phone = searchParams.get('phone') || '';
    const plan = searchParams.get('plan') || 'Plan 1 Mes';
    const amount = parseInt(searchParams.get('amount') || '7000');
    const paymentType = searchParams.get('paymentType') || 'membership';
    const classId = searchParams.get('classId') || '';
    const bookingDate = searchParams.get('bookingDate') || '';

    const [loading, setLoading] = useState(true);
    const [processing, setProcessing] = useState(false);
    const [status, setStatus] = useState<'initial' | 'ready' | 'processing' | 'success' | 'error'>('initial');
    const [email, setEmail] = useState('');
    const emailRef = useRef('');
    const [errorMessage, setErrorMessage] = useState('');

    const PUBLIC_KEY = 'pk_live_WUt387fMCj0V4Ofv';

    useEffect(() => {
        if (!orderId) {
            setStatus('error');
            return;
        }

        const script = document.createElement('script');
        script.src = 'https://checkout.culqi.com/js/v4';
        script.async = true;
        script.onload = () => {
            initCulqi();
        };
        document.body.appendChild(script);

        return () => {
            if (document.body.contains(script)) {
                document.body.removeChild(script);
            }
        };
    }, [orderId]);

    const initCulqi = () => {
        if (window.Culqi) {
            window.Culqi.publicKey = PUBLIC_KEY;
            window.Culqi.settings({
                title: 'MegaGym Fit IA',
                currency: 'PEN',
                description: plan,
                amount: amount
            });

            window.culqi = culqiCallback;

            setLoading(false);
            setStatus('ready');
        }
    };

    const culqiCallback = async () => {
        if (window.Culqi.error) {
            setErrorMessage(window.Culqi.error.user_message || "Error desconocido");
            setStatus('ready');
            return;
        }

        if (window.Culqi.token) {
            const token = window.Culqi.token.id;
            setProcessing(true);
            setStatus('processing');
            window.Culqi.close();
            try {
                const response = await fetch('https://us-central1-fit-ia-megagym.cloudfunctions.net/createCulqiCharge', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        token,
                        email: emailRef.current,
                        amount,
                        orderId,
                        phone,
                        planName: plan,
                        paymentType,
                        classId,
                        bookingDate
                    })
                });
                const result = await response.json();
                if (response.ok && result.success) {
                    setStatus('success');
                } else {
                    setErrorMessage(result.error || 'Error al procesar el pago');
                    setStatus('ready');
                }
            } catch (e) {
                setErrorMessage('Error de conexion. Intenta de nuevo.');
                setStatus('ready');
            } finally {
                setProcessing(false);
            }
        }
    };

    const handlePay = () => {
        if (!email) {
            setErrorMessage('Por favor ingresa tu correo electronico');
            return;
        }
        setErrorMessage('');
        if (window.Culqi) {
            window.Culqi.open();
        }
    };

    if (status === 'success') {
        return (
            <div className="min-h-screen bg-black flex items-center justify-center p-4">
                <Card className="w-full max-w-md bg-zinc-900 border-yellow-500/20">
                    <CardHeader className="text-center">
                        <div className="mx-auto w-16 h-16 bg-green-500/20 rounded-full flex items-center justify-center mb-4">
                            <span className="text-4xl">✓</span>
                        </div>
                        <CardTitle className="text-white text-2xl">Pago exitoso</CardTitle>
                    </CardHeader>
                    <CardContent className="text-center space-y-4">
                        <p className="text-zinc-400">
                            {paymentType === 'class_booking'
                                ? <>Tu reserva para <span className="text-yellow-500 font-bold">{plan}</span> quedo confirmada.</>
                                : paymentType === 'debt_payment'
                                    ? <>Tu pago de deuda por <span className="text-yellow-500 font-bold">S/ {(amount / 100).toFixed(2)}</span> fue registrado.</>
                                : <>Tu membresia <span className="text-yellow-500 font-bold">{plan}</span> ha sido activada.</>}
                        </p>
                        <p className="text-zinc-500 text-sm">
                            {paymentType === 'class_booking'
                                ? `Te esperamos ${bookingDate ? `el ${bookingDate}` : 'en tu clase'}.`
                                : paymentType === 'debt_payment'
                                    ? 'Tu saldo pendiente se actualizara automaticamente.'
                                : 'Ya puedes disfrutar de todos los beneficios del gimnasio.'}
                        </p>
                        <p className="text-zinc-600 text-xs mt-2">
                            Puedes cerrar esta pestana.
                        </p>
                    </CardContent>
                </Card>
            </div>
        );
    }

    if (!orderId || status === 'error') {
        return (
            <div className="min-h-screen bg-black flex items-center justify-center p-4">
                <Card className="w-full max-w-md bg-zinc-900 border-red-500/20">
                    <CardContent className="text-center py-8">
                        <p className="text-red-500">Error: Link invalido o expirado.</p>
                        <p className="text-zinc-500 text-sm mt-2">Por favor solicita un nuevo enlace de pago.</p>
                    </CardContent>
                </Card>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-black flex items-center justify-center p-4 bg-[url('/gym-bg-overlay.jpg')] bg-cover bg-center">
            <div className="absolute inset-0 bg-black/80"></div>
            <Card className="relative w-full max-w-md bg-zinc-900/90 border-zinc-800 backdrop-blur">
                <CardHeader className="text-center">
                    <CardTitle className="text-white text-3xl font-bold tracking-tighter">
                        <span className="text-yellow-500">MEGA</span>GYM
                    </CardTitle>
                    <p className="text-zinc-400 mt-2">Finalizar inscripcion</p>
                </CardHeader>
                <CardContent className="space-y-6">
                    <div className="p-4 bg-zinc-800/50 rounded-lg border border-zinc-700">
                        <div className="flex justify-between items-center mb-2">
                            <span className="text-zinc-400">{paymentType === 'class_booking' ? 'Clase:' : paymentType === 'debt_payment' ? 'Concepto:' : 'Plan:'}</span>
                            <span className="text-white font-semibold">{plan}</span>
                        </div>
                        <div className="flex justify-between items-center">
                            <span className="text-zinc-400">Total a pagar:</span>
                            <span className="text-yellow-500 font-bold text-xl">S/ {(amount / 100).toFixed(2)}</span>
                        </div>
                    </div>

                    {months !== null && <Button disabled={processing} onClick={onYape} className="h-12 w-full bg-purple-700 font-bold text-white hover:bg-purple-600">
                        Pagar con Yape directo
                    </Button>}

                    <div className="space-y-2">
                        <Label htmlFor="email" className="text-zinc-400">Correo electronico</Label>
                        <Input
                            id="email"
                            type="email"
                            placeholder="tu@email.com"
                            value={email}
                            onChange={(e) => { setEmail(e.target.value); emailRef.current = e.target.value; }}
                            className="bg-zinc-800 border-zinc-700 text-white"
                        />
                    </div>

                    {errorMessage && (
                        <p className="text-red-500 text-sm text-center">{errorMessage}</p>
                    )}

                    <Button
                        className="w-full h-12 bg-yellow-500 text-black hover:bg-yellow-400 font-bold text-lg"
                        onClick={handlePay}
                        disabled={loading || processing || status !== 'ready'}
                    >
                        {loading ? (
                            <><Loader2 className="animate-spin mr-2 h-5 w-5" /> Cargando...</>
                        ) : processing ? (
                            <><Loader2 className="animate-spin mr-2 h-5 w-5" /> Procesando pago...</>
                        ) : (
                            'PAGAR CON CULQI'
                        )}
                    </Button>

                    <p className="text-center text-xs text-zinc-500 mt-4">
                        Pagos procesados por <span className="text-white font-bold">Culqi</span>. 100% seguro.
                    </p>
                </CardContent>
            </Card>
        </div>
    );
};
