import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_http.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/network_routing.dart';
import 'package:sulfi_hypnotherapy/ui/network_mode_panel.dart';

class _RealHttpOverrides extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('ru.sulfi/device_files');
  final calls = <MethodCall>[];
  var mode = 'system';
  var transportMode = 'HTTPS_ONLY';
  int? proxyPort;
  String? selectedId;
  var modules = ['HTTPS', 'IROH'];
  var blocked = false;
  Map<String, dynamic> state() => {
    'mode': mode, 'state': mode == 'direct' ? 'DIRECT_NETWORK_UNAVAILABLE' : 'SYSTEM',
    'ready': mode != 'direct', 'revision': mode == 'direct' ? 2 : 1,
    'transport': 'vpn', 'transportMode': transportMode,
    'availableTransports': modules, 'lastSuccessfulTransport': 'HTTPS', 'transportSelectionResult': 'SELECTED',
    'transportFailure': 'CONNECT_FAILED', 'transportSwitchReason': 'READINESS_SELECTED',
    'irohCloseReason': 'TERMINAL_FAILURE',
  };
  setUp(() {
    calls.clear(); mode = 'system'; blocked = false; transportMode = 'HTTPS_ONLY'; proxyPort = null; selectedId = null; modules = ['HTTPS', 'IROH'];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
      calls.add(call);
      switch (call.method) {
        case 'network.status': return state();
        case 'network.set':
          if (blocked) throw PlatformException(code: 'NETWORK_BUSY');
          mode = call.arguments as String; return state();
        case 'network.setTransport':
          transportMode = call.arguments as String; return state();
        case 'network.select': return {'transportId': selectedId ?? (proxyPort == null ? 'HTTPS' : 'IROH'), 'proxyPort': proxyPort, 'proxyPassword': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'};
        case 'network.success': return null;
        case 'network.failure': return null;
        case 'network.begin':
          if (blocked) throw PlatformException(code: 'NETWORK_BUSY');
          return {...state(), 'lease': 71};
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

  test('HTTP retires old route pools, releases failures, never replays mutations', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    final ports = <int>[];
    var requests = 0;
    server.listen((request) async {
      requests++;
      ports.add(request.connectionInfo!.remotePort);
      await request.drain<void>();
      request.response.statusCode = 503;
      await request.response.close();
    });
    final url = Uri.parse('http://127.0.0.1:${server.port}/mutation');
    const transport = AlchemistHttp(routing: NetworkRouting());
    try {
      expect((await transport.request('POST', url, {}, '{}')).status, 503);
      expect(requests, 1);
      await transport.request('POST', url, {}, '{}');
      expect(ports[0], ports[1]);
      await NetworkRouting.instance.setMode('direct');
      await transport.request('POST', url, {}, '{}');
      expect(ports[2], isNot(ports[1]));
      expect(requests, 3);
      blocked = true;
      await expectLater(transport.request('POST', url, {}, '{}'),
          throwsA(isA<SocketException>()));
      expect(requests, 3); // rejected before socket creation
      blocked = false;
      await expectLater(transport.request('GET', Uri.parse('invalid://host'), {}, null),
          throwsA(anything));
      expect(calls.where((c) => c.method == 'network.end').length, 4);
    } finally {
      await server.close(force: true);
    }
    }, _RealHttpOverrides());
  });

  test('HTTPS_ONLY obtains native transport selection before opening ONREZA request', () async {
    final lease = await NetworkRouting.instance.begin();
    expect(lease.transportMode, 'HTTPS_ONLY');
    expect(await lease.selectProxy!(Uri.https('protocol22-staging-protokol22.onreza.app', '/')), isNull);
    expect(calls.where((c) => c.method == 'network.select').length, 1);
    await lease.end();
  });

  test('forced Iroh fails closed when native dispatcher returns no tunnel', () async {
    await NetworkRouting.instance.setTransport('IROH_ONLY');
    const transport = AlchemistHttp(routing: NetworkRouting());
    await expectLater(
      transport.request('POST', Uri.https('protocol22-staging-protokol22.onreza.app', '/mutation'), {}, '{}'),
      throwsA(isA<SocketException>()),
    );
    expect(calls.where((c) => c.method == 'network.select').length, 1);
    expect(calls.where((c) => c.method == 'network.end').length, 1);
  });

  test('forced Iroh cannot masquerade as direct HTTPS even with matching id', () async {
    transportMode = 'IROH_ONLY';
    selectedId = 'IROH';
    final lease = await NetworkRouting.instance.begin();
    await expectLater(lease.selectProxy!(Uri.https('protocol22-staging-protokol22.onreza.app', '/')),
        throwsA(isA<SocketException>()));
    await lease.end();
  });

  test('forced Iroh sends authenticated CONNECT and no mutation to refused proxy', () async {
    await HttpOverrides.runWithHttpOverrides(() async {
      final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
      proxyPort = server.port;
      await NetworkRouting.instance.setTransport('IROH_ONLY');
      final requests = <String>[];
      final sockets = <Socket>[];
      server.listen((socket) {
        sockets.add(socket);
        var header = '';
        socket.cast<List<int>>().transform(utf8.decoder).listen((data) async {
          header += data;
          if (!header.contains('\r\n\r\n')) return;
          requests.add(header);
          if (!header.toLowerCase().contains('proxy-authorization: basic ')) {
            socket.write('HTTP/1.1 407 Proxy Authentication Required\r\n'
              'Proxy-Authenticate: Basic realm="alchemic-loopback"\r\n'
              'Connection: close\r\nContent-Length: 0\r\n\r\n');
          } else {
            socket.write('HTTP/1.1 502 Bad Gateway\r\n'
              'Connection: close\r\nContent-Length: 0\r\n\r\n');
          }
          await socket.flush();
          await socket.close();
        });
      });
      try {
        await expectLater(const AlchemistHttp(routing: NetworkRouting(), reuseConnections: false)
          .request('POST', Uri.https('protocol22-staging-protokol22.onreza.app', '/mutation'),
            {'Authorization': 'Bearer fixture'}, '{}'), throwsA(anything));
        expect(requests, isNotEmpty);
        expect(requests.every((h) => h.startsWith('CONNECT protocol22-staging-protokol22.onreza.app:443 ')), isTrue);
        expect(requests.any((h) => h.toLowerCase().contains('proxy-authorization: basic ')), isTrue);
        expect(requests.any((h) => h.contains('Bearer fixture') || h.contains('/mutation')), isFalse);
      } finally {
        for (final socket in sockets) { socket.destroy(); }
        await server.close();
      }
    }, _RealHttpOverrides());
  });

  test('new registered transport uses the same authenticated route contract', () async {
    modules = ['HTTPS', 'THIRD'];
    transportMode = 'AUTO';
    selectedId = 'THIRD';
    proxyPort = 12345;
    final lease = await NetworkRouting.instance.begin();
    final selected = await lease.selectProxy!(Uri.https('protocol22-staging-protokol22.onreza.app', '/'));
    expect(selected?.port, 12345);
    await lease.end();
  });

  testWidgets('absent Iroh is not offered and a persisted forced mode stays visible', (tester) async {
    modules = ['HTTPS'];
    transportMode = 'IROH_ONLY';
    await tester.pumpWidget(const MaterialApp(home: Scaffold(
      body: SingleChildScrollView(child: NetworkModePanel()))));
    await tester.pumpAndSettle();
    expect(find.text('Только IROH (нет в сборке)'), findsOneWidget);
    expect(find.textContaining('Модули: HTTPS;'), findsOneWidget);
    expect(transportMode, 'IROH_ONLY');
  });

  test('Android network refusal uses the existing retryable queue policy', () async {
    blocked = true;
    try {
      await NetworkRouting.instance.begin();
      fail('A refused network must not obtain a request lease');
    } on SocketException catch (error) {
      expect(AlchemistFailure.from(error).retryable, isTrue);
      expect(AlchemistFailure.from(error).code, 'NETWORK_DNS_OR_SOCKET');
    }
    expect(calls.where((c) => c.method == 'network.end'), isEmpty);
  });

  testWidgets('network mode and diagnostics are usable without an account', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: Scaffold(
      body: SingleChildScrollView(child: NetworkModePanel()))));
    await tester.pumpAndSettle();
    expect(find.text('Сеть приложения'), findsOneWidget);
    expect(find.text('Проверить сервер'), findsOneWidget);
    expect(find.textContaining('закрытие Iroh: TERMINAL_FAILURE'), findsOneWidget);
    expect(find.textContaining('Модули: HTTPS, IROH; последний успешный: HTTPS'), findsOneWidget);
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
