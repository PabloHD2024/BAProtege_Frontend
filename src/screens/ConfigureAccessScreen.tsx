import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { CheckCircle2 } from 'lucide-react-native';
import Button from '../components/Button';
import { FigmaScreen, PageTitle, SurfaceCard, FIGMA_COLORS } from '../components';
import { api, pairingApi, type Device } from '../services/api';
import { formatTime } from '../utils/format';
import { notify } from '../utils/notify';
import {
    computeExpiryMs,
    findNewlyLinked,
    snapshotDevices,
    type DeviceBaseline,
} from '../utils/pairing';
import type { AppScreenProps } from '../navigation/types';

/** Cada cuánto se consulta si el dispositivo ya se vinculó mientras el PIN está activo. */
const POLL_MS = 3000;

type Phase = 'idle' | 'waiting' | 'linked' | 'expired';
type CheckResult = 'found' | 'none' | 'busy';

export default function ConfigureAccessScreen({ navigation }: AppScreenProps<'ConfigureAccess'>) {
    const [phase, setPhase] = useState<Phase>('idle');
    const [pin, setPin] = useState('');
    const [deadline, setDeadline] = useState<number | null>(null);
    const [linkedDevice, setLinkedDevice] = useState<Device | null>(null);
    const [generating, setGenerating] = useState(false);
    const [checking, setChecking] = useState(false);
    const [checkMessage, setCheckMessage] = useState<string | null>(null);

    // Dispositivos que ya existían al generar el PIN: sirven para reconocer SOLO la vinculación nueva
    const baseline = useRef<DeviceBaseline>({});
    // Identifica el PIN vigente: una respuesta tardía de un PIN anterior se descarta
    const runId = useRef(0);
    const inFlight = useRef(false);

    // Consulta GET /devices y busca la vinculación posterior a la generación del PIN
    const checkLinked = useCallback(async (manual: boolean): Promise<CheckResult> => {
        if (inFlight.current) return 'busy';
        inFlight.current = true;
        const id = runId.current;
        if (manual) {
            setChecking(true);
            setCheckMessage(null);
        }
        try {
            const devices = await api.getDevices();
            if (id !== runId.current) return 'none';
            const found = findNewlyLinked(baseline.current, devices);
            if (found) {
                setLinkedDevice(found);
                setPhase('linked');
                return 'found';
            }
            if (manual) {
                setCheckMessage(
                    'Todavía no se detectó la vinculación. Verificá que el código se haya ingresado en el dispositivo protegido.'
                );
            }
        } catch (e: any) {
            // En la consulta automática los fallos se ignoran: se reintenta en el próximo ciclo
            if (manual && id === runId.current) {
                setCheckMessage(`No se pudo comprobar la vinculación: ${e?.message || 'error de conexión'}.`);
            }
        } finally {
            inFlight.current = false;
            if (manual) setChecking(false);
        }
        return 'none';
    }, []);

    // Mientras se espera: consulta periódica + vencimiento del PIN. Se detiene al confirmarse la
    // vinculación, al vencer el código o cuando se sale de la pantalla (o se pierde el foco).
    useFocusEffect(
        useCallback(() => {
            if (phase !== 'waiting' || deadline === null) return undefined;
            let cancelled = false;

            const expire = async () => {
                // Última comprobación al vencer, por si la vinculación ocurrió justo antes
                for (let i = 0; i < 10 && inFlight.current; i++) {
                    await new Promise(resolve => setTimeout(resolve, 200));
                }
                const result = await checkLinked(false);
                if (!cancelled && result !== 'found') setPhase('expired');
            };

            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                expire();
                return () => {
                    cancelled = true;
                };
            }

            const timeout = setTimeout(expire, remaining);
            const interval = setInterval(() => checkLinked(false), POLL_MS);
            checkLinked(false); // al entrar o volver a la pantalla
            return () => {
                cancelled = true;
                clearTimeout(timeout);
                clearInterval(interval);
            };
        }, [phase, deadline, checkLinked])
    );

    const generarCodigo = async () => {
        setGenerating(true);
        setCheckMessage(null);
        const id = ++runId.current;
        try {
            // Foto de los dispositivos ANTES de mostrar el código, para no confundir la
            // vinculación nueva con dispositivos que ya estaban vinculados.
            const before = await api.getDevices();
            const response = await pairingApi.generatePairingCode();
            if (id !== runId.current) return;

            baseline.current = snapshotDevices(before);
            setPin(response.code);
            setDeadline(computeExpiryMs(response.expiresAt, Date.now()));
            setLinkedDevice(null);
            setPhase('waiting');
        } catch (error: any) {
            notify('No se pudo generar el código', error.message || 'Intentá de nuevo.');
        } finally {
            setGenerating(false);
        }
    };

    const resetToIdle = () => {
        runId.current += 1;
        setPin('');
        setDeadline(null);
        setLinkedDevice(null);
        setCheckMessage(null);
        setPhase('idle');
    };

    return (
        <FigmaScreen onBack={() => navigation.goBack()}>
            <PageTitle
                title="Vincular dispositivo"
                subtitle="Generá un código temporal e ingresalo en el dispositivo protegido."
            />

            {phase === 'idle' ? (
                <Button
                    label={generating ? 'Generando código...' : 'Generar código de acceso'}
                    disabled={generating}
                    onPress={generarCodigo}
                />
            ) : null}

            {phase === 'waiting' ? (
                <>
                    <SurfaceCard style={styles.pinCard}>
                        <Text style={styles.label}>Código de vinculación</Text>
                        <Text style={styles.pin}>{pin}</Text>
                        <Text style={styles.note}>
                            Ingresalo en el dispositivo protegido. Es de un solo uso
                            {deadline ? ` y vence a las ${formatTime(deadline)}` : ''}.
                        </Text>
                    </SurfaceCard>

                    <View style={styles.waiting}>
                        <ActivityIndicator color={FIGMA_COLORS.primary} size="small" />
                        <Text style={styles.waitingText}>
                            Esperando que el dispositivo protegido ingrese el código…
                        </Text>
                    </View>
                    {checkMessage ? <Text style={styles.message}>{checkMessage}</Text> : null}

                    <View style={styles.actions}>
                        <Button
                            label={checking ? 'Comprobando...' : 'Comprobar vinculación'}
                            disabled={checking}
                            onPress={() => checkLinked(true)}
                        />
                        <Button
                            label={generating ? 'Generando código...' : 'Generar nuevo código'}
                            variant="outline"
                            disabled={generating}
                            onPress={generarCodigo}
                        />
                    </View>
                </>
            ) : null}

            {phase === 'linked' ? (
                <>
                    <SurfaceCard style={styles.successCard}>
                        <CheckCircle2 color={FIGMA_COLORS.positive} size={56} strokeWidth={1.8} />
                        <Text style={styles.successTitle}>Dispositivo vinculado correctamente</Text>
                        {linkedDevice?.alias_name ? (
                            <Text style={styles.deviceName}>{linkedDevice.alias_name}</Text>
                        ) : null}
                        <Text style={styles.note}>El código utilizado ya no es válido.</Text>
                    </SurfaceCard>
                    <View style={styles.actions}>
                        <Button label="Ver dispositivos" onPress={() => navigation.navigate('Devices')} />
                        <Button label="Vincular otro dispositivo" variant="outline" onPress={resetToIdle} />
                    </View>
                </>
            ) : null}

            {phase === 'expired' ? (
                <>
                    <SurfaceCard style={styles.expiredCard}>
                        <Text style={styles.expiredTitle}>El código venció</Text>
                        <Text style={styles.note}>
                            No se detectó ninguna vinculación con ese código. Generá uno nuevo para volver a
                            intentarlo.
                        </Text>
                    </SurfaceCard>
                    <View style={styles.actions}>
                        <Button
                            label={generating ? 'Generando código...' : 'Generar nuevo código'}
                            disabled={generating}
                            onPress={generarCodigo}
                        />
                        <Button label="Ver dispositivos" variant="outline" onPress={() => navigation.navigate('Devices')} />
                    </View>
                </>
            ) : null}
        </FigmaScreen>
    );
}

const styles = StyleSheet.create({
    pinCard: { alignItems: 'center', backgroundColor: FIGMA_COLORS.softPurple, marginBottom: 14 },
    label: { color: FIGMA_COLORS.muted, fontSize: 13, fontWeight: '600', marginBottom: 8 },
    pin: {
        color: FIGMA_COLORS.primary,
        fontSize: 48,
        fontWeight: '800',
        letterSpacing: 10,
        marginBottom: 10,
    },
    note: { color: FIGMA_COLORS.muted, fontSize: 13, lineHeight: 19, textAlign: 'center' },
    waiting: { alignItems: 'center', flexDirection: 'row', gap: 10, justifyContent: 'center', marginBottom: 6 },
    waitingText: { color: FIGMA_COLORS.muted, flexShrink: 1, fontSize: 13 },
    message: { color: FIGMA_COLORS.warning, fontSize: 12, lineHeight: 18, marginTop: 8, textAlign: 'center' },
    actions: { gap: 10, marginTop: 16 },
    successCard: { alignItems: 'center', backgroundColor: FIGMA_COLORS.positiveSoft, gap: 6 },
    successTitle: { color: FIGMA_COLORS.text, fontSize: 20, fontWeight: '800', textAlign: 'center' },
    deviceName: { color: FIGMA_COLORS.positive, fontSize: 16, fontWeight: '700' },
    expiredCard: { alignItems: 'center', gap: 6 },
    expiredTitle: { color: FIGMA_COLORS.danger, fontSize: 18, fontWeight: '800' },
});
