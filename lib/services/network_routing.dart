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

  Future<NetworkRouteLease> begin() async {
    try {
      final state = await channel.invokeMapMethod<String, dynamic>('network.begin');
      if (state == null || state['lease'] is! int || state['revision'] is! int) {
        throw const FormatException('NETWORK_LEASE_INVALID');
      }
      return NetworkRouteLease(state['revision'] as int, () async {
        await channel.invokeMethod<void>('network.end', state['lease']);
      });
    } on PlatformException catch (error) {
      if (RegExp(r'^NETWORK_[A-Z_]{1,48}
  }

  static Future<NetworkRouteLease?> beginForDevice() async =>
      Platform.isAndroid ? instance.begin() : null;
}

class NetworkRouteLease {
  NetworkRouteLease(this.revision, this._release);
  final int revision;
  final Future<void> Function() _release;
  bool _ended = false;
  Future<void> end() async {
    if (_ended) return;
    _ended = true;
    await _release();
  }
}
).hasMatch(error.code)) {
        // Reuse the existing queue's network-wait policy. No socket/request
        // has been created and no operation is automatically replayed here.
        throw SocketException(error.code);
      }
      rethrow;
    }
  }

  static Future<NetworkRouteLease?> beginForDevice() async =>
      Platform.isAndroid ? instance.begin() : null;
}

class NetworkRouteLease {
  NetworkRouteLease(this.revision, this._release);
  final int revision;
  final Future<void> Function() _release;
  bool _ended = false;
  Future<void> end() async {
    if (_ended) return;
    _ended = true;
    await _release();
  }
}
