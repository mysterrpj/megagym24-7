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

## Envío automático desde el panel

- **Miembros → Pago/Renovar**, altas con pago y **Pagos → Nuevo** intentan enviar el voucher por el bot después de que Firestore confirme el guardado. Utilizan `sendManualWhatsAppMessage`, que guarda el mismo texto en **Mensajes** tras aceptar el envío.
- Una renovación con deuda y monto cero no intenta enviar un voucher de pago.
- Un cobro combinado explícito envía un único resumen con las dos aplicaciones, no un tercer movimiento.
- Se bloquea el doble clic y el cierre del formulario durante el guardado/envío. Un fallo de WhatsApp no vuelve a guardar el pago: se informa **Pago registrado**, se cierra el registro completado y se permite reenviar desde Pagos. No hay reintentos automáticos de envío; ante un fallo incierto, revisar Mensajes primero.
- En **Pagos → Nuevo** se puede comprobar o ingresar el teléfono para el voucher, también para un cliente casual. Si falta, se conserva el pago y se avisa que no se pudo enviar.
- No se reenvían automáticamente pagos anteriores al abrir una ficha, cargar el historial o publicar el cambio. Los casos BOL-IIKV3G (Fiorela, S/ 20) y BOL-BHE4JJ (Liz, S/ 100) se cubren con datos simulados, sin tocar esos pagos existentes.

## Recordatorio manual por Bot

En el detalle del miembro con deuda pendiente o estado **Vencido** aparece **Enviar recordatorio por Bot**. Abre una confirmación con destinatario y texto exacto, con saldo y/o vencimiento según corresponda. Abrir o cancelar no envía nada. Sólo **Confirmar envío** llama al flujo de WhatsApp y registra el mensaje; no crea ni modifica pagos. Se bloquean confirmaciones repetidas durante el envío. Los fallos se muestran en el modal y sólo permiten reintentar el mensaje, no el pago.

## Caso de comprobación ficticio

Damaris entrega S/ 50.00: S/ 20.00 cancelan deuda anterior; S/ 30.00 abonan el plan trimestral de S/ 150.00. Quedan S/ 120.00. El plan conserva inicio 20/11/2026 y vencimiento 17/02/2027 aunque el pago sea del 12/12/2026. Referencias: BOL-CCEUDO y BOL-D9SAMJ.

## Verificación segura

```bash
npm run test:receipts
npm run test:dashboard-messages
npm run build
npm run test:receipts:mobile
npm run test:dashboard-messages:mobile
```

La prueba móvil requiere Playwright y Chromium disponibles; admite `PLAYWRIGHT_MODULE` y `CHROMIUM_PATH`. Utiliza el CSS compilado y las clases reales del historial en una página aislada, a 320, 375 y 390 px. Bloquea todas las solicitudes de red y verifica saltos, contenido y ausencia de desbordamiento, incluso con referencias muy largas. No es una prueba integral contra Firebase.

La prueba de recordatorios [test-member-reminder.cjs](<scripts/test-member-reminder.cjs>) ejecuta el componente y los handlers reales con hooks/JSX simulados; comprueba cancelación, confirmación, fallos, doble clic, cambios de ficha durante la vista previa y saldo futuro sin duplicarlo. La prueba móvil [test-dashboard-messages-mobile.cjs](<scripts/test-dashboard-messages-mobile.cjs>) monta el componente real con React en Chromium aislado, bloquea la red y simula únicamente el adaptador de envío; verifica el modal a 320/375/390 px, cancelación sin envío y confirmación con texto exacto.

Las pruebas de recibos son puras o usan SDK simulados. No inicializan un proyecto real, no alteran pagos, no envían WhatsApp y no despliegan. El script móvil está en [test-payment-receipts-mobile.cjs](<scripts/test-payment-receipts-mobile.cjs>).
