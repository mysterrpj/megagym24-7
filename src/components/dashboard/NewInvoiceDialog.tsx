import { useState, useEffect, useRef } from 'react';
import { X, Loader2, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { collection, doc, setDoc, serverTimestamp, query, orderBy, getDocs } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { receiptDate, type ReceiptSnapshot } from '../../../functions/src/utils/paymentReceipt';
import { notifySavedPaymentVoucher } from '@/lib/dashboardWhatsApp';

interface NewInvoiceDialogProps {
    onClose: () => void;
    onSuccess: () => void;
}

interface Member {
    id: string;
    name: string;
    dni: string;
    phone: string;
}

export function NewInvoiceDialog({ onClose, onSuccess }: NewInvoiceDialogProps) {
    const [loading, setLoading] = useState(false);
    const submittingRef = useRef(false);
    const savedRef = useRef(false);
    const requestClose = () => { if (!submittingRef.current) onClose(); };
    const [members, setMembers] = useState<Member[]>([]);
    const [searchingMembers, setSearchingMembers] = useState(true);

    // Form State
    const [selectedMemberId, setSelectedMemberId] = useState('');
    const [type, setType] = useState<'Boleta' | 'Factura'>('Boleta');
    const [ruc, setRuc] = useState('');
    const [razonSocial, setRazonSocial] = useState('');
    const [concept, setConcept] = useState('');
    const [amount, setAmount] = useState('');
    const [method, setMethod] = useState('Efectivo');
    const [casualPhone, setCasualPhone] = useState('');
    const [date, setDate] = useState(() => receiptDate(new Date().toISOString()).split('/').reverse().join('-'));

    // Fetch members for dropdown
    useEffect(() => {
        const fetchMembers = async () => {
            try {
                const q = query(collection(db, 'members'), orderBy('name'));
                const snapshot = await getDocs(q);
                const fetched: Member[] = snapshot.docs.map(doc => ({
                    id: doc.id,
                    name: doc.data().name || 'Sin Nombre',
                    dni: doc.data().dni || '',
                    phone: doc.data().phone || ''
                }));
                setMembers(fetched);
            } catch (error) {
                console.error("Error fetching members", error);
            } finally {
                setSearchingMembers(false);
            }
        };
        fetchMembers();
    }, []);

    const handleMemberSelect = (value: string) => {
        setSelectedMemberId(value);
        setCasualPhone(members.find(member => member.id === value)?.phone || '');
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (submittingRef.current || savedRef.current) return;
        const parsedAmount = Number(amount);
        const paymentDate = new Date(`${date}T00:00:00-05:00`);
        if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || Number.isNaN(paymentDate.getTime())) {
            alert('Ingresa un monto positivo y una fecha válida.');
            return;
        }
        submittingRef.current = true;
        setLoading(true);

        try {
            const selectedMember = members.find(m => m.id === selectedMemberId);
            const memberName = selectedMember?.name || 'Cliente Casual';
            const paymentRef = doc(collection(db, 'payments'));
            const receiptSnapshot: ReceiptSnapshot = {
                version: 1,
                reference: `${type === 'Factura' ? 'FAC' : 'BOL'}-${paymentRef.id.substring(0, 6).toUpperCase()}`,
                memberName,
                date, // A selected calendar date is not an instant in the browser's timezone.
                amount: parsedAmount,
                method,
                kind: 'other',
                concept
            };

            await setDoc(paymentRef, {
                paymentId: paymentRef.id,
                receiptSnapshot,
                invoiceType: type, // Boleta | Factura
                ruc: type === 'Factura' ? ruc : null,
                razonSocial: type === 'Factura' ? razonSocial : null,
                concept,
                amount: parsedAmount,
                method,
                date: paymentDate,
                dateOnly: date,
                memberId: selectedMember?.id || null,
                memberName: memberName,
                phone: casualPhone.trim(),
                createdAt: serverTimestamp(),
                status: 'completed' // Manual payments are completed by definition
            });

            // The financial operation is finished. WhatsApp must never send us back to saving it.
            savedRef.current = true;
            const delivery = await notifySavedPaymentVoucher(casualPhone.trim(), [receiptSnapshot]);
            alert(delivery.message);
            onSuccess();
            onClose();
        } catch (error) {
            console.error('Error creating invoice:', error);
            if (savedRef.current) {
                alert('Pago registrado. No se pudo confirmar el envío por WhatsApp. No registres el pago otra vez; revisa Mensajes y reenvía el voucher desde Pagos.');
                onSuccess();
                onClose();
            } else {
                alert('Error al crear el comprobante. No se envió ningún voucher.');
            }
        } finally {
            submittingRef.current = false;
            setLoading(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" onClick={requestClose}>
            <div
                className="bg-neutral-900 rounded-xl w-full max-w-lg border border-neutral-800 shadow-2xl flex flex-col max-h-[90vh]"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between p-4 border-b border-neutral-800">
                    <h2 className="text-xl font-bold text-white flex items-center gap-2">
                        <FileText className="w-5 h-5 text-green-500" />
                        Nueva {type}
                    </h2>
                    <button
                        onClick={requestClose}
                        className="p-1 hover:bg-neutral-800 rounded-full transition-colors"
                    >
                        <X className="w-5 h-5 text-gray-400" />
                    </button>
                </div>

                {/* Form */}
                <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto custom-scrollbar">
                    <fieldset disabled={loading} className="space-y-4">

                    {/* Document Type */}
                    <div className="grid grid-cols-2 gap-4">
                        <div
                            className={`border rounded-lg p-3 cursor-pointer transition-all ${type === 'Boleta' ? 'border-green-500 bg-green-500/10' : 'border-neutral-700 hover:border-neutral-600'}`}
                            onClick={() => setType('Boleta')}
                        >
                            <div className="font-semibold text-white">Boleta</div>
                            <div className="text-xs text-gray-400">Para consumidor final</div>
                        </div>
                        <div
                            className={`border rounded-lg p-3 cursor-pointer transition-all ${type === 'Factura' ? 'border-green-500 bg-green-500/10' : 'border-neutral-700 hover:border-neutral-600'}`}
                            onClick={() => setType('Factura')}
                        >
                            <div className="font-semibold text-white">Factura</div>
                            <div className="text-xs text-gray-400">Para empresas (RUC)</div>
                        </div>
                    </div>

                    {/* Member Selection */}
                    <div className="space-y-2">
                        <Label>Cliente / Miembro</Label>
                        <Select value={selectedMemberId} onValueChange={handleMemberSelect} disabled={searchingMembers}>
                            <SelectTrigger className="bg-neutral-800 border-neutral-700 text-white">
                                <SelectValue placeholder="Seleccionar miembro (Opcional)" />
                            </SelectTrigger>
                            <SelectContent className="bg-neutral-800 border-neutral-700 text-white max-h-60">
                                <SelectItem value="casual">-- Cliente Casual --</SelectItem>
                                {members.map(member => (
                                    <SelectItem key={member.id} value={member.id}>
                                        {member.name} {member.dni ? `(${member.dni})` : ''}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    <div className="space-y-2">
                        <Label htmlFor="voucher-phone">WhatsApp para el voucher</Label>
                        <Input id="voucher-phone" type="tel" value={casualPhone} onChange={event => setCasualPhone(event.target.value)}
                            disabled={loading} className="bg-neutral-800 border-neutral-700 text-white" placeholder="Ej. 999 999 999" />
                        <p className="text-xs text-gray-400">Se enviará automáticamente después de guardar. Si falta el teléfono o falla WhatsApp, el pago se conserva y podrás reenviar desde Pagos.</p>
                    </div>

                    {/* Factura Fields */}
                    {type === 'Factura' && (
                        <div className="grid grid-cols-2 gap-4 bg-neutral-800/50 p-3 rounded-lg border border-neutral-700/50">
                            <div className="space-y-2">
                                <Label>RUC</Label>
                                <Input
                                    value={ruc}
                                    onChange={e => setRuc(e.target.value)}
                                    className="bg-neutral-900 border-neutral-700 text-white"
                                    placeholder="20..."
                                    required
                                />
                            </div>
                            <div className="space-y-2">
                                <Label>Razón Social</Label>
                                <Input
                                    value={razonSocial}
                                    onChange={e => setRazonSocial(e.target.value)}
                                    className="bg-neutral-900 border-neutral-700 text-white"
                                    placeholder="Empresa SAC"
                                    required
                                />
                            </div>
                        </div>
                    )}

                    {/* Transaction Details */}
                    <div className="space-y-2">
                        <Label>Concepto</Label>
                        <Input
                            value={concept}
                            onChange={e => setConcept(e.target.value)}
                            className="bg-neutral-800 border-neutral-700 text-white"
                            placeholder="Ej. Membresía Mensual, Botella de Agua..."
                            required
                        />
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <Label>Monto (S/)</Label>
                            <Input
                                type="number"
                                step="0.01"
                                value={amount}
                                onChange={e => setAmount(e.target.value)}
                                className="bg-neutral-800 border-neutral-700 text-white font-bold"
                                placeholder="0.00"
                                required
                            />
                        </div>
                        <div className="space-y-2">
                            <Label>Método de Pago</Label>
                            <Select value={method} onValueChange={setMethod}>
                                <SelectTrigger className="bg-neutral-800 border-neutral-700 text-white">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent className="bg-neutral-800 border-neutral-700 text-white">
                                    <SelectItem value="Efectivo">Efectivo</SelectItem>
                                    <SelectItem value="Tarjeta">Tarjeta</SelectItem>
                                    <SelectItem value="Transferencia">Transferencia</SelectItem>
                                    <SelectItem value="Yape/Plin">Yape / Plin</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>
                    </div>

                    <div className="space-y-2">
                        <Label>Fecha de Emisión</Label>
                        <Input
                            type="date"
                            value={date}
                            onChange={e => setDate(e.target.value)}
                            className="bg-neutral-800 border-neutral-700 text-white"
                        />
                    </div>

                    {/* Actions */}
                    <div className="pt-4 flex gap-3">
                        <Button type="button" variant="outline" onClick={requestClose} className="flex-1 border-neutral-700 text-gray-300">
                            Cancelar
                        </Button>
                        <Button type="submit" disabled={loading} className="flex-1 bg-green-600 hover:bg-green-700 text-white">
                            {loading ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
                            {loading ? 'Guardando y enviando voucher…' : `Generar ${type}`}
                        </Button>
                    </div>

                    </fieldset>
                </form>
            </div>
        </div>
    );
}
