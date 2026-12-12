# Comprobantes de pago: formato e históricos

## Qué cambia

- Cada campo se envía en su propia línea (`\n`), con líneas vacías entre secciones y sin separadores largos.
- El historial conserva el texto literal con `white-space: pre-wrap` y `overflow-wrap: anywhere`. La burbuja usa hasta 92% del ancho en móvil.
- Una cancelación de deuda no se presenta como una membresía nueva. Un abono solo se presenta como pago completo si el saldo de ese movimiento es cero.
- Los comprobantes de membresía muestran importe recibido, método, fecha, referencia, aplicación, precio del plan, inicio, vencimiento y saldo del movimiento.

## Datos históricos

Los nuevos pagos incluyen `receiptSnapshot` versión 1 y `membershipPeriodId` cuando están vinculados a una membresía. Se guardan precio, saldo e inicio/vencimiento al cobrar y se reutilizan al reenviar; nunca se reconstruyen usando la ficha actual del socio.

En registros antiguos, los campos faltantes se recuperan **en lectura, sin migrar ni reescribir pagos**, únicamente desde un período histórico vinculado inequívocamente. Se acepta el ID explícito de período o un movimiento dentro de su ledger con ID de pago/orden/cargo coincidente. Para dual writes antiguos sin IDs comparables, se exige importe, método e instante exactos y un único candidato; coincidir en cliente/día no basta. Identificadores incompatibles o candidatos múltiples impiden la recuperación.

El saldo se toma de la instantánea del movimiento histórico, o se calcula con el precio histórico y los pagos acumulados hasta ese movimiento **solo si el ledger del período está completo, ordenado y reconciliado con su importe pagado**. Nunca se utiliza `period.debt` ni el saldo actual del socio como saldo de un comprobante anterior. Si no hay evidencia suficiente, se conserva **No registrado**.

## Fechas

Tabla y voucher usan el mismo formateador con zona `America/Lima`; no dependen de la zona del navegador. Los timestamps son instantes: `2026-12-12T02:29:06.111Z` corresponde al **11/12/2026 21:29 en Lima**, por lo que ambos muestran 11/12/2026 sin modificar la fecha original. Las fechas elegidas en un formulario se guardan como fecha de calendario (`dateOnly` y fecha de snapshot `YYYY-MM-DD`); no se desplazan al convertir zonas.

`paymentId` identifica el mismo movimiento cuando se representa tanto en la colección de pagos como en el array del socio. El resumen es una vista de movimientos existentes, no otro ingreso.

Los envíos de comprobantes Culqi guardan en mensajes exactamente el mismo texto enviado a WhatsApp, después de que Twilio acepte el envío. Esto no equivale a una confirmación de entrega al teléfono.

## Resumen conjunto

Debe existir un `paymentGroupId` explícito compartido por los dos movimientos y sus instantáneas. Deben ser una aplicación a deuda y una aplicación a membresía, con referencias distintas y datos de la entrega coherentes. Coincidir en cliente y fecha **no** es suficiente.

En **Renovar membresía**, cuando hay deuda anterior, se puede marcar explícitamente **Este importe también cancela deuda anterior**. El importe introducido es la entrega total: primero cancela íntegramente la deuda anterior y el resto abona el nuevo plan. Se muestra el desglose antes de confirmar; un único lote guarda los dos movimientos y sus identificadores compartidos. Se rechazan sobrepagos, importes sin abono al nuevo plan y deudas que hayan cambiado desde que se abrió el formulario. Sin la selección explícita, renovar no elimina la deuda anterior.

En la vista del comprobante de un movimiento vinculado, la opción **Resumen conjunto** muestra las dos aplicaciones y el importe recibido total, sin crear pagos. El bot también reconoce únicamente este vínculo explícito.

## Caso de comprobación ficticio

Damaris entrega S/ 50.00: S/ 20.00 cancelan deuda anterior; S/ 30.00 abonan el plan trimestral de S/ 150.00. Quedan S/ 120.00. El plan conserva inicio 20/11/2026 y vencimiento 17/02/2027 aunque el pago sea del 12/12/2026. Referencias: BOL-CCEUDO y BOL-D9SAMJ.

## Verificación segura

```bash
npm run test:receipts
npm run build
npm run test:receipts:mobile
```

La prueba móvil requiere Playwright y Chromium disponibles; admite `PLAYWRIGHT_MODULE` y `CHROMIUM_PATH`. Utiliza el CSS compilado y las clases reales del historial en una página aislada, a 320, 375 y 390 px. Bloquea todas las solicitudes de red y verifica saltos, contenido y ausencia de desbordamiento, incluso con referencias muy largas. No es una prueba integral contra Firebase.

Las pruebas de recibos son puras o usan SDK simulados. No inicializan un proyecto real, no alteran pagos, no envían WhatsApp y no despliegan. El script móvil está en [test-payment-receipts-mobile.cjs](<scripts/test-payment-receipts-mobile.cjs>).
