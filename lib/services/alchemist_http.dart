import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'alchemist_diagnostics.dart';
import 'diary_api.dart';
import 'network_routing.dart';

typedef AlchemistBytesResponse = ({
  int status,
  List<int> bytes,
  Map<String, String> headers,
});

/// Bounded response and keep-alive pool per HTTP override (native app / tests).
/// Cookies/authorization are not installed on the pool; each request is fresh.
class AlchemistHttp {
  const AlchemistHttp({
    this.responseTimeout = const Duration(seconds: 90),
    this.reuseConnections = true,
    this.routing,
  });
  final Duration responseTimeout;
  final bool reuseConnections;
  final NetworkRouting? routing;
  static final Map<HttpOverrides?, HttpClient> _clients = {};
  static int? _networkRevision;

  Future<DiaryResponse> request(
    String method,
    Uri uri,
    Map<String, String> headers,
    String? body, {
    int maxBytes = 2 * 1024 * 1024,
  }) async {
    final response = await requestBytes(
      method,
      uri,
      headers,
      bytes: body == null ? null : utf8.encode(body),
      envelope: body,
      maxBytes: maxBytes,
    );
    return DiaryResponse(
      response.status,
      utf8.decode(response.bytes),
      headers: response.headers,
    );
  }

  Future<AlchemistBytesResponse> requestBytes(
    String method,
    Uri uri,
    Map<String, String> headers, {
    List<int>? bytes,
    int maxBytes = 2 * 1024 * 1024,
    String? envelope,
  }) async {
    final route = routing == null
        ? await NetworkRouting.beginForDevice()
        : await routing!.begin();
    try {
    if (route != null && route.revision != _networkRevision) {
      // Retire idle keep-alives after a mode/network change. Existing requests
      // may finish; never replay a mutation whose outcome is unknown.
      for (final client in _clients.values) {
        client.close(force: false);
      }
      _clients.clear();
      _networkRevision = route.revision;
    }
    HttpClient create() => HttpClient()
      ..connectionTimeout = const Duration(seconds: 30)
      ..idleTimeout = const Duration(seconds: 30)
      ..maxConnectionsPerHost = 2;
    final client = reuseConnections
        ? _clients.putIfAbsent(HttpOverrides.current, create)
        : create();
    HttpClientRequest? request;
    final clock = Stopwatch()..start();
    String? trace, op;
    try {
      final m = envelope == null ? null : jsonDecode(envelope);
      if (m is Map) {
        trace = m['traceId'] as String?;
        op = m['operation'] as String?;
      }
    } catch (_) {}
    void measure(String phase) {
      if (trace != null && op != null) {
        AlchemistDiagnostics.instance.record(
          trace,
          op,
          phase,
          clock.elapsedMilliseconds,
        );
      }
    }

    try {
      request = await client
          .openUrl(method, uri)
          .timeout(const Duration(seconds: 30));
      measure('connect_including_dns_tls');
      request.followRedirects = false;
      headers.forEach(request.headers.set);
      if (bytes != null) {
        if (envelope == null) request.contentLength = bytes.length;
        request.add(bytes);
      }
      final response = await request.close().timeout(responseTimeout);
      measure('headers');
      final received = <int>[];
      await for (final chunk in response.timeout(const Duration(seconds: 30))) {
        if (received.length + chunk.length > maxBytes) {
          throw const DiaryApiException('Слишком большой ответ сервера');
        }
        received.addAll(chunk);
      }
      measure('body');
      return (
        status: response.statusCode,
        bytes: received,
        headers: {
          if (response.headers.value('location') case final String value)
            'location': value,
          if (response.headers.contentType?.mimeType case final String mime)
            'content-type': mime,
          for (final name in ['content-range', 'range', 'retry-after'])
            if (response.headers.value(name) case final String value)
              name: value,
        },
      );
    } catch (e) {
      request?.abort();
      rethrow;
    } finally {
      if (!reuseConnections) client.close(force: true);
    }
    } finally {
      await route?.end();
    }
  }
}
