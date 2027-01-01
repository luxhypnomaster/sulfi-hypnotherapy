import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../services/alchemist_http.dart';
import '../services/network_routing.dart';
import '../services/p22_staging_client.dart';

/// Public connectivity controls. A ready server does not imply authorization,
/// working Google Play Services, or confirmed compatibility with a given VPN.
class NetworkModePanel extends StatefulWidget {
  const NetworkModePanel({super.key});
  @override
  State<NetworkModePanel> createState() => _NetworkModePanelState();
}

class _NetworkModePanelState extends State<NetworkModePanel> {
  Map<String, dynamic>? state;
  bool busy = false;
  bool probing = false;
  bool cancelProbe = false;
  String? message;

  @override
  void initState() {
    super.initState();
    refresh();
  }

  Future<void> run(Future<void> Function() action) async {
    if (busy) return;
    setState(() { busy = true; message = null; });
    try {
      await action();
    } on PlatformException catch (e) {
      if (mounted) {
        setState(() => message = e.code == 'NETWORK_BUSY'
            ? 'Дождитесь завершения текущего запроса и повторите переключение.'
            : 'Android не применил сетевую настройку. Проверьте подключение и ограничения VPN.');
      }
    } catch (_) {
      if (mounted) {
        setState(() => message = 'Проверка соединения не завершена. Повторите после проверки сети.');
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> refresh() => run(() async {
    final value = await NetworkRouting.instance.status();
    if (mounted) setState(() => state = value);
  });

  Future<void> setMode(bool direct) => run(() async {
    final value = await NetworkRouting.instance.setMode(direct ? 'direct' : 'system');
    if (mounted) setState(() => state = value);
  });

  Future<void> setTransport(String mode) => run(() async {
    final value = await NetworkRouting.instance.setTransport(mode);
    if (mounted) setState(() => state = value);
  });

  Future<void> probe() => run(() async {
    final before = await NetworkRouting.instance.status();
    if (mounted) setState(() => state = before);
    if (before['ready'] != true) {
      if (mounted) setState(() => message = 'Нет доступной сети в выбранном режиме.');
      return;
    }
    String result;
    setState(() { probing = true; cancelProbe = false; });
    try {
      final reply = await runZoned(() => const AlchemistHttp(
        responseTimeout: Duration(seconds: 120), reuseConnections: false,
      ).request('GET', Uri.https(P22StagingClient.host, '/readyz'),
          const {'Cache-Control': 'no-store'}, null, maxBytes: 16384),
          zoneValues: {#alchemistInterrupted: () => cancelProbe || !mounted});
      result = reply.status == 200
          ? 'Сервер доступен через выбранный транспорт с TLS. Проверка не подтверждает вход, права или обход VPN.'
          : 'Сервер ответил HTTP ${reply.status}; готовность не подтверждена.';
    } catch (_) {
      result = cancelProbe ? 'Проверка отменена.' : 'Сервер недоступен в выбранном режиме: возможны ограничения сети, VPN, DNS или TLS.';
    }
    if (mounted) setState(() => probing = false);
    final after = await NetworkRouting.instance.status();
    if (mounted) {
      setState(() {
        state = after;
        message = before['revision'] == after['revision']
            ? result : 'Сеть изменилась во время проверки. Повторите проверку.';
      });
    }
  });

  String get description {
    final code = state?['state'];
    final route = switch (state?['transport']) {
      'wifi' => 'Wi-Fi', 'cellular' => 'мобильная сеть',
      'ethernet' => 'Ethernet', 'vpn' => 'VPN', _ => 'сеть не определена',
    };
    return switch (code) {
      'SYSTEM' => 'Системная сеть: $route.',
      'DIRECT_BOUND' => 'Android привязал приложение к сети: $route. Доступность сервера проверяется отдельно.',
      'NETWORK_BUSY' => 'Есть выполняющийся запрос. Повторите после его завершения.',
      'DIRECT_NETWORK_UNAVAILABLE' => 'Прямая сеть недоступна. Настройка сохранена; системная сеть автоматически не подставляется.',
      'NETWORK_OS_DENIED' => 'Прямое соединение ограничено Android или VPN.',
      _ => 'Подключение пока недоступно или не проверено.',
    };
  }

  List<String> get available => (state?['availableTransports'] as List?)?.cast<String>() ?? ['HTTPS', 'IROH'];
  List<String> get choices => {...available.map((id) => '${id}_ONLY'), 'AUTO',
    if (state?['transportMode'] is String) state!['transportMode'] as String}.toList();

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const Text('Сеть приложения', style: TextStyle(fontWeight: FontWeight.bold)),
      SwitchListTile(
        contentPadding: EdgeInsets.zero,
        title: const Text('Подключаться напрямую, без VPN, если Android это разрешает'),
        subtitle: const Text('Выключено: использовать системную сеть, включая активный VPN'),
        value: state?['mode'] == 'direct',
        onChanged: busy || state == null ? null : setMode,
      ),
      DropdownButton<String>(
        value: state?['transportMode'] as String? ?? 'HTTPS_ONLY',
        items: choices.map((mode) => DropdownMenuItem(
          value: mode, enabled: mode == 'AUTO' || available.any((id) => '${id}_ONLY' == mode),
          child: Text(mode == 'AUTO' ? 'Автоматически' :
            'Только ${mode.replaceFirst('_ONLY', '')}${available.any((id) => '${id}_ONLY' == mode) ? '' : ' (нет в сборке)'}'),
        )).toList(),
        onChanged: busy || state == null ? null : (value) {
          if (value != null) setTransport(value);
        },
      ),
      Text('Модули: ${available.join(', ')}; последний успешный: ${state?['lastSuccessfulTransport'] ?? 'NONE'}; '
          'результат выбора: ${state?['transportSelectionResult'] ?? 'NONE'}.'),
      Text('Активный транспорт: ${state?['activeTransport'] ?? 'UNKNOWN'}, '
          'путь Iroh: ${state?['irohPath'] ?? 'UNKNOWN'}, '
          'VPN: ${state?['vpnOnDefault'] == true ? 'активен' : 'не обнаружен'}.'),
      Text('Маршрут относительно VPN: ${state?['vpnRouteEvidence'] ?? 'UNKNOWN'}.'),
      if (state?['transportFailure'] != null)
        Text('Отказ: ${state?['transportFailure']}; выбор: ${state?['transportSwitchReason'] ?? 'NONE'}; '
            'закрытие Iroh: ${state?['irohCloseReason'] ?? 'NONE'}.'),
      Text(description),
      const Text(
        'VPN может запрещать прямое подключение. Google-вход использует также отдельные сервисы Google: этот переключатель не меняет их сеть.',
        style: TextStyle(fontSize: 12),
      ),
      if (message != null) Text(message!),
      Wrap(spacing: 8, children: [
        TextButton(onPressed: busy ? null : probe, child: const Text('Проверить сервер')),
        TextButton(onPressed: busy ? null : refresh, child: const Text('Обновить состояние сети')),
        if (probing) TextButton(onPressed: () => setState(() => cancelProbe = true), child: const Text('Отменить проверку')),
      ]),
      if (busy) const LinearProgressIndicator(),
    ],
  );
}
