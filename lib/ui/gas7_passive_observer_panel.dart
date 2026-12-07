import 'dart:async';
import 'package:flutter/material.dart';

/// Isolated presentation for existing ADM block 7; caller supplies the
/// independently authorized cache-only GAS7 read and current identity fence.
class Gas7PassiveObserverPanel extends StatefulWidget {
  const Gas7PassiveObserverPanel({super.key, required this.read, required this.allowed, required this.identityFence, required this.targetRef});
  final Future<Map<String, dynamic>> Function() read;
  final bool Function() allowed;
  final Object? Function() identityFence;
  final String targetRef;
  @override
  State<Gas7PassiveObserverPanel> createState() => _Gas7PassiveObserverPanelState();
}
class _Gas7PassiveObserverPanelState extends State<Gas7PassiveObserverPanel> {
  Map<String, dynamic>? _value;
  Object? _fence;
  Timer? _expiry;
  bool _busy = false;
  bool _failed = false;
  @override
  void dispose() { _expiry?.cancel(); super.dispose(); }
  @override
  void didUpdateWidget(covariant Gas7PassiveObserverPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.allowed() || _fence != widget.identityFence() || oldWidget.targetRef != widget.targetRef) { _expiry?.cancel(); _value = null; _failed = false; }
  }
  Future<void> _refresh() async {
    if (_busy || !widget.allowed()) return;
    final fence = widget.identityFence();
    final target = widget.targetRef;
    _expiry?.cancel();
    setState(() { _busy = true; _failed = false; _value = null; });
    try {
      // Interactive nonce-bound Google proof may need foreground user time;
      // the client itself still bounds each HTTP operation to 15 seconds.
      final value = await widget.read().timeout(const Duration(seconds: 160));
      if (!mounted || !widget.allowed() || fence != widget.identityFence() || target != widget.targetRef) return;
      if (value['version'] != 1 || value['mode'] != 'PASSIVE' || value['targetRef'] != target) throw const FormatException('OBSERVER_PROJECTION');
      setState(() { _fence = fence; _value = value; });
      final expiry = value['validUntil'];
      final observed = value['observedAt'];
      final now = DateTime.now().millisecondsSinceEpoch;
      if (expiry is int && observed is int && observed <= now && expiry > now && expiry - observed <= 3600000) {
        _expiry = Timer(Duration(milliseconds: expiry-now), () { if (mounted) setState(() { _value = null; }); });
      }
    } catch (_) { if (mounted && widget.allowed() && fence == widget.identityFence() && target == widget.targetRef) setState(() => _failed = true); }
    finally { if (mounted) setState(() => _busy = false); }
  }
  @override
  Widget build(BuildContext context) {
    if (!widget.allowed()) return const SizedBox.shrink();
    final v = _fence == widget.identityFence() ? _value : null;
    final now = DateTime.now().millisecondsSinceEpoch;
    final observed = v?['observedAt']; final expiry = v?['validUntil'];
    final source = v?['source'];
    final fresh = observed is int && expiry is int && observed <= now && expiry > now && expiry - observed <= 3600000 && const ['PROVIDER','KV','MAINTENANCE'].contains(source);
    final state = fresh ? v?['state'] : 'UNKNOWN';
    final label = switch (state) {'HEALTHY' => 'Готовность подтверждена', 'RUNNING_UNVERIFIED' => 'Запущен, готовность не подтверждена', 'SLEEPING' => 'Штатный сон', 'RECOVERING' => 'Восстановление провайдером', 'FAILED' => 'Подтверждённый сбой', _ => 'Состояние неизвестно'};
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const Text('GAS7 · пассивный наблюдатель', style: TextStyle(fontWeight: FontWeight.bold)),
      Text(_failed ? 'Наблюдение недоступно' : label),
      if (fresh) Text('Источник: ${source == 'PROVIDER' ? 'Провайдер' : source == 'KV' ? 'KV' : 'Диагностика'} · ${DateTime.fromMillisecondsSinceEpoch(observed as int).toLocal()}'),
      if (fresh && v?['serving'] == 'ACTIVE_REVISION_CONFIRMED') const Text('Развёртывание: активная редакция подтверждена'),
      if (fresh && v?['serving'] == 'ACTIVATION_UNCONFIRMED') const Text('Развёртывание: активная редакция не подтверждена'),
      if (fresh && state == 'FAILED' && v?['notice'] is Map && (v!['notice'] as Map)['kind'] == 'CONFIRMED_FAILURE') const Text('Уведомление: обнаружен подтверждённый сбой'),
      OutlinedButton(onPressed: _busy ? null : _refresh, child: Text(_busy ? 'Чтение…' : 'Обновить показания')),
      const Text('Только наблюдение. Автоматическое восстановление отключено.'),
    ]);
  }
}
