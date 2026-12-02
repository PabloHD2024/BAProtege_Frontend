# BA Protege+ · Hoja de ruta post-MVP

**Decisiones técnicas y funcionales pendientes**

Este documento reúne los temas que quedan abiertos después del MVP: las alternativas, los riesgos, las preguntas a resolver y cómo se va a validar cada decisión. Todo lo que figura acá es una **propuesta o un tema abierto**, salvo lo que la sección 1 describe como implementado.

- **Estado del documento:** borrador para trabajo futuro, todavía no aprobado.
- **Última actualización:** 02/12/2026.

---

## 0. Registro de decisiones

Estados posibles: `PENDIENTE` · `EN INVESTIGACIÓN` · `ACORDADO` · `IMPLEMENTADO` · `VALIDADO`.

| ID  | Tema                                                           | Prioridad | Estado                    | Responsable |
| --- | -------------------------------------------------------------- | --------- | ------------------------- | ----------- |
| D04 | Modelo de instalación y protección ante desinstalación Android | 1         | PENDIENTE                 | Por asignar |
| D11 | Distribución y políticas de Google Play                        | 1         | PENDIENTE                 | Por asignar |
| D01 | Confirmación automática de desvinculación Android              | 2         | PENDIENTE                 | Por asignar |
| D03 | Desvinculación pendiente sin confirmación y revocación         | 2         | PENDIENTE                 | Por asignar |
| D02 | Dispositivo desconectado y heartbeat                           | 3         | PENDIENTE                 | Por asignar |
| D06 | Notificaciones al responsable y mensajes técnicos al protegido | 4         | PENDIENTE                 | Por asignar |
| D05 | Mecanismo de filtrado real y detección por aplicación          | 5         | PENDIENTE                 | Por asignar |
| D07 | Prioridad entre lista oficial (LOTBA) y personalizada          | 5         | PARCIALMENTE IMPLEMENTADO | Por asignar |
| D12 | Privacidad y retención de datos                                | 5         | PENDIENTE                 | Por asignar |
| D13 | Múltiples responsables por protegido                           | 5         | PENDIENTE                 | Por asignar |
| D09 | Sincronización del backend entre repositorios                  | 5         | PENDIENTE                 | Por asignar |
| D10 | Esquema físico de Supabase y DER                               | 5         | PENDIENTE                 | Por asignar |
| D08 | Casos de QA para escenarios excepcionales                      | 5         | PENDIENTE                 | Por asignar |

Cuando se tome una decisión, se registra con la plantilla de la sección 15.

---

## 1. Estado actual del MVP

### Vinculación y desvinculación

- El responsable pide la desvinculación con `POST /devices/:deviceId/unlink` usando su JWT. El backend verifica que el dispositivo sea de su cuenta y cambia `status` de `linked` a `pending`. El frontend muestra «Desvinculación pendiente».
- El protegido, autenticado con `device_token`, confirma con `POST /devices/confirm-unlink`. El backend pasa `status` a `unlinked`, desactiva `protection_status` y borra `device_token` y `push_token`.
- El flujo funciona en el backend y se puede ver en la demo web. En la demo, el protegido confirma tocando un botón. Ese toque es un paso técnico de la demo: **no significa que el menor autorice la desvinculación**.

### Reglas y funcionamiento sin conexión (frontend)

- El cliente guarda en el dispositivo la lista oficial (con versión y checksum) y la lista personalizada (con timestamp y checksum), además del último estado del vínculo confirmado por el backend (`src/services/rulesSync.ts`). Así, las reglas siguen disponibles aunque el dispositivo esté sin conexión.
- El `device_token` se guarda en almacenamiento seguro (`expo-secure-store`).
- Cuando se evalúa un dominio, la lista oficial tiene prioridad sobre la personalizada (`LIST_PRIORITY` en `src/utils/protection.ts`).

### Onboarding del protegido (frontend)

- El onboarding le pide al protegido activar Accesibilidad (`AccessibilitySetupScreen`) y fijar la app en pantalla (`KeepAppPinnedScreen`). Por ahora son **pantallas de guía**: no hay un servicio nativo de Accesibilidad que haga algo con ese permiso (ver D04 y D05).
- El paso 3 del onboarding muestra «Disponible en Google Play». Esa leyenda depende de cómo se resuelva D11.

### Limitaciones conocidas

- Existe la columna `last_ping`, pero no hay un sistema completo de heartbeat, ni evaluación de inactividad, ni alarmas automáticas por desconexión.
- `initiateUnlink` no guarda la fecha en que se pidió la desvinculación (`unlink_requested_at`). Tampoco hay forma de cerrar o revocar una solicitud `pending` que nunca se responde.
- En la demo web, los dominios se evalúan en un simulador: no se intercepta tráfico real.
- El backend tiene dos proveedores de notificaciones: `mock` y `expo`. Que el servicio exista no garantiza que las notificaciones lleguen al teléfono (ver D06). La campanita del responsable muestra alertas guardadas en el backend: no es una notificación push del sistema operativo.

### Fuera de alcance

- **iOS.** Toda la hoja de ruta apunta a Android. Para filtrar en iOS harían falta Screen Time API o Network Extension, que requieren permisos especiales de Apple. Si en algún momento se suma iOS, se evalúa como una iniciativa aparte.

---

## 2. D04 · Modelo de instalación y protección ante desinstalación (Android)

**Pregunta de producto:** ¿BA Protege+ se va a instalar en cualquier celular de la familia o en un equipo administrado especialmente para eso? La respuesta define si es posible impedir la desinstalación.

Una APK hecha en Kotlin o Java **no** es imposible de desinstalar por el solo hecho de estar en esos lenguajes. Kotlin y Java sirven para crear componentes nativos (por ejemplo `VpnService`, servicios de Accesibilidad, supervisión de servicios o recepción de eventos).

| Alternativa                            | Qué permite                                                                                                                                                                                                                         | Qué **no** garantiza                                                                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **A. App convencional + módulos nativos** | Supervisar la última comunicación, avisar si se pierde la protección y, con Accesibilidad, detectar intentos de entrar a la pantalla de desinstalación o de configuración.                                                          | No impide la desinstalación. El usuario puede quitar el permiso de Accesibilidad en cualquier momento.                        |
| **B. VpnService (+ Always-on / lockdown)** | Filtrar el tráfico (ver D05). Always-on VPN y, donde corresponda, el modo lockdown ayudan a que el filtrado siga activo.                                                                                                           | No impide desinstalar la app ni desactivar la VPN en un celular personal.                                                     |
| **C. Device Owner / DevicePolicyManager** | En dispositivos aprovisionados, bloquear la desinstalación con `setUninstallBlocked()` y aplicar otras políticas.                                                                                                                    | No se consigue instalando la app desde Google Play: requiere aprovisionamiento especial (normalmente con el equipo restablecido de fábrica). |

**Fijar la app en pantalla (screen pinning),** que hoy pide el onboarding, se desactiva fácil y deja el teléfono inutilizable para cualquier otra cosa. No sirve como mecanismo de protección; hay que decidir si se mantiene, se reemplaza o se elimina del onboarding.

El modo Device Admin tradicional no garantiza que el usuario no pueda desactivar la administración.

**Propuesta de exploración:** hacer un prototipo que combine A y B para celulares familiares, y estudiar en paralelo si C es viable como opción de dispositivo administrado.

**Impacto en el stack (Expo):** cualquiera de las tres alternativas necesita un módulo nativo propio (Expo Modules API) y un config plugin. Las carpetas `android/` se siguen generando automáticamente; no se editan a mano. Además, la app ya no puede probarse en Expo Go: hace falta un development build (`npx expo run:android` o `eas build --profile development`). Esto cambia la forma de trabajar de todo el equipo.

**A decidir:**

- ¿Se admite cualquier teléfono familiar o solo equipos administrados?
- ¿Es viable el aprovisionamiento como Device Owner?
- Proceso de instalación y consentimiento parental.
- Versiones mínimas de Android.
- Qué restricciones se le prometen al responsable, y con qué límites explícitos.
- Qué pasa con el onboarding de Accesibilidad y de fijar la app.
- Quién prueba cada alternativa en hardware real.

**Fuentes:** [DevicePolicyManager](https://developer.android.com/reference/android/app/admin/DevicePolicyManager) · [VPN en Android](https://developer.android.com/develop/connectivity/vpn)

---

## 3. D11 · Distribución y políticas de Google Play

**Problema:** el onboarding promete «Disponible en Google Play», pero Google Play exige declaraciones y una revisión específica para las apps que usan `VpnService` y la API de Accesibilidad. Además, las apps pensadas para familias o para menores tienen políticas propias. Según cómo se resuelva D04, la publicación en Play podría ser inviable o requerir cambios.

**Alternativas:** publicar en Google Play · distribuir la APK directamente · distribuir a través de una consola de administración de dispositivos (si se elige la alternativa C de D04).

**A decidir:**

- Canal de distribución.
- Política de privacidad pública que exige la tienda (ver D12).
- Si se mantiene la leyenda «Disponible en Google Play» mientras no esté confirmada la publicación.

---

## 4. D01 · Desvinculación nativa automática (Android)

**Problema:** el responsable ya autorizó la desvinculación, pero en la demo el protegido tiene que tocar «Confirmar desvinculación».

- **Alternativa A:** mantener la confirmación manual de la demo. Es simple, pero depende de que el menor la haga.
- **Alternativa B (recomendada para investigar):** el cliente Android consulta el backend, ve que el estado es `pending`, hace la baja técnica en el dispositivo y la confirma solo. Para eso hay que definir el orden de limpieza local, los reintentos idempotentes y cómo se comprueba que el token quedó revocado.

**A decidir:**

- ¿La confirmación es automática?
- ¿Cómo se evita que la confirmación se pierda si falla Internet?
- ¿Qué estado ve el responsable mientras la baja está en proceso?
- ¿Cómo se audita?

**Criterio de aceptación propuesto:** una solicitud legítima del responsable se completa cuando el dispositivo se vuelve a conectar, sin que el menor tenga que autorizarla y sin reutilizar credenciales revocadas.

---

## 5. D03 · Desvinculación pendiente que nunca se confirma

**Estado actual:** el backend deja la solicitud en `pending` y espera al protegido. No guarda cuándo se pidió la desvinculación ni ofrece una forma administrativa de resolver una baja que nunca se confirma.

- **Opción A:** esperar indefinidamente a que el dispositivo se reconecte. Mantiene el flujo actual, pero la solicitud puede quedar trabada para siempre.
- **Opción B (recomendada):** permitir que el responsable autenticado revoque explícitamente el token desde el backend, registrar quién lo hizo y cuándo, y aclarar en la UI que no se verificó que las reglas se hayan borrado del dispositivo.
- **Opción C:** que las solicitudes `pending` venzan solas. No se recomienda sin una política acordada.

**Cambios candidatos en el backend:**

- Guardar `unlink_requested_at`.
- Registro de auditoría (quién, cuándo, motivo).
- Separar el estado `local_confirmed` del `backend_revoked` cuando haga falta.
- Una ruta administrativa protegida.
- Idempotencia y reintentos.

**Casos relacionados:** restablecimiento de fábrica, cambio de teléfono o reinstalación de la app con un vínculo todavía activo. En todos se pierde el `device_token` local y el backend sigue mostrando el dispositivo como vinculado.

**A decidir:**

- ¿Existe la revocación forzada? ¿Cuándo se ofrece?
- ¿Qué mensaje muestra la UI?
- ¿Qué pasa si el dispositivo vuelve a aparecer con un token revocado?
- ¿Cómo se vuelve a vincular un equipo restablecido?

---

## 6. D02 · Dispositivos sin Internet, apagados o inactivos

**Problema:** que un dispositivo deje de comunicarse no prueba que se haya desinstalado la app. También puede pasar por modo avión, batería agotada, ahorro de energía, red caída o porque el sistema suspendió el proceso.

**Alternativas:**

- **A.** Actualizar `last_ping` cada vez que hay una comunicación válida.
- **B.** Enviar un heartbeat autenticado periódico.
- **C.** Combinar sincronización, heartbeat y una verificación cada vez que la app vuelve a primer plano.

**Propuesta:** seguir usando las reglas guardadas en el dispositivo (ya implementado, ver sección 1), registrar la hora de la última comunicación y mostrar «Sin conexión · última actividad: …» sin afirmar que la app fue desinstalada.

En Android, WorkManager sirve para tareas periódicas diferibles, pero no garantiza que se ejecuten en intervalos exactos. Un heartbeat no prueba que la protección haya estado activa todo el tiempo.

**A decidir:**

- Frecuencia de comunicación.
- Umbral para mostrar la advertencia.
- Tratamiento del horario nocturno.
- Tolerancia a cortes.
- Si se exige una prueba de que el filtrado está activo.
- Qué datos se recopilan (ver D12).

**Fuente:** [WorkManager](https://developer.android.com/topic/libraries/architecture/workmanager)

---

## 7. D06 · Notificaciones y mensajes técnicos

### Estado verificado en el código del backend

- `notification.services.js` usa `(process.env.NOTIFICATION_PROVIDER || 'mock').toLowerCase()`. Solo el valor `expo` activa `ExpoProvider`. Con `mock`, sin la variable o con cualquier otro valor, se usa `MockProvider`.
- `.env_example` trae `NOTIFICATION_PROVIDER=MOCK`, pero eso no dice qué está configurado en Render. **No está verificado qué proveedor usa producción.**
- `mock.provider.js` solo escribe en `console.log` y devuelve un envío simulado: no llega nada al teléfono.
- `expo.provider.js` valida los tokens de Expo y llama a `expo.sendPushNotificationsAsync`. El archivo tiene la nota «Pendiente configurar Frontend»: no está confirmado que las notificaciones lleguen a un dispositivo físico.
- Al iniciar una desvinculación, `device.services.js` intenta enviar un push silencioso `FORCE_UNLINK` si hay `push_token`. Con `mock` el envío es simulado. Con `expo`, los push silenciosos pueden llegar tarde o no llegar.

### Arquitectura recomendada

- La base de datos es la fuente de verdad. El push al responsable **complementa** la alerta guardada: si el envío falla, la alerta igual queda en el historial y en la campanita.
- Para el protegido, los mensajes técnicos (sincronización o `FORCE_UNLINK`) son una optimización, nunca el único disparador. La app tiene que consultar el estado en el backend al reconectarse.

### Notificaciones propuestas

| Evento                              | Nivel                              |
| ----------------------------------- | ---------------------------------- |
| Bloqueo de dominio                  | Crítica                            |
| Regla `alert`                       | Advertencia                        |
| Regla `log_only`                    | Sin aviso                          |
| Pérdida de comunicación prolongada  | Advertencia (diferenciada)         |
| Cambio de permisos / VPN            | Advertencia, según la evidencia    |
| Desvinculación completada           | Confirmación                       |

**A decidir:**

- Expo Push o FCM nativo.
- Tokens por sesión o por dispositivo.
- Permisos de notificación.
- Reintentos, tokens vencidos y deduplicación.
- Frecuencia máxima de alertas.
- Qué contenido se muestra con la pantalla bloqueada (ver D12).
- Qué hacer cuando un mensaje no llega.

**Siguiente paso verificable:**

- El responsable de backend revisa `NOTIFICATION_PROVIDER` en Render, sin compartir secretos.
- Se prueba un token real, el envío y la recepción en un Android físico.
- Se registran por separado tres resultados distintos: **alerta creada**, **pedido de push enviado** y **push recibido**.

**Archivos:** [notification.services.js](https://github.com/innovalab-protege-mas-backend/protege-mas-backend/blob/main/src/services/notifications/notification.services.js) · [mock.provider.js](https://github.com/innovalab-protege-mas-backend/protege-mas-backend/blob/main/src/services/notifications/providers/mock.provider.js) · [expo.provider.js](https://github.com/innovalab-protege-mas-backend/protege-mas-backend/blob/main/src/services/notifications/providers/expo.provider.js)

---

## 8. D05 · Filtrado real y alcance de la detección

**Estado actual:** en la demo web los dominios se evalúan en un simulador. No se intercepta tráfico real ni se detecta automáticamente cada vez que se abre una app como Instagram.

**Mecanismos a investigar en Android:**

- **`VpnService` (filtrado DNS / por dominio).** Hay que resolver el manejo de subdominios, las apps con tráfico cifrado o DNS sobre HTTPS, las apps en segundo plano y cómo se recupera el filtrado si se cae la VPN.
- **Servicio de Accesibilidad (detección por aplicación).** Permite saber qué app está en primer plano, que es el permiso que ya pide el onboarding. Tiene restricciones fuertes de Google Play (ver D11) y el usuario puede desactivarlo.

Hasta que no se valide un mecanismo nativo de detección de uso, no hay que prometer «alerta cada vez que abre Instagram».

**A decidir:**

- Alcance inicial: solo dominios, o también detección por aplicación.
- Expectativa de falsos positivos.
- Límites técnicos y permisos necesarios.

---

## 9. D07 · Reglas oficiales (LOTBA) y personalizadas

LOTBA actualiza periódicamente la lista oficial (`system`). La lista personalizada (`custom`) suma protección a nivel familiar.

**Ya implementado:**

- El backend experimental (commit `e9026a1`) rechaza con HTTP 400 cualquier regla personalizada que repita una de la lista oficial, tanto al crearla como al editarla. El frontend ya maneja ese error.
- El frontend evalúa primero la lista oficial (`LIST_PRIORITY`).

**Pendiente:**

- **Duplicados que ya existen en la base**, por ejemplo cuando LOTBA agrega después una regla que una familia ya tenía en su lista personalizada. `POST /events` usa `UNION ... LIMIT 1` sin `ORDER BY` en `event.services.js`: si hay duplicados, la acción que se aplica es arbitraria. El backend tiene que aplicar el mismo criterio que el frontend.
- Qué significan `block`, `alert` y `log_only` en las reglas oficiales. No hay evidencia en la base de que LOTBA haya cargado reglas oficiales con acción `alert`.
- Política de actualización, cómo se les muestran los cambios a los responsables y procedimiento de migración.

**Recomendación a debatir:** que las restricciones oficiales sean obligatorias si LOTBA así lo define, sin que una regla personalizada pueda debilitarlas, y con la misma política en frontend y backend.

---

## 10. D12 · Privacidad y retención de datos

**Problema:** el sistema guarda los dominios visitados por menores, eventos de bloqueo y datos de los dispositivos. Esto está alcanzado por la Ley 25.326 de Protección de Datos Personales y, si se publica en Google Play, por sus políticas para apps familiares.

**A decidir:**

- Qué datos se registran (dominio completo o solo categoría, `log_only`, heartbeats).
- Cuánto tiempo se guardan y cómo se borran.
- Qué se elimina al desvincular un dispositivo.
- Quién puede ver cada dato.
- Cómo se informa al protegido que está siendo supervisado.
- Consentimiento parental.
- Política de privacidad pública.
- Qué contenido muestran las notificaciones con la pantalla bloqueada.

---

## 11. D13 · Múltiples responsables por protegido

**Problema:** los casos de QA mencionan varios responsables, pero no hay una definición funcional.

**A decidir:**

- ¿Un protegido puede tener más de un responsable?
- ¿Cómo se invita a otro responsable?
- ¿Las listas personalizadas son por responsable o por protegido?
- ¿Quién puede pedir la desvinculación? ¿Alcanza con uno o se necesita el acuerdo de todos?
- ¿A quién se le envían las alertas?

---

## 12. D09 · Sincronización del backend entre repositorios

**Estado:** pendiente de ejecución y verificación.

Está previsto pasar al repositorio oficial del backend los cambios que hoy están en el repositorio experimental. Todavía no se hizo. Antes de considerar equivalentes a los dos backends hay que:

- Comparar ramas y commits.
- Revisar posibles conflictos.
- Probar los endpoints principales.
- Confirmar qué versión está desplegada en Render.

**Repositorios:** [protege-mas-backend](https://github.com/innovalab-protege-mas-backend/protege-mas-backend) (oficial) · [equipo2-control-parental](https://github.com/agustin-alamino97/equipo2-control-parental) (experimental)

---

## 13. D10 · Esquema físico de Supabase y diagrama entidad-relación

**Estado:** pendiente de relevamiento y validación.

La arquitectura documenta por ahora las entidades y sus relaciones funcionales. Falta relevar el modelo real de PostgreSQL en Supabase: tablas, columnas, tipos, claves primarias y foráneas, restricciones, índices, y las migraciones o scripts SQL que lo crearon. El esquema funcional ya dibujado **no** es un DER físico validado.

**Tareas:**

1. Relevar el esquema con permisos de solo lectura, sin compartir contraseñas ni claves.
2. Comparar tablas y columnas con las consultas del backend.
3. Armar el diagrama entidad-relación real.
4. Documentar divergencias o migraciones faltantes.
5. Incluir el DER validado en la documentación de arquitectura.

**Evidencia esperada:** una captura o exportación del esquema, o los scripts SQL, sin secretos.

---

## 14. D08 · Casos de QA para escenarios excepcionales

Estas pruebas se sugieren; **todavía no se ejecutaron**.

| #  | Caso                                                         | Relacionado con |
| -- | ------------------------------------------------------------ | --------------- |
| 1  | PIN de vinculación vencido o ya usado                        | Vinculación     |
| 2  | Solicitud de desvinculación con el protegido conectado       | D01             |
| 3  | Solicitud de desvinculación con el protegido apagado         | D01, D03        |
| 4  | Reconexión después de varios días                            | D01, D02        |
| 5  | Confirmación de desvinculación duplicada                     | D01             |
| 6  | Revocación administrativa sin confirmación local             | D03             |
| 7  | Rechazo de un token revocado                                 | D03             |
| 8  | Restablecimiento de fábrica o reinstalación con vínculo activo | D03           |
| 9  | Cambio de permisos (Accesibilidad, VPN, notificaciones)      | D04, D05        |
| 10 | VPN interrumpida                                             | D05             |
| 11 | Falta de heartbeat                                           | D02             |
| 12 | Falla del push con la alerta igualmente guardada             | D06             |
| 13 | Múltiples responsables                                       | D13             |
| 14 | Lista oficial actualizada que choca con una regla personalizada | D07          |

Para cada prueba, QA registra: precondiciones, pasos, resultado esperado, resultado observado, evidencia, fecha, entorno y estado.

---

## 15. Plantilla de registro de decisión

Copiar este bloque para cada decisión que se tome:

```
Decisión ID:
Alternativa aprobada:
Justificación:
Impacto técnico (Backend / Frontend / Android / QA):
Responsable de implementación:
Responsable de validación (QA):
Fecha objetivo:
Issue / PR / documento relacionado:
Estado:
Riesgos o temas dependientes:
```

---

## 16. Fuentes

- Backend oficial (desplegado en Render): https://github.com/innovalab-protege-mas-backend/protege-mas-backend
- Backend experimental y cambios de reglas: https://github.com/agustin-alamino97/equipo2-control-parental
- Frontend: https://github.com/PabloHD2024/BAProtege_Frontend
- Android VPN: https://developer.android.com/develop/connectivity/vpn
- Android DevicePolicyManager: https://developer.android.com/reference/android/app/admin/DevicePolicyManager
- Android WorkManager: https://developer.android.com/topic/libraries/architecture/workmanager

**Alcance de la verificación:** se revisó el código de los repositorios. No se verificaron credenciales ni la configuración real de Render, y no se hicieron pruebas en hardware Android.

---

## Registro de cambios

| Fecha      | Cambio                                                                                                                                                                                                                                                                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 30/11/2026 | Versión inicial: flujo actual, opciones Android, notificaciones y casos especiales. Se agregan la verificación de los proveedores mock/expo, la alternativa Device Owner, la sincronización del backend entre repositorios (D09) y el relevamiento del esquema de Supabase (D10).                                                         |
| 02/12/2026 | Se reorganiza como hoja de ruta post-MVP. Se integran las actualizaciones en cada decisión. Se agregan D11 (Google Play), D12 (privacidad), D13 (múltiples responsables), el impacto en Expo, Accesibilidad y fijar pantalla, iOS fuera de alcance, el estado del cache local de reglas y el detalle pendiente de D07. Se reemplazan nombres de personas por roles. |
