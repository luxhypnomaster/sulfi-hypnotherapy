import 'package:flutter/services.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/network_routing.dart';
import 'package:sulfi_hypnotherapy/ui/network_mode_panel.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('ru.sulfi/device_files');
  final calls = <MethodCall>[];
  var mode = 'system';
  var blocked = false;
  Map<String, dynamic> state() => {
    'mode': mode, 'state': mode == 'direct' ? 'DIRECT_NETWORK_UNAVAILABLE' : 'SYSTEM',
    'ready': mode != 'direct', 'revision': mode == 'direct' ? 2 : 1,
    'transport': 'vpn',
  };
  setUp(() {
    calls.clear(); mode = 'system'; blocked = false;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      switch (call.method) {
        case 'network.status': return state();
        case 'network.set':
          if (blocked) throw PlatformException(code: 'NETWORK_BUSY');
          mode = call.arguments as String; return state();
        case 'network.begin': return {...state(), 'lease': 71};
        case 'network.end': return null;
      }
      throw MissingPluginException();
    });
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null);
  });

  test('each engine obtains native persisted state; lease is released once', () async {
    const first = NetworkRouting();
    const headless = NetworkRouting();
    await first.setMode('direct');
    expect((await headless.status())['mode'], 'direct');
    final lease = await headless.begin();
    expect(lease.revision, 2);
    await lease.end(); await lease.end();
    expect(calls.where((c) => c.method == 'network.end').length, 1);
    expect(calls.last.arguments, 71);
    expect(calls.every((c) => c.method.startsWith('network.')), isTrue);
  });

  testWidgets('network mode and diagnostics are usable without an account', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: Scaffold(
      body: SingleChildScrollView(child: NetworkModePanel()))));
    await tester.pumpAndSettle();
    expect(find.text('Сеть приложения'), findsOneWidget);
    expect(find.text('Проверить сервер'), findsOneWidget);
    await tester.tap(find.byType(SwitchListTile));
    await tester.pumpAndSettle();
    expect(mode, 'direct');
    expect(find.textContaining('Прямая сеть недоступна.'), findsOneWidget);
    await tester.tap(find.text('Проверить сервер'));
    await tester.pumpAndSettle();
    expect(find.text('Нет доступной сети в выбранном режиме.'), findsOneWidget);
    expect(calls.where((c) => c.method == 'network.begin'), isEmpty);
  });

  testWidgets('busy transfer keeps current mode and shows actionable message', (tester) async {
    blocked = true;
    await tester.pumpWidget(const MaterialApp(home: Scaffold(
      body: SingleChildScrollView(child: NetworkModePanel()))));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(SwitchListTile));
    await tester.pumpAndSettle();
    expect(mode, 'system');
    expect(find.textContaining('Дождитесь завершения'), findsOneWidget);
  });
}
