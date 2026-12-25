# Rutina vigente de WhatsApp — corregido y publicado

## Resultado

**Corrección publicada en `twilioWebhookWhatsapp`, versión 138, estado ACTIVE**, el 13/12/2026 a las 19:49:40 de Lima. Se descargó el código publicado y se compararon los 69 archivos del paquete: coincidencia exacta con el paquete probado. [Evidencia de despliegue](<ROUTINE_DEPLOYMENT_VERIFIED.json>).

Se verificaron **Robert y las siete alumnas reales** mediante lecturas autenticadas de Firestore y ejecución del resolutor, la herramienta y la ruta directa del bot con un adaptador de solo lectura. No se llamó al webhook ni a OpenAI/Twilio durante las pruebas. No se crearon ni modificaron asignaciones, memorias ni mensajes.

La respuesta verificada para los ocho es:

> 💪 Tu rutina vigente es *Mes 6 — Series Gigantes (4 días)*.
>
> Mírala aquí 👇
> https://rutinas-robert.web.app/?id=JJ59NYVP

## Causa comprobada

- Robert tiene la asignación `IVDOTvaJdcLKiqQHv7Oo`, activa, creada el 13/12/2026 a las 17:01:27 de Lima, vinculada a su ID canónico de miembro.
- Su asignación anterior, `ioM1tKAHEXt8cMhXC8kk`, de mes 5 / GU92GPNJ, está **inactiva**.
- El historial confirma respuestas con mes 5 después de asignarse mes 6: a las 17:02:47, 17:03:21 y 19:22:10 de Lima.
- En las trazas completas de las dos primeras peticiones aparecen las solicitudes, la selección de `gpt-4o-mini` y las respuestas HTTP 200, pero **ningún registro de ejecución de `get_student_routine`**. El código anterior permitía responder sin herramienta y entregaba al modelo los últimos mensajes con el enlace antiguo.
- La herramienta de la versión anterior, consultada directamente con los datos reales actuales, devuelve mes 6. El fallo observado es compatible con la reutilización del historial por el modelo, no con una asignación nueva ausente ni con el mes 5 aún activo. [Diagnóstico e historial](<ROUTINE_DIAGNOSIS_PRODUCTION.json>).
- Existía además un defecto independiente: la búsqueda paraba en el primer formato telefónico con resultados; sólo ordenaba dentro de ese formato. También se corrigió.

## Verificación real de los ocho clientes

Todos tienen membresía activa, **exactamente una asignación activa por `studentId`**, título «Mes 6 — Series Gigantes (4 días)» y enlace JJ59NYVP. La herramienta y la respuesta directa seleccionaron esa asignación en los ocho casos.

| Cliente | Asignación activa | Resultado |
|---|---|---|
| Robert Pichihua Julca | IVDOTvaJdcLKiqQHv7Oo | Mes 6 / JJ59NYVP |
| Lisset mayor huaylinos | 4puG0nftZllhhGZ8LGMC | Mes 6 / JJ59NYVP |
| Gladys mariluz medina molina | 8MofZRUN72Q2e69V1e4i | Mes 6 / JJ59NYVP |
| Liz nonalaya gonzales | Mwb2ZEA6ClnDtbiphsQr | Mes 6 / JJ59NYVP |
| Yesenia loli baron | f8vqUirJlgxYJvoRaKOH | Mes 6 / JJ59NYVP |
| Maribel gorpa | k78hkm0uTLClgFr7Dxz9 | Mes 6 / JJ59NYVP |
| Damaris calderon azabamba | lBvARkXYtmKOdP6Byuc8 | Mes 6 / JJ59NYVP |
| Fiorela espinoza jesusi | u3rjrk17vIzeHmZrzAKE | Mes 6 / JJ59NYVP |

Las siete alumnas se identificaron inequívocamente por el grupo de reemplazo `ZDV54YW8`, con siete asignaciones activas para siete IDs distintos. Robert pertenece al grupo `Q5E6FEN6`. [Auditoría de producción completa](<ROUTINE_AUDIT_PRODUCTION.json>).

## Corrección

- [Resolutor](<functions/src/bot/currentRoutine.ts>): identidad canónica; detección de teléfonos contradictorios y miembros duplicados; búsqueda por `studentId` y todas las variantes de teléfono; deduplicación por documento; filtro estricto `status === 'active'` y URL no vacía; orden global descendente por `createdAt`, compatible con Timestamp e ISO; desempate estable. No mantiene caché de rutinas entre consultas.
- La [app de rutinas](</home/dsh/projects/rutinas/App.tsx#L1841-L1863>) también selecciona clientes de otras colecciones. Los IDs externos sólo se aceptan después de verificar nombre y teléfono contra documentos reales; otro ID de `members` no se considera un alias.
- [Procesador WhatsApp](<functions/src/bot/messageProcessor.ts>): las solicitudes de enlace consultan directamente antes de leer historial o invocar al modelo; el título y enlace salen de esa consulta. El historial no decide la vigencia. Los enlaces de rutina generados por el modelo se sustituyen por una selección fresca. El teléfono de herramientas de rutina/dieta se fija al remitente, no a argumentos del modelo.
- Se conserva el flujo de acompañamiento y memoria para progreso, técnica y dolor. Los errores o ausencia de acceso/asignación no recuperan enlaces anteriores.

## Pruebas y alcance del despliegue

`npm run build` y `node --test tests/*.test.js`: **73 aprobadas, 0 fallos, 1 omitida** (emulador). [15 regresiones nuevas](<functions/tests/currentRoutine.test.js>) cubren selección, identidad, fechas, estado activo, historial antiguo, errores, acompañamiento y aislamiento de siete alumnas simuladas.

El paquete publicado se preparó desde la versión 137 respaldada: sólo se reemplazó el procesador del bot y se añadió el nuevo resolutor, con sus JavaScript y mapas compilados. No se desplegaron otras funciones, hosting, reglas ni índices; se conservaron configuración y variables de entorno.

## Autenticación

El acceso sí estaba disponible. La renovación OAuth directa con la sesión Firebase guardada funcionó; los fallos anteriores procedían de la renovación mediante la librería CLI y de usar una credencial no admitida por el SDK Admin. Se verificó mediante [adaptador REST de solo lectura](<scripts/firestore-readonly-rest.cjs>) y [auditoría](<scripts/audit-current-routines.cjs>), sin persistir ni imprimir tokens. La falta de acceso indicada inicialmente queda resuelta.
