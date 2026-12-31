import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';

/// Process-wide Android routing; each engine reads the native persisted mode.
/// This is a network policy lease, never an identity or authorization lease.
class NetworkRouting {
  const NetworkRouting({this.channel = const MethodChannel('ru.sulfi/device_files')});
  final MethodChannel channel;
  static const instance = NetworkRouting();

  Future<Map<String, dynamic>> status() async =>
      await channel.invokeMapMethod<String, dynamic>('network.status') ??
      (throw const FormatException('NETWORK_STATUS_INVALID'));

  Future<Map<String, dynamic>> setMode(String mode) async =>
      await channel.invokeMapMethod<String, dynamic>('network.set', mode) ??
      (throw const FormatException('NETWORK_STATUS_INVALID'));

  Future<Map<String, dynamic>> setTransport(String mode) async =>
      await channel.invokeMapMethod<String, dynamic>('network.setTransport', mode) ??
      (throw const FormatException('NETWORK_STATUS_INVALID'));

  Future<NetworkRouteLease> begin() async {
    try {
      final state = await channel.invokeMapMethod<String, dynamic>('network.begin');
      if (state == null || state['lease'] is! int || state['revision'] is! int) {
        throw const FormatException('NETWORK_LEASE_INVALID');
      }
      return NetworkRouteLease(state['revision'] as int, () async {
        await channel.invokeMethod<void>('network.end', state['lease']);
      }, transportMode: state['transportMode'] as String? ?? 'HTTPS_ONLY',
        reportFailure: (code) => channel.invokeMethod<void>('network.failure',
          {'lease': state['lease'], 'code': code}),
        selectProxy: (uri) async {
          final stop = Zone.current[#alchemistInterrupted];
          Timer? checkStop;
          if (stop is bool Function()) {
            if (stop()) throw const SocketException('NETWORK_CANCELLED');
            checkStop = Timer.periodic(const Duration(seconds: 1), (timer) {
              if (stop()) {
                timer.cancel();
                unawaited(channel.invokeMethod<void>('network.cancelSelection', state['lease'])
                  .catchError((Object _) {}));
              }
            });
          }
          Map<String, dynamic>? selected;
          try {
            selected = await channel.invokeMapMethod<String, dynamic>(
              'network.select', {'lease': state['lease'], 'url': uri.toString()});
          } on PlatformException catch (error) {
            if (error.code == 'NETWORK_TLS_REJECTED') {
              throw const HandshakeException('NET_TLS_REJECTED');
            }
            throw SocketException(error.code);
          } finally {
            checkStop?.cancel();
          }
          if (selected == null) throw const FormatException('NETWORK_SELECTION_INVALID');
          final port = selected['proxyPort'];
          if (port == null) return null;
          if (port is! int || port < 1 || port > 65535) {
            throw const FormatException('NETWORK_SELECTION_INVALID');
          }
          final password = selected['proxyPassword'];
          if (password is! String || !RegExp(r'^[A-Za-z0-9_-]{43}
        });
    } on PlatformException catch (error) {
      if (RegExp(r'^NETWORK_[A-Z_]{1,48}$').hasMatch(error.code)) {
        // Reuse the queue's network-wait policy. No socket/request exists yet.
        throw SocketException(error.code);
      }
      rethrow;
    }
  }

  static Future<NetworkRouteLease?> beginForDevice() async =>
      Platform.isAndroid ? instance.begin() : null;
}

class NetworkRouteLease {
  NetworkRouteLease(this.revision, this._release, {
    this.transportMode = 'HTTPS_ONLY', this.selectProxy, this.reportFailure,
  });
  final String transportMode;
  final Future<({int port, String password})?> Function(Uri)? selectProxy;
  final Future<void> Function(String)? reportFailure;
  final int revision;
  final Future<void> Function() _release;
  bool _ended = false;
  Future<void> end() async {
    if (_ended) return;
    _ended = true;
    await _release();
  }
}
).hasMatch(password)) {
            throw const FormatException('NETWORK_PROXY_INVALID');
          }
          return (port: port, password: password);
        });
    } on PlatformException catch (error) {
      if (RegExp(r'^NETWORK_[A-Z_]{1,48}$').hasMatch(error.code)) {
        // Reuse the queue's network-wait policy. No socket/request exists yet.
        throw SocketException(error.code);
      }
      rethrow;
    }
  }

  static Future<NetworkRouteLease?> beginForDevice() async =>
      Platform.isAndroid ? instance.begin() : null;
}

class NetworkRouteLease {
  NetworkRouteLease(this.revision, this._release, {
    this.transportMode = 'HTTPS_ONLY', this.selectProxy,
  });
  final String transportMode;
  final Future<int?> Function(Uri)? selectProxy;
  final int revision;
  final Future<void> Function() _release;
  bool _ended = false;
  Future<void> end() async {
    if (_ended) return;
    _ended = true;
    await _release();
  }
}
