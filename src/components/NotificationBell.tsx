import React, { useEffect, useState } from 'react';
import {
    ActivityIndicator,
    Modal,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Bell, CheckCheck, ChevronRight, Info, ShieldAlert, TriangleAlert, X } from 'lucide-react-native';
import { FIGMA_COLORS } from './FigmaScreen';
import { goToTab } from './ResponsibleTabs';
import type { BottomTabKey } from './BottomTabs';
import {
    markAlertRead,
    refreshAlerts,
    retainAlerts,
    useAlerts,
} from '../services/alertsStore';
import type { ProtectionAlert } from '../services/api';
import { eventLabel, severityMeta } from '../utils/alerts';
import { formatDateTime } from '../utils/format';
import { notify } from '../utils/notify';
import type { RootStackParamList } from '../navigation/types';

type NotificationBellProps = {
    /** Pantalla principal donde se muestra la campanita. */
    active: BottomTabKey;
    navigation: NativeStackNavigationProp<RootStackParamList, any>;
};

function SeverityIcon({ severity, color }: { severity: string; color: string }) {
    if (severity === 'critical') return <ShieldAlert color={color} size={18} />;
    if (severity === 'warning') return <TriangleAlert color={color} size={18} />;
    return <Info color={color} size={18} />;
}

function AlertItem({
    alert,
    marking,
    onMarkRead,
}: {
    alert: ProtectionAlert;
    marking: boolean;
    onMarkRead: () => void;
}) {
    const meta = severityMeta(alert.severity);
    const color = FIGMA_COLORS[meta.color];
    return (
        <View
            accessibilityLabel={`Alerta ${meta.label}${alert.read ? ', leída' : ', sin leer'}`}
            style={[styles.item, { borderLeftColor: color }, alert.read ? styles.itemRead : styles.itemUnread]}
        >
            <View style={styles.itemTop}>
                <SeverityIcon severity={alert.severity} color={color} />
                <Text style={[styles.severity, { color }]}>{meta.label}</Text>
                {!alert.read ? <View style={styles.unreadDot} /> : null}
                <Text style={styles.date}>{formatDateTime(alert.alert_time)}</Text>
            </View>
            <Text style={[styles.message, alert.read && styles.messageRead]}>{alert.message}</Text>
            <Text style={styles.meta}>
                {alert.device_name} · {eventLabel(alert.event_type)}
            </Text>
            {!alert.read ? (
                <TouchableOpacity
                    accessibilityRole="button"
                    disabled={marking}
                    onPress={onMarkRead}
                    style={styles.readButton}
                >
                    {marking ? (
                        <ActivityIndicator color={FIGMA_COLORS.primary} size="small" />
                    ) : (
                        <CheckCheck color={FIGMA_COLORS.primary} size={15} />
                    )}
                    <Text style={styles.readText}>Marcar como leída</Text>
                </TouchableOpacity>
            ) : null}
        </View>
    );
}

/**
 * Campanita de notificaciones del responsable. Muestra la cantidad de alertas sin leer y abre
 * un panel con las más recientes. Los datos vienen del backend (GET /events/alerts) y se
 * actualizan cada 15 segundos mientras la aplicación está activa.
 */
export default function NotificationBell({ active, navigation }: NotificationBellProps) {
    const insets = useSafeAreaInsets();
    const { alerts, unreadCount, unreadCapped, loading, error } = useAlerts();
    const [open, setOpen] = useState(false);
    const [markingId, setMarkingId] = useState<string | null>(null);

    // La consulta periódica corre mientras haya una campanita en pantalla
    useEffect(() => retainAlerts(), []);

    const badge = unreadCapped || unreadCount > 99 ? '99+' : String(unreadCount);

    const openPanel = () => {
        setOpen(true);
        void refreshAlerts(); // al abrir se muestran datos recientes
    };

    const handleMarkRead = async (alert: ProtectionAlert) => {
        setMarkingId(alert.id);
        try {
            await markAlertRead(alert.id);
        } catch (e: any) {
            notify('No se pudo marcar la alerta como leída', e?.message);
        } finally {
            setMarkingId(null);
        }
    };

    const openHistory = () => {
        setOpen(false);
        goToTab(navigation, active, 'history');
    };

    return (
        <>
            <TouchableOpacity
                accessibilityLabel={
                    unreadCount > 0
                        ? `Notificaciones, ${unreadCapped ? 'más de 99' : unreadCount} sin leer`
                        : 'Notificaciones, sin alertas nuevas'
                }
                accessibilityRole="button"
                onPress={openPanel}
                style={styles.bell}
            >
                <Bell color={FIGMA_COLORS.surface} size={22} />
                {unreadCount > 0 ? (
                    <View style={styles.badge}>
                        <Text style={styles.badgeText}>{badge}</Text>
                    </View>
                ) : null}
            </TouchableOpacity>

            <Modal animationType="fade" onRequestClose={() => setOpen(false)} transparent visible={open}>
                <View style={styles.overlay}>
                    {/* El fondo cierra el panel; va ANTES del panel para no capturar sus toques */}
                    <Pressable
                        accessibilityLabel="Cerrar notificaciones"
                        onPress={() => setOpen(false)}
                        style={StyleSheet.absoluteFill}
                    />
                    <View style={[styles.panel, { top: insets.top + 62 }]}>
                        <View style={styles.panelHeader}>
                            <View style={styles.flex}>
                                <Text style={styles.panelTitle}>Notificaciones</Text>
                                <Text style={styles.panelSubtitle}>
                                    {unreadCount > 0
                                        ? `${unreadCapped ? 'Más de 99' : unreadCount} sin leer`
                                        : 'No hay alertas sin leer'}
                                </Text>
                            </View>
                            {loading ? <ActivityIndicator color={FIGMA_COLORS.primary} size="small" /> : null}
                            <TouchableOpacity
                                accessibilityLabel="Cerrar"
                                accessibilityRole="button"
                                onPress={() => setOpen(false)}
                                style={styles.close}
                            >
                                <X color={FIGMA_COLORS.muted} size={20} />
                            </TouchableOpacity>
                        </View>

                        {error ? <Text style={styles.error}>{error}</Text> : null}

                        <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
                            {alerts.length === 0 ? (
                                <Text style={styles.empty}>
                                    {loading ? 'Cargando alertas…' : 'Todavía no hay alertas.'}
                                </Text>
                            ) : (
                                alerts.map(alert => (
                                    <AlertItem
                                        key={alert.id}
                                        alert={alert}
                                        marking={markingId === alert.id}
                                        onMarkRead={() => handleMarkRead(alert)}
                                    />
                                ))
                            )}
                        </ScrollView>

                        {active !== 'history' ? (
                            <TouchableOpacity accessibilityRole="button" onPress={openHistory} style={styles.footer}>
                                <Text style={styles.footerText}>Ver historial completo</Text>
                                <ChevronRight color={FIGMA_COLORS.primary} size={18} />
                            </TouchableOpacity>
                        ) : null}
                    </View>
                </View>
            </Modal>
        </>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    bell: { alignItems: 'center', justifyContent: 'center', minHeight: 38, width: 38 },
    badge: {
        alignItems: 'center',
        backgroundColor: FIGMA_COLORS.danger,
        borderColor: FIGMA_COLORS.primary,
        borderRadius: 9,
        borderWidth: 1.5,
        height: 18,
        justifyContent: 'center',
        minWidth: 18,
        paddingHorizontal: 3,
        position: 'absolute',
        right: 0,
        top: 2,
    },
    badgeText: { color: FIGMA_COLORS.surface, fontSize: 10, fontWeight: '800' },
    overlay: { flex: 1 },
    panel: {
        alignSelf: 'flex-end',
        backgroundColor: FIGMA_COLORS.surface,
        borderColor: FIGMA_COLORS.border,
        borderRadius: 16,
        borderWidth: 1,
        left: 12,
        maxHeight: '75%',
        maxWidth: 420,
        position: 'absolute',
        right: 12,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.18,
        shadowRadius: 14,
        elevation: 8,
    },
    panelHeader: { alignItems: 'center', flexDirection: 'row', gap: 10, padding: 14, paddingBottom: 8 },
    panelTitle: { color: FIGMA_COLORS.text, fontSize: 17, fontWeight: '800' },
    panelSubtitle: { color: FIGMA_COLORS.muted, fontSize: 12, marginTop: 2 },
    close: { alignItems: 'center', height: 32, justifyContent: 'center', width: 32 },
    error: { color: FIGMA_COLORS.danger, fontSize: 12, paddingHorizontal: 14, paddingBottom: 6 },
    list: { flexGrow: 0 },
    empty: { color: FIGMA_COLORS.muted, fontSize: 13, paddingHorizontal: 14, paddingVertical: 24, textAlign: 'center' },
    item: {
        borderLeftWidth: 4,
        borderTopColor: FIGMA_COLORS.border,
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 14,
        paddingVertical: 11,
    },
    itemUnread: { backgroundColor: FIGMA_COLORS.softPurple },
    itemRead: { opacity: 0.6 },
    itemTop: { alignItems: 'center', flexDirection: 'row', gap: 6 },
    severity: { fontSize: 12, fontWeight: '800' },
    unreadDot: { backgroundColor: FIGMA_COLORS.danger, borderRadius: 4, height: 8, width: 8 },
    date: { color: FIGMA_COLORS.muted, flex: 1, fontSize: 11, textAlign: 'right' },
    message: { color: FIGMA_COLORS.text, fontSize: 13, fontWeight: '600', lineHeight: 19, marginTop: 6 },
    messageRead: { fontWeight: '400' },
    meta: { color: FIGMA_COLORS.muted, fontSize: 12, marginTop: 4 },
    readButton: { alignItems: 'center', flexDirection: 'row', gap: 6, marginTop: 8 },
    readText: { color: FIGMA_COLORS.primary, fontSize: 12, fontWeight: '700' },
    footer: {
        alignItems: 'center',
        borderTopColor: FIGMA_COLORS.border,
        borderTopWidth: StyleSheet.hairlineWidth,
        flexDirection: 'row',
        gap: 4,
        justifyContent: 'center',
        paddingVertical: 13,
    },
    footerText: { color: FIGMA_COLORS.primary, fontSize: 14, fontWeight: '700' },
});
